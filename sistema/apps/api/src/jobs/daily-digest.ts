// Daily e-mail of pending tasks (owner, 02/12/2026): at 08:00 (America/Sao_Paulo) on business days
// (Monday to Friday, no national holidays), every member with open tasks assigned to them receives the
// list — overdue, past the target, today and the next 7 days — from the office's sender
// (nao-responda@…). Only the owner decides who receives it (Configurações → Membros,
// `workspace_members.daily_digest`); the person cannot turn it off.
// Server-only (never in the demo); each workspace and each e-mail fails on its own.

import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { addDays, dateInTimeZone, dueBucketOf, isBusinessDay, TASK_TIME_ZONE, type ISODate, type TaskDueBucket } from '@effinance/shared';
import type { DbExecutor } from '../db/client';
import { contacts, tasks, users, workspaceMembers, workspaces } from '../db/schema';
import { oneLine, type Mailer } from '../lib/mailer';
import { inTenant } from '../lib/tenant-scope';
import { clientDisplayName } from '../modules/tasks/shared';
import { OPEN_SQL, priorityRank, WORK_DATE } from '../modules/tasks/task-rows';
import type { JobLog } from './daily';

export const DIGEST_SCHEDULE = { hour: 8, minute: 0, timeZone: TASK_TIME_ZONE };
/** Advisory lock of the digest (apart from the 03:00 maintenance). */
export const DAILY_DIGEST_LOCK_KEY = 7_202_612;
/** Lines per section; the rest is counted ("… e mais 12"). */
export const DIGEST_SECTION_LIMIT = 30;

export interface DigestItem {
  title: string;
  client: string | null;
  dueDate: ISODate;
  targetDate: ISODate | null;
  priority: string;
}

type DigestBucket = Exclude<TaskDueBucket, 'later' | 'noDueDate'>;
const SECTIONS: { bucket: DigestBucket; title: string }[] = [
  { bucket: 'overdue', title: 'ATRASADAS' },
  { bucket: 'targetMissed', title: 'FORA DA META' },
  { bucket: 'today', title: 'PARA HOJE' },
  { bucket: 'next7Days', title: 'PRÓXIMOS 7 DIAS' },
];
const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

const ddmm = (d: ISODate) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const ddmmyyyy = (d: ISODate) => `${ddmm(d)}/${d.slice(0, 4)}`;
const weekday = (d: ISODate) => WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];

/** Subject and text of one person's e-mail, or null when nothing is pending in the window. */
export function buildDigest(o: { name: string; today: ISODate; items: DigestItem[]; appUrl: string; workspaceName: string }): { subject: string; text: string } | null {
  const groups = new Map<DigestBucket, DigestItem[]>();
  for (const item of o.items) {
    const bucket = dueBucketOf(item.dueDate, o.today, item.targetDate);
    if (bucket === 'later' || bucket === 'noDueDate') continue;
    const list = groups.get(bucket);
    if (list) list.push(item);
    else groups.set(bucket, [item]);
  }
  if (groups.size === 0) return null;

  const firstName = oneLine(o.name).split(' ')[0] || oneLine(o.name);
  const lines = [`Olá, ${firstName}.`, '', `Suas tarefas pendentes em ${ddmmyyyy(o.today)} (${weekday(o.today)}):`];
  for (const { bucket, title } of SECTIONS) {
    const list = groups.get(bucket);
    if (!list?.length) continue;
    lines.push('', `${title} (${list.length})`);
    // Oldest first, by the date shown on the line (overdue: the due date; the rest: the target).
    const shown = (item: DigestItem) => (bucket === 'overdue' ? item.dueDate : (item.targetDate ?? item.dueDate));
    list.sort((a, b) => shown(a).localeCompare(shown(b)));
    for (const item of list.slice(0, DIGEST_SECTION_LIMIT)) {
      const date = shown(item);
      const client = item.client ? ` — ${oneLine(item.client)}` : '';
      const urgent = item.priority === 'urgent' ? ' (urgente)' : '';
      lines.push(`• ${ddmm(date)} · ${oneLine(item.title)}${client}${urgent}`);
    }
    if (list.length > DIGEST_SECTION_LIMIT) lines.push(`… e mais ${list.length - DIGEST_SECTION_LIMIT}`);
  }
  lines.push('', `Abrir minhas tarefas: ${o.appUrl}/tarefas?escopo=minhas`, '', oneLine(o.workspaceName));

  const overdue = groups.get('overdue')?.length ?? 0;
  const today = groups.get('today')?.length ?? 0;
  const counts = [overdue ? `${overdue} ${overdue === 1 ? 'atrasada' : 'atrasadas'}` : '', today ? `${today} para hoje` : ''].filter(Boolean).join(', ');
  return { subject: oneLine(`Suas pendências de ${ddmm(o.today)}${counts ? `: ${counts}` : ''}`), text: lines.join('\n') };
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
          await o.mailer.send({ to: person.email, ...mail });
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
