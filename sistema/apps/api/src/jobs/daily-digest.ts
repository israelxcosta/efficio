// Daily e-mail of pending tasks (owner, 02/12/2026): at 08:00 (America/Sao_Paulo) on business days
// (Monday to Friday, no national holidays), every member with open tasks assigned to them receives the
// list — overdue, today (past the target included) and the next 7 days, in HTML — from the office's sender
// (nao-responda@…). Only the owner decides who receives it (Configurações → Membros,
// `workspace_members.daily_digest`); the person cannot turn it off.
// Server-only (never in the demo); each workspace and each e-mail fails on its own.

import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { addDays, dateInTimeZone, isBusinessDay, TASK_TIME_ZONE, type ISODate } from '@effinance/shared';
import type { DbExecutor } from '../db/client';
import { contacts, tasks, users, workspaceMembers, workspaces } from '../db/schema';
import { oneLine, type Mailer } from '../lib/mailer';
import { inTenant } from '../lib/tenant-scope';
import { escapeHtml, wordmarkOf } from '../modules/deliveries/email';
import { clientDisplayName } from '../modules/tasks/shared';
import { OPEN_SQL, priorityRank, WORK_DATE } from '../modules/tasks/task-rows';
import type { JobLog } from './daily';

export const DIGEST_SCHEDULE = { hour: 8, minute: 0, timeZone: TASK_TIME_ZONE };
/** Advisory lock of the digest (apart from the 03:00 maintenance). */
export const DAILY_DIGEST_LOCK_KEY = 7_202_612;
/** Lines per section (a client with several tasks is one line); the rest is counted ("+ 4 …"). */
export const DIGEST_SECTION_LIMIT = 5;
/** A client with this many tasks in a section becomes one line ("Padaria · 4 tarefas"). */
export const DIGEST_GROUP_MIN = 3;

export interface DigestItem {
  title: string;
  client: string | null;
  dueDate: ISODate;
  targetDate: ISODate | null;
  priority: string;
}

type DigestBucket = 'overdue' | 'today' | 'next7Days';
// Owner, 03/12/2026: three sections, oldest first. "Fora da meta" (target passed, due date ahead) is work
// for today; the overdue ones read by the legal due date.
const SECTIONS: { bucket: DigestBucket; title: string; label: string; color: string; more: (n: number) => string }[] = [
  { bucket: 'overdue', title: 'ATRASADAS', label: 'Atrasadas', color: '#b3433e', more: (n) => `${n} ${n === 1 ? 'atrasada' : 'atrasadas'}` },
  { bucket: 'today', title: 'PARA HOJE', label: 'Para hoje', color: '#95600f', more: (n) => `${n} para hoje` },
  { bucket: 'next7Days', title: 'PRÓXIMOS 7 DIAS', label: 'Próximos 7 dias', color: '#3a63b8', more: (n) => `${n} nos próximos 7 dias` },
];
const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const SHORT_WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

const ddmm = (d: ISODate) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const ddmmyyyy = (d: ISODate) => `${ddmm(d)}/${d.slice(0, 4)}`;
const dayOf = (d: ISODate) => new Date(`${d}T12:00:00Z`).getUTCDay();
const weekday = (d: ISODate) => WEEKDAYS[dayOf(d)];

function bucketOf(item: DigestItem, today: ISODate): DigestBucket | null {
  if (item.dueDate < today) return 'overdue';
  const work = item.targetDate ?? item.dueDate;
  if (work <= today) return 'today';
  return work <= addDays(today, 7) ? 'next7Days' : null;
}

/** The date a line shows: overdue by the due date, the others by the work date (target, else due). */
const shownDate = (bucket: DigestBucket, item: DigestItem): ISODate => (bucket === 'overdue' ? item.dueDate : (item.targetDate ?? item.dueDate));

interface DigestLine {
  /** One task, or a client's tasks gathered (title = the client, `count` > 1). */
  title: string;
  sub: string | null;
  date: ISODate;
  count: number;
  urgent: boolean;
}

/** Oldest first; a client with DIGEST_GROUP_MIN tasks or more becomes one line at its oldest date. */
function linesOf(bucket: DigestBucket, items: DigestItem[]): DigestLine[] {
  const byClient = new Map<string, DigestItem[]>();
  for (const item of items) {
    if (!item.client) continue;
    const list = byClient.get(item.client);
    if (list) list.push(item);
    else byClient.set(item.client, [item]);
  }
  const lines: DigestLine[] = [];
  const grouped = new Set<string>();
  for (const [client, list] of byClient) {
    if (list.length < DIGEST_GROUP_MIN) continue;
    grouped.add(client);
    const sorted = [...list].sort((a, b) => shownDate(bucket, a).localeCompare(shownDate(bucket, b)));
    lines.push({
      title: oneLine(client),
      sub: sorted.map((i) => oneLine(i.title)).join(' · '),
      date: shownDate(bucket, sorted[0]!),
      count: list.length,
      urgent: list.some((i) => i.priority === 'urgent'),
    });
  }
  for (const item of items) {
    if (item.client && grouped.has(item.client)) continue;
    lines.push({ title: oneLine(item.title), sub: item.client ? oneLine(item.client) : null, date: shownDate(bucket, item), count: 1, urgent: item.priority === 'urgent' });
  }
  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'pt-BR'));
}

function dateText(bucket: DigestBucket, line: DigestLine): string {
  if (bucket === 'overdue') return line.count > 1 ? `desde ${ddmm(line.date)}` : `venceu ${ddmm(line.date)}`;
  if (bucket === 'today') return 'hoje';
  return `${SHORT_WEEKDAYS[dayOf(line.date)]} ${ddmm(line.date)}`;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function digestHtml(o: {
  firstName: string;
  today: ISODate;
  workspaceName: string;
  tasksUrl: string;
  sections: { bucket: DigestBucket; label: string; color: string; total: number; lines: DigestLine[]; more: string | null }[];
}): string {
  const e = escapeHtml;
  const counts = SECTIONS.map((sec, i) => {
    const total = o.sections.find((x) => x.bucket === sec.bucket)?.total ?? 0;
    const label = sec.bucket === 'next7Days' ? 'próximos 7 dias' : sec.label.toLowerCase();
    return `<td align="center" style="padding:16px 6px;${i ? 'border-left:1px solid #e4e7ec;' : ''}"><div style="font:700 28px/1 ${FONT};color:${total ? sec.color : '#9aa0a8'};">${total}</div><div style="margin-top:6px;font:500 12.5px/1.3 ${FONT};color:#5b616b;">${label}</div></td>`;
  }).join('');
  const sections = o.sections
    .filter((sec) => sec.total > 0)
    .map((sec) => {
      const rows = sec.lines
        .map((line, i) => {
          const border = i ? 'border-top:1px solid #e4e7ec;' : '';
          const badge =
            line.count > 1
              ? ` <span style="display:inline-block;margin-left:4px;padding:1px 8px;border-radius:999px;background:#f2f4f7;color:#5b616b;font:600 11.5px/1.5 ${FONT};">${line.count} tarefas</span>`
              : '';
          const urgent = line.urgent
            ? ` <span style="display:inline-block;margin-left:6px;padding:2px 7px;border-radius:999px;background:#fdf3dc;color:#95600f;font:600 11px/1.4 ${FONT};">Urgente</span>`
            : '';
          const sub = line.sub ? `<div style="font:400 12.5px/1.4 ${FONT};color:#5b616b;">${e(line.sub)}</div>` : '';
          return `<tr><td style="padding:11px 14px;${border}"><div style="font:600 14px/1.35 ${FONT};color:#14171f;">${e(line.title)}${badge}${urgent}</div>${sub}</td><td align="right" style="padding:11px 14px;${border}white-space:nowrap;font:500 12.5px/1.3 ${FONT};color:${sec.color};">${e(dateText(sec.bucket, line))}</td></tr>`;
        })
        .join('');
      const more = sec.more
        ? `<div style="margin-top:8px;font:500 13px/1.3 ${FONT};"><a href="${e(o.tasksUrl)}" style="color:#1e3a80;text-decoration:none;">+ ${e(sec.more)} &rarr;</a></div>`
        : '';
      return `<div style="margin-top:24px;font:700 15px/1.3 ${FONT};color:#14171f;"><span style="display:inline-block;width:8px;height:8px;border-radius:999px;background:${sec.color};margin-right:8px;vertical-align:1px;"></span>${e(sec.label)} <span style="font-weight:600;font-size:13px;color:#5b616b;">${sec.total}</span></div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;border:1px solid #e4e7ec;border-radius:14px;border-collapse:separate;">${rows}</table>${more}`;
    })
    .join('');
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Suas pendências</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f4f7;">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e4e7ec;border-radius:18px;">
        <tr><td style="padding:30px;">
          <div style="font:800 26px/1 ${FONT};color:#152b61;letter-spacing:-0.5px;">${e(wordmarkOf(o.workspaceName))}<sup style="font-size:11px;font-weight:600;">&reg;</sup></div>
          <div style="margin-top:18px;font:700 12px/1.3 ${FONT};letter-spacing:1px;color:#1e3a80;text-transform:uppercase;">${e(o.workspaceName)}</div>
          <div style="margin-top:6px;font:700 22px/1.25 ${FONT};color:#14171f;">Bom dia, ${e(o.firstName)}</div>
          <div style="margin-top:2px;font:400 14px/1.4 ${FONT};color:#5b616b;">Suas pendências · ${weekday(o.today)}, ${ddmmyyyy(o.today)}</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;border:1px solid #e4e7ec;border-radius:14px;border-collapse:separate;"><tr>${counts}</tr></table>
          ${sections}
          <div style="margin-top:26px;text-align:center;"><a href="${e(o.tasksUrl)}" style="display:inline-block;background:#152b61;color:#ffffff;border-radius:12px;padding:13px 24px;font:600 15px/1 ${FONT};text-decoration:none;">Abrir minhas tarefas</a></div>
        </td></tr>
      </table>
      <div style="max-width:560px;margin-top:14px;text-align:center;font:400 12px/1.5 ${FONT};color:#8a9099;">${e(o.workspaceName)} · todo dia útil às 08h</div>
    </td></tr>
  </table>
</body>
</html>`;
}

/** Subject, text and HTML of one person's e-mail, or null when nothing is pending in the window. */
export function buildDigest(o: { name: string; today: ISODate; items: DigestItem[]; appUrl: string; workspaceName: string }): { subject: string; text: string; html: string } | null {
  const groups = new Map<DigestBucket, DigestItem[]>();
  for (const item of o.items) {
    const bucket = bucketOf(item, o.today);
    if (!bucket) continue;
    const list = groups.get(bucket);
    if (list) list.push(item);
    else groups.set(bucket, [item]);
  }
  if (groups.size === 0) return null;

  const firstName = oneLine(o.name).split(' ')[0] || oneLine(o.name);
  const tasksUrl = `${o.appUrl}/tarefas?escopo=minhas`;
  const sections = SECTIONS.map((sec) => {
    const items = groups.get(sec.bucket) ?? [];
    const all = linesOf(sec.bucket, items);
    const lines = all.slice(0, DIGEST_SECTION_LIMIT);
    const shown = lines.reduce((n, l) => n + l.count, 0);
    return { ...sec, total: items.length, lines, more: items.length > shown ? sec.more(items.length - shown) : null };
  });

  const text = [`Olá, ${firstName}.`, '', `Suas tarefas pendentes em ${ddmmyyyy(o.today)} (${weekday(o.today)}):`];
  for (const sec of sections) {
    if (!sec.total) continue;
    text.push('', `${sec.title} (${sec.total})`);
    for (const line of sec.lines) {
      const head = line.count > 1 ? `${line.title} (${line.count} tarefas: ${line.sub})` : `${line.title}${line.sub ? ` — ${line.sub}` : ''}`;
      text.push(`• ${ddmm(line.date)} · ${head}${line.urgent ? ' (urgente)' : ''}`);
    }
    if (sec.more) text.push(`+ ${sec.more}`);
  }
  text.push('', `Abrir minhas tarefas: ${tasksUrl}`, '', oneLine(o.workspaceName));

  const overdue = groups.get('overdue')?.length ?? 0;
  const today = groups.get('today')?.length ?? 0;
  const counts = [overdue ? `${overdue} ${overdue === 1 ? 'atrasada' : 'atrasadas'}` : '', today ? `${today} para hoje` : ''].filter(Boolean).join(', ');
  return {
    subject: oneLine(`Suas pendências de ${ddmm(o.today)}${counts ? `: ${counts}` : ''}`),
    text: text.join('\n'),
    html: digestHtml({ firstName, today: o.today, workspaceName: oneLine(o.workspaceName), tasksUrl, sections }),
  };
}

export interface DailyDigestOptions {
  db: DbExecutor;
  mailer: Mailer;
  appUrl: string;
  log: JobLog;
  now?: () => Date;
}

export type DailyDigestResult = { skipped: 'not_business_day'; date: ISODate } | { date: ISODate; sent: number; failed: number };

/** One run: an e-mail per member with pending tasks, in every workspace. Never throws for one failure. */
export async function runDailyDigest(o: DailyDigestOptions): Promise<DailyDigestResult> {
  const today = dateInTimeZone((o.now ?? (() => new Date()))(), TASK_TIME_ZONE);
  if (!isBusinessDay(today)) return { skipped: 'not_business_day', date: today };
  const until = addDays(today, 7);
  const rows = await o.db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).orderBy(asc(workspaces.createdAt));
  let sent = 0;
  let failed = 0;
  for (const ws of rows) {
    try {
      const people = await o.db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.dailyDigest, true)));
      if (people.length === 0) continue;
      const open = await inTenant(o.db, ws.id, (tx) =>
        tx
          .select({
            assigneeId: tasks.assigneeId,
            title: tasks.title,
            dueDate: tasks.dueDate,
            targetDate: tasks.targetDate,
            priority: tasks.priority,
            clientName: contacts.name,
            clientTradeName: contacts.tradeName,
          })
          .from(tasks)
          .leftJoin(contacts, and(eq(contacts.workspaceId, tasks.workspaceId), eq(contacts.id, tasks.clientId)))
          .where(and(eq(tasks.workspaceId, ws.id), OPEN_SQL, isNotNull(tasks.assigneeId), isNotNull(tasks.dueDate), sql`${WORK_DATE} <= ${until}`))
          .orderBy(sql`${WORK_DATE} asc`, priorityRank, asc(tasks.title)),
      );
      for (const person of people) {
        const items: DigestItem[] = open
          .filter((t) => t.assigneeId === person.id && t.dueDate)
          .map((t) => ({
            title: t.title,
            client: t.clientName === null ? null : clientDisplayName({ name: t.clientName, tradeName: t.clientTradeName }),
            dueDate: t.dueDate as ISODate,
            targetDate: t.targetDate,
            priority: t.priority,
          }));
        const mail = buildDigest({ name: person.name, today, items, appUrl: o.appUrl, workspaceName: ws.name });
        if (!mail) continue;
        try {
          await o.mailer.send({ to: person.email, ...mail, meta: { kind: 'digest', workspaceId: ws.id, ref: `member:${person.id}`, retry: true } });
          sent += 1;
        } catch (error) {
          failed += 1;
          o.log.warn({ job: 'daily-digest', workspaceId: ws.id, err: error }, 'daily digest e-mail failed');
        }
      }
    } catch (error) {
      failed += 1;
      o.log.error({ job: 'daily-digest', workspaceId: ws.id, err: error }, 'daily digest failed for a workspace');
    }
  }
  return { date: today, sent, failed };
}
