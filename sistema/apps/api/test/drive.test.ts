// The office's Google Drive (owner, 02/12/2026): only the owner connects; each attachment is copied to
// EFFICIO CONTABILIDADE/<CLIENTE>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>; failures are recorded and retried.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { runDailyJobs } from '../src/jobs/daily';
import { FakeDriveProvider } from '../src/modules/drive/provider';
import { attachmentPath, signState, verifyState } from '../src/modules/drive/service';
import { settleOpenFinanceJobs } from '../src/modules/open-finance/webhooks';
import { driveCookieOf, TEST_BROWSER_COOKIE, testBinding } from './drive-helpers';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, member, myTask, PDF_BASE64 } from './task-helpers';

const SECRET = 'x'.repeat(40);
const fake = new FakeDriveProvider();
let app: App;
beforeAll(async () => {
  app = await createTestApp({ drive: { provider: fake, stateSecret: SECRET } });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  fake.folders.clear();
  fake.files.clear();
  fake.trashed.clear();
  fake.latencyMs = 0;
  fake.failUploads = false;
  fake.grantRevoked = false;
});

const silentLog = () => ({ info: () => {}, warn: () => {}, error: () => {} });

async function connect(owner: Client) {
  const started = await owner.post('/drive/google/connect');
  const state = new URL(started.body.url).searchParams.get('state')!;
  const res = await app.inject({ method: 'GET', url: `/api/public/drive/google/callback?code=good-code&state=${encodeURIComponent(state)}`, headers: { cookie: driveCookieOf(started) } });
  return res;
}

async function clientTask(owner: Client) {
  const res = await owner.post('/clients', {
    name: 'Padaria Aurora Ltda',
    tradeName: 'Padaria Aurora',
    document: cnpj(41_000_001),
    taxRegime: 'simples_nacional',
    simplesAnnex: 'I',
    contractStartDate: '2025-01-10',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const task = await myTask(owner, { title: 'Folha de outubro', clientId: res.body.id, dueDate: '2026-10-30' });
  expect(task.status).toBe(201);
  return task.body.id as string;
}

describe('Google Drive', () => {
  it('only the owner connects; the callback trusts only a valid, fresh, signed state', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const bruno = await member(app, ana, 'partner', 'Bruno Sócio');
    expect((await bruno.post('/drive/google/connect')).status).toBe(403);
    expect((await bruno.get('/drive')).status).toBe(403);
    expect((await ana.get('/drive')).body).toMatchObject({ available: true, connected: false });

    const bad = await app.inject({ method: 'GET', url: '/api/public/drive/google/callback?code=good-code&state=forjado' });
    expect(bad.statusCode).toBe(302);
    expect(bad.headers.location).toContain('drive=erro');
    const forged = await signState('y'.repeat(40), (await ana.get('/auth/me')).body.workspace.id, ana.userId, await testBinding());
    expect(
      (await app.inject({ method: 'GET', url: `/api/public/drive/google/callback?code=good-code&state=${encodeURIComponent(forged)}`, headers: { cookie: TEST_BROWSER_COOKIE } })).headers.location,
    ).toContain('drive=erro');

    // Bound to the browser that asked (audit 02/12/2026): without its cookie, or with another one, refused.
    const started = await ana.post('/drive/google/connect');
    const state = new URL(started.body.url).searchParams.get('state')!;
    const call = (cookie?: string, code = 'good-code') =>
      app.inject({ method: 'GET', url: `/api/public/drive/google/callback?code=${code}&state=${encodeURIComponent(state)}`, headers: cookie ? { cookie } : {} });
    expect((await call()).headers.location).toContain('drive=erro');
    expect((await call(TEST_BROWSER_COOKIE)).headers.location).toContain('drive=erro');
    expect((await ana.get('/drive')).body.connected).toBe(false);
    const firstCallback = await call(driveCookieOf(started));
    expect(firstCallback.headers.location).toContain('drive=ok');
    expect(firstCallback.headers['set-cookie']).toEqual(expect.stringContaining('efficio_drive_oauth=;'));
    // One use: the same state again, even with the cookie, never replaces the connection.
    expect((await call(driveCookieOf(started))).headers.location).toContain('drive=erro');
    expect((await ana.del('/drive')).status).toBe(204);

    const ok = await connect(ana);
    expect(ok.statusCode).toBe(302);
    expect(ok.headers.location).toMatch(/\/configuracoes\?aba=integracoes&drive=ok$/);
    const status = (await ana.get('/drive')).body;
    expect(status).toMatchObject({ connected: true, accountEmail: 'escritorio@efficio.com.br', connectedByName: 'Ana Dona' });
    const stored = (await admin().execute(sql`select refresh_token from drive_connections`)) as unknown as { refresh_token: string }[];
    expect(stored[0]!.refresh_token).not.toContain('fake-refresh-token');
  });

  it('a state expires in 10 minutes and names the workspace and the user', async () => {
    const ws = '11111111-1111-4111-8111-111111111111';
    const user = '22222222-2222-4222-8222-222222222222';
    const binding = await testBinding();
    const state = await signState(SECRET, ws, user, binding, 1_000_000);
    expect(await verifyState(SECRET, state, 1_000_000 + 60_000)).toEqual({ workspaceId: ws, userId: user, binding, issuedAt: 1_000_000 });
    expect(await verifyState(SECRET, state, 1_000_000 + 11 * 60_000)).toBeNull();
    expect(await verifyState(SECRET, state.replace(ws, user), 1_000_000)).toBeNull();
  });

  it('each attachment goes to EFFICIO CONTABILIDADE/Cliente/Departamento/Ano/MM - MÊS', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const taskId = await clientTask(ana);
    const file = await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'holerites.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect(file.status).toBe(201);
    await settleOpenFinanceJobs();
    const [id] = [...fake.files.keys()];
    expect(fake.pathOf(id!)).toBe('EFFICIO CONTABILIDADE/Padaria Aurora Ltda/Geral/2026/10 - OUTUBRO/holerites.pdf');
    expect(Buffer.from(fake.files.get(id!)!.bytes).equals(Buffer.from(PDF_BASE64, 'base64'))).toBe(true);
    const listed = (await ana.get(`/tasks/${taskId}/attachments`)).body;
    expect(listed[0].inDrive).toBe(true);

    // The same folders are reused (cached), never duplicated.
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'guia.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    expect(fake.folders.size).toBe(5);
    expect((await ana.get('/drive')).body.pending).toBe(0);
  });

  it('5 attachments sent at once share one folder tree (owner, 15/12/2026: 5 files made 5 client folders)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const taskId = await clientTask(ana);
    fake.latencyMs = 3; // Google answers the search and the creation in separate requests
    try {
      const sent = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => ana.post(`/tasks/${taskId}/attachments`, { fileName: `guia-${n}.pdf`, contentType: 'application/pdf', content: PDF_BASE64 })),
      );
      expect(sent.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      await settleOpenFinanceJobs();
    } finally {
      fake.latencyMs = 0;
    }
    expect(fake.files.size).toBe(5);
    expect(fake.folders.size).toBe(5);
    const paths = new Set([...fake.files.keys()].map((id) => fake.pathOf(id).replace(/\/[^/]+$/, '')));
    expect([...paths]).toEqual(['EFFICIO CONTABILIDADE/Padaria Aurora Ltda/Geral/2026/10 - OUTUBRO']);
  });

  it('a cached folder deleted in the Drive is found again by name or created, never used from the trash', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const taskId = await clientTask(ana);
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'um.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    // The owner tidies up: the client folder (cached) goes to the trash, a twin with the same name stays.
    const clientFolder = [...fake.folders].find(([, f]) => f.name === 'Padaria Aurora Ltda')![0];
    const office = fake.folders.get(clientFolder)!.parentId;
    fake.trash(clientFolder);
    const twin = await fake.ensureFolder('t', 'Padaria Aurora Ltda', office);
    expect(twin).not.toBe(clientFolder);
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'dois.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    const second = [...fake.files].find(([, f]) => f.name === 'dois.pdf')![0];
    expect(fake.isTrashed(second)).toBe(false);
    expect(fake.pathOf(second)).toBe('EFFICIO CONTABILIDADE/Padaria Aurora Ltda/Geral/2026/10 - OUTUBRO/dois.pdf');
    expect((await ana.get('/drive')).body.pending).toBe(0);
  });

  it('the office folder deleted in the Drive: a new client\'s files still go up (owner, 17/12/2026: "respondeu 404")', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const first = await clientTask(ana);
    await ana.post(`/tasks/${first}/attachments`, { fileName: 'um.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    // The owner deletes the whole office folder (and everything in it) for good.
    const officeId = [...fake.folders].find(([, f]) => f.parentId === null)![0];
    for (const [id, f] of [...fake.folders]) if (id === officeId || fake.pathOf(id).startsWith('EFFICIO CONTABILIDADE')) fake.folders.delete(id);
    // Another client: only the office level is cached, and it no longer exists.
    const other = await ana.post('/clients', {
      name: 'Grid Obras e Servicos Ltda',
      document: cnpj(41_000_002),
      taxRegime: 'simples_nacional',
      simplesAnnex: 'III',
      contractStartDate: '2025-01-10',
    });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    const second = (await myTask(ana, { title: 'Rescisão', clientId: other.body.id, dueDate: '2026-10-30' })).body.id as string;
    await ana.post(`/tasks/${second}/attachments`, { fileName: 'termo.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    const up = [...fake.files].find(([, x]) => x.name === 'termo.pdf');
    expect(up, 'uploaded').toBeTruthy();
    expect(fake.pathOf(up![0])).toBe('EFFICIO CONTABILIDADE/Grid Obras e Servicos Ltda/Geral/2026/10 - OUTUBRO/termo.pdf');
    expect((await ana.get('/drive')).body.pending).toBe(0);
  });

  it('a failure is recorded and retried by the daily job; a revoked grant asks to reconnect', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const taskId = await clientTask(ana);
    fake.failUploads = true;
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'holerites.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    expect(fake.files.size).toBe(0);
    let status = (await ana.get('/drive')).body;
    expect(status.pending).toBe(1);
    expect(status.lastError).toContain('503');

    fake.failUploads = false;
    const jobs = await runDailyJobs({ db: app.db, maintenanceDb: admin(), billingEnabled: false, log: silentLog(), drive: { provider: fake, stateSecret: SECRET } });
    expect(jobs.driveUploads).toBe(1);
    status = (await ana.get('/drive')).body;
    expect(status).toMatchObject({ pending: 0, lastError: null });

    fake.grantRevoked = true;
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'outro.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    expect((await ana.get('/drive')).body.lastError).toContain('Conecte de novo');
    fake.grantRevoked = false;
    expect((await ana.post('/drive/sync')).body).toEqual({ uploaded: 1, failed: 0 });
  });

  it('disconnecting revokes the grant and stops the copies; another workspace never sees the connection', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    await connect(ana);
    const eve = await registerUser(app, 'Eve Outra');
    expect((await eve.get('/drive')).body.connected).toBe(false);
    expect((await ana.del('/drive')).status).toBe(204);
    expect(fake.revoked).toContain('fake-refresh-token');
    expect((await ana.get('/drive')).body.connected).toBe(false);
    const taskId = await clientTask(ana);
    await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'a.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    await settleOpenFinanceJobs();
    expect(fake.files.size).toBe(0);
  });

  it('folder names never carry separators or control characters', () => {
    expect(attachmentPath({ office: 'Efficio Contabilidade', client: 'A/B\nC', department: null, month: '2026-01' })).toEqual([
      'EFFICIO CONTABILIDADE',
      'A B C',
      'Geral',
      '2026',
      '01 - JANEIRO',
    ]);
    expect(attachmentPath({ office: 'x', client: null, department: 'Fiscal', month: '2026-12' })[1]).toBe('ESCRITÓRIO');
    // The month all in capitals, accents included (owner, 02/12/2026).
    expect(attachmentPath({ office: 'x', client: null, department: null, month: '2026-03' })[4]).toBe('03 - MARÇO');
  });
});
