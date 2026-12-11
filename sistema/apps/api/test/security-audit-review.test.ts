// Security review of the code since bfe41d6 (03/12/2026). Each test proved a finding while the flaw
// existed; the assertions were turned around with the fixes and now guard against a regression.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { OutboxMailer, outboxOf } from '../src/lib/mail-outbox';
import type { MailMessage, Mailer } from '../src/lib/mailer';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, member, myTask, PDF_BASE64, workspaceOf } from './task-helpers';

/** A mail server that takes `delayMs` per message and fails the next `failures` ones. */
class SlowMailer implements Mailer {
  readonly name = 'memory' as const;
  readonly delivers = false;
  readonly outbox: MailMessage[] = [];
  failures = 0;
  delayMs = 0;
  async send(message: MailMessage) {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('421 4.7.0 Try again later');
    }
    this.outbox.push(message);
  }
}

let app: App;
let mailer: SlowMailer;
beforeAll(async () => {
  mailer = new SlowMailer();
  app = await createTestApp({ mailer });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  mailer.delayMs = 0;
  mailer.failures = 0;
  await resetDb(app);
  mailer.outbox.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logRows = () =>
  admin().execute(sql`select id, kind, status, attempts, payload is not null as kept from email_log order by created_at`) as unknown as Promise<
    { id: string; kind: string; status: string; attempts: number; kept: boolean }[]
  >;

/** Two digests that failed for good (content kept, "Reenviar" offered). */
async function twoFailedDigests(ws: string) {
  const outbox = outboxOf(app.platform.mailer)!;
  mailer.failures = 2;
  await outbox.send({ to: 'a@efficio.com.br', subject: 'Pendências A', text: 'A', meta: { kind: 'digest', workspaceId: ws, retry: true } });
  await outbox.send({ to: 'b@efficio.com.br', subject: 'Pendências B', text: 'B', meta: { kind: 'digest', workspaceId: ws, retry: true } });
  await admin().execute(sql`update email_log set status = 'failed', next_attempt_at = null, attempts = 4`);
  return (await logRows()).map((r) => r.id);
}

describe('R1: retryDue claims each row — two passes at once never send the same e-mail twice', () => {
  it('"Reenviar" on two rows in a row (each route fires its own retryDue) sends each e-mail once', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    const [a, b] = await twoFailedDigests(ws);
    mailer.delayMs = 150; // a real SMTP round trip
    expect((await ana.post(`/workspaces/current/email-log/${a}/resend`)).status).toBe(202);
    expect((await ana.post(`/workspaces/current/email-log/${b}/resend`)).status).toBe(202);
    await sleep(1500);
    const toA = mailer.outbox.filter((m) => m.to === 'a@efficio.com.br');
    // PROOF: the first e-mail went out twice (both background passes picked the row still 'retrying').
    expect(toA.length).toBe(1);
  });

  it('the 60 s timer pass and a resend pass overlapping: every due row goes out once', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    await twoFailedDigests(ws);
    await admin().execute(sql`update email_log set status = 'retrying', attempts = 1, next_attempt_at = now() - interval '1 second'`);
    mailer.delayMs = 50;
    const outbox = outboxOf(app.platform.mailer)!;
    await Promise.all([outbox.retryDue(), outbox.retryDue(5)]);
    expect(mailer.outbox.filter((m) => m.to === 'a@efficio.com.br').length).toBe(1);
    expect(mailer.outbox.filter((m) => m.to === 'b@efficio.com.br').length).toBe(1);
  });
});

describe('R2: a queued e-mail lost on restart comes back to the queue (or shows as failed)', () => {
  it('digest handed to the in-memory queue, process restarts: the next pass sends it', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const ws = await workspaceOf(ana);
    // Old process: the mail server hangs (or the process dies) while the digest is in the queue.
    const hung: Mailer = { name: 'memory', delivers: false, send: () => new Promise<void>(() => undefined) };
    const before = new OutboxMailer(hung, app.db, { gapMs: 0 });
    void before.send({ to: 'bruno@efficio.com.br', subject: 'Suas pendências', text: 'x', meta: { kind: 'digest', workspaceId: ws, retry: true } });
    for (let i = 0; i < 50 && (await logRows()).length === 0; i++) await sleep(20);
    // New process.
    const after = new OutboxMailer(mailer, app.db, { gapMs: 0 });
    // Recent rows may still be in another process's queue: left alone.
    expect(await after.retryDue()).toEqual({ sent: 0, failed: 0, retried: 0 });
    expect((await logRows())[0]).toMatchObject({ kind: 'digest', status: 'sending', kept: true });
    // Older than 15 min: interrupted, back to the queue and sent.
    await admin().execute(sql`update email_log set updated_at = now() - interval '20 minutes'`);
    expect(await after.retryDue()).toEqual({ sent: 1, failed: 0, retried: 0 });
    expect((await logRows())[0]).toMatchObject({ kind: 'digest', status: 'sent', kept: false });
    expect(mailer.outbox.map((m) => m.to)).toEqual(['bruno@efficio.com.br']);
    // Content not kept (a delivery, an invite): shown as failed, counted in the panel.
    await admin().execute(
      sql`insert into email_log (workspace_id, kind, recipient, subject, status, updated_at) select workspace_id, 'invite', recipient, subject, 'sending', now() - interval '20 minutes' from email_log`,
    );
    await after.retryDue();
    const res = await ana.get('/workspaces/current/email-log');
    expect(res.body.summary).toMatchObject({ failedLast7Days: 1, retrying: 0 });
  });
});

describe('R3: the e-mail log routes validate the query and params', () => {
  it('invalid querystring and params are refused with 400', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    expect((await ana.get('/workspaces/current/email-log?day=not-a-date')).status).toBe(400);
    expect((await ana.get('/workspaces/current/email-log?page=-3&pageSize=5')).status).toBe(400);
    expect((await ana.get('/workspaces/current/email-log?status=whatever')).status).toBe(400);
    expect((await ana.get('/workspaces/current/email-log?pageSize=100000')).status).toBe(400);
    expect((await ana.post('/workspaces/current/email-log/not-a-uuid/resend')).status).toBe(400);
  });
});

describe('R4: the "only the owner changes others\' tasks" check runs before the delivery e-mail', () => {
  async function setup(ana: Client) {
    const res = await ana.post('/clients', {
      name: 'Padaria Aurora 9 Ltda',
      tradeName: 'Padaria Aurora',
      document: cnpj(41_000_007),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'I',
      contractStartDate: '2025-01-10',
      email: 'financeiro@aurora.com.br',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const task = await myTask(ana, { title: 'Folha de outubro', clientId: res.body.id, dueDate: '2026-10-30' });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    const file = await ana.post(`/tasks/${task.body.id}/attachments`, { fileName: 'holerites.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect(file.status, JSON.stringify(file.body)).toBe(201);
    return { taskId: task.body.id as string, fileId: file.body.id as string };
  }

  it('a partner "concludes with delivery" the owner\'s task: 403, nothing recorded, no e-mail to the client', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const bruno = await member(app, ana, 'partner', 'Bruno Sócio');
    const { taskId, fileId } = await setup(ana);
    mailer.outbox.length = 0;
    const res = await bruno.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [fileId], conclude: true });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(mailer.outbox.filter((m) => m.to === 'financeiro@aurora.com.br')).toHaveLength(0);
    const stored = (await admin().execute(sql`select count(*)::int as n from task_deliveries where task_id = ${taskId}`)) as unknown as { n: number }[];
    expect(stored[0]!.n).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Auditoria 08/12/2026 (vigências com datas próprias, Tabela de serviços, certificado digital).
// These tests proved the flaws (assertions marked PROOF); turned around with the fixes of 08/12/2026 (FIXED). Original note: the assertions marked PROOF described the current,
// wrong behaviour): turn them around together with each fix.
// ---------------------------------------------------------------------------

describe('auditoria 08/12/2026', () => {
  const INDICES = { igpmBps: -103, ipcaBps: 468, inpcBps: 450, cctBps: 550 };
  const VALUES = { amount: 100_000, employeeFee: 0, discountBps: 0, feeExempt: false, employeeFeeExempt: false };
  const preview = (ana: Client, month: string) =>
    ana.get(`/fee-adjustments/preview?${new URLSearchParams({ month, ...Object.fromEntries(Object.entries(INDICES).map(([k, v]) => [k, String(v)])) })}`);

  async function feeClient(ana: Client, contractStartDate: string, seed: number, extra: Record<string, unknown> = {}) {
    const res = await ana.post('/clients', {
      name: `Cliente Auditoria ${seed} Ltda`,
      document: cnpj(seed),
      taxRegime: 'presumed_profit',
      contractStartDate,
      openedAt: '2020-01-01',
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  it('A1: a period started mid-year (the pencil) takes the client out of the annual adjustment — months without fee', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const id = await feeClient(ana, '2025-01-15', 51_000_001);
    expect((await ana.post(`/clients/${id}/fees`, VALUES)).status).toBe(201);
    // Change of regime on 01/07/2025 (the documented use): the 2nd period runs 01/07/2025–30/06/2026.
    const second = await ana.post(`/clients/${id}/fees`, { ...VALUES, amount: 120_000, startDate: '2025-07-01' });
    expect(second.body).toMatchObject({ index: 1, startDate: '2025-07-01', endDate: '2026-06-30' });

    // July 2026 (when the period really ends): the client is not on the adjustment list.
    const july = await preview(ana, '2026-07');
    expect(july.status).toBe(200);
    const julyItem = july.body.items.find((i: any) => (i.client?.id ?? i.clientId) === id);
    expect(julyItem).toMatchObject({ status: 'ready', period: { startDate: '2026-07-01', endDate: '2027-06-30' } }); // FIXED
    // January 2026 (contract anniversary): marked "já reajustado" although the period started in July.
    const jan = await preview(ana, '2026-01');
    const item = jan.body.items.find((i: any) => (i.client?.id ?? i.clientId) === id);
    expect(item).toBeUndefined(); // FIXED: January is not this client's renewal any more

    // Applied in July 2026: the new period starts the day after the previous one, nothing retroactive.
    const apply = await ana.post('/fee-adjustments', { month: '2026-07', ...INDICES, appliedBps: 500, adjustEmployeeFee: false, clientIds: [id] });
    expect(apply.status, JSON.stringify(apply.body)).toBe(201);
    const fees = (await ana.get(`/clients/${id}/fees`)).body.items;
    expect(fees[0]).toMatchObject({ index: 2, startDate: '2026-07-01', endDate: '2027-06-30' }); // FIXED: on time
    const gen = await ana.post('/fee-charges/generate', { competence: '2026-07', dryRun: true });
    expect(gen.body.created.find((c: any) => c.clientId === id)).toBeTruthy();
  });

  it('A2: each correction of the certificate expiry inside the 10-day window creates one more renewal task', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const today = (await import('../src/lib/clock')).todayIn('America/Sao_Paulo');
    const { addDays } = await import('@effinance/shared');
    const id = await feeClient(ana, '2025-01-15', 51_000_002, {
      documents: [{ kind: 'digital_certificate', expiresAt: addDays(today, 7), customName: null, note: null }],
    });
    for (const d of [8, 9]) {
      const base = (await ana.get(`/clients/${id}`)).body;
      const res = await ana.put(`/clients/${id}`, {
        name: base.name, document: cnpj(51_000_002), taxRegime: 'presumed_profit', contractStartDate: '2025-01-15', openedAt: '2020-01-01',
        documents: base.documents.map((x: any) => ({ id: x.id, kind: x.kind, customName: x.customName, note: x.note, expiresAt: addDays(today, d) })),
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    const open = (await admin().execute(
      sql`select count(*)::int as n from tasks where client_id = ${id} and title = 'Renovar certificado digital' and status = 'todo'`,
    )) as unknown as { n: number }[];
    expect(open[0]!.n).toBe(1); // FIXED: one open renewal task per client, moved to the corrected date
  });

  it('A3: deleting the period added with the pencil leaves the previous one ended early (gap, fee not generated)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const id = await feeClient(ana, '2025-12-01', 51_000_003);
    await ana.post(`/clients/${id}/fees`, VALUES);
    const mistaken = (await ana.post(`/clients/${id}/fees`, { ...VALUES, startDate: '2026-06-01' })).body;
    expect((await ana.del(`/clients/${id}/fees/${mistaken.id}`)).status).toBe(204);
    const [only] = (await ana.get(`/clients/${id}/fees`)).body.items;
    expect(only).toMatchObject({ index: 0, endDate: '2026-11-30' }); // FIXED: the 12 months come back
    const gen = await ana.post('/fee-charges/generate', { competence: '2026-07', dryRun: true });
    expect(gen.body.created.find((c: any) => c.clientId === id)).toBeTruthy(); // FIXED
  });

  it('A4: a priced task created already concluded (POST /tasks status done) bills nothing', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const id = await feeClient(ana, '2025-01-15', 51_000_004);
    const cert = ((await ana.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await ana.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    const task = await myTask(ana, { title: 'Certificado emitido', clientId: id, categoryId: cert.categoryId, status: 'done', dueDate: '2026-12-10' });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    const n = (await admin().execute(sql`select count(*)::int as n from transactions where contact_id = ${id}`)) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(1); // FIXED: created concluded bills like a conclusion
  });

  it('A5: concluding a priced task of an inactive client still bills it (documents the behaviour)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const id = await feeClient(ana, '2025-01-15', 51_000_005);
    const cert = ((await ana.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await ana.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    const task = await myTask(ana, { title: 'Certificado', clientId: id, categoryId: cert.categoryId, dueDate: '2026-12-10' });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    const inact = await ana.post(`/clients/${id}/inactivate`, { date: '2026-12-01', reason: 'other', notes: 'Encerrou' });
    expect(inact.status, JSON.stringify(inact.body)).toBe(200);
    const done = await ana.patch(`/tasks/${task.body.id}/status`, { status: 'done' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const n = (await admin().execute(sql`select count(*)::int as n from transactions where contact_id = ${id}`)) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(1);
  });

  it('A6: two simultaneous "Concluir" of a priced task bill once (FOR UPDATE + unique task_charges)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const id = await feeClient(ana, '2025-01-15', 51_000_006);
    const cert = ((await ana.get('/service-prices')).body.items as any[]).find((i) => i.categoryName === 'Certificado digital');
    await ana.post(`/service-prices/${cert.categoryId}/periods`, { amount: 25_000 });
    const task = await myTask(ana, { title: 'Certificado', clientId: id, categoryId: cert.categoryId, dueDate: '2026-12-10' });
    const results = await Promise.all([1, 2, 3].map(() => ana.patch(`/tasks/${task.body.id}/status`, { status: 'done' })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const n = (await admin().execute(sql`select count(*)::int as n from transactions where contact_id = ${id}`)) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(1);
  });
});
