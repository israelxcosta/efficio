// Daily e-mail of pending tasks (owner, 02/12/2026): 08:00 on business days, one e-mail per member
// with open tasks assigned to them; only the owner decides who receives it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { buildDigest, DIGEST_SECTION_LIMIT, runDailyDigest } from '../src/jobs/daily-digest';
import { MemoryMailer } from '../src/lib/mailer';
import { createTestApp, registerUser, resetDb } from './helpers';
import { createClient, office } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
});

const silentLog = () => ({ info: () => {}, warn: () => {}, error: () => {} });
/** Tuesday 20/10/2026, 08:00 in São Paulo. */
const TUESDAY_8AM = new Date('2026-10-20T11:00:00Z');

describe('buildDigest', () => {
  const base = { name: 'Bruno Carvalho', today: '2026-10-20', appUrl: 'https://efficio.com.br', workspaceName: 'Efficio Contabilidade' };

  it('groups overdue, today (past the target included) and the next 7 days; later work stays out', () => {
    const mail = buildDigest({
      ...base,
      items: [
        { title: 'Folha', client: 'Padaria Aurora', dueDate: '2026-10-16', targetDate: null, priority: 'urgent' },
        { title: 'DAS', client: 'Mercado Sol', dueDate: '2026-10-22', targetDate: '2026-10-19', priority: 'medium' },
        { title: 'Balancete', client: null, dueDate: '2026-10-20', targetDate: null, priority: 'medium' },
        { title: 'FGTS', client: 'Padaria Aurora', dueDate: '2026-10-27', targetDate: null, priority: 'low' },
        { title: 'DCTFWeb', client: 'Padaria Aurora', dueDate: '2026-11-15', targetDate: null, priority: 'low' },
      ],
    });
    expect(mail?.subject).toBe('Suas pendências de 20/10: 1 atrasada, 2 para hoje');
    expect(mail?.text).toContain('Olá, Bruno.');
    expect(mail?.text).toContain('20/10/2026 (terça-feira)');
    expect(mail?.text).toContain('ATRASADAS (1)\n• 16/10 · Folha — Padaria Aurora (urgente)');
    expect(mail?.text).not.toContain('FORA DA META');
    expect(mail?.text).toContain('PARA HOJE (2)\n• 19/10 · DAS — Mercado Sol\n• 20/10 · Balancete');
    expect(mail?.text).toContain('PRÓXIMOS 7 DIAS (1)\n• 27/10 · FGTS — Padaria Aurora');
    expect(mail?.text).not.toContain('DCTFWeb');
    expect(mail?.text).toContain('https://efficio.com.br/tarefas?escopo=minhas');
    expect(mail?.text).not.toMatch(/desligue|não receber/i);
  });

  it('each section lists the oldest first, by the date shown (overdue: the due date)', () => {
    const mail = buildDigest({
      ...base,
      today: '2026-12-03',
      items: [
        // Target before the others, due date after them: sorts by the due date it shows.
        { title: 'Retificar DCTFWeb', client: null, dueDate: '2026-12-01', targetDate: '2026-11-26', priority: 'urgent' },
        { title: 'DAS', client: null, dueDate: '2026-11-28', targetDate: null, priority: 'low' },
        { title: 'Parcelamento', client: null, dueDate: '2026-11-30', targetDate: null, priority: 'low' },
      ],
    });
    expect(mail?.text).toContain('ATRASADAS (3)\n• 28/11 · DAS\n• 30/11 · Parcelamento\n• 01/12 · Retificar DCTFWeb (urgente)');
  });

  it('nothing in the window is no e-mail; a long section is cut and counted', () => {
    expect(buildDigest({ ...base, items: [{ title: 'Depois', client: null, dueDate: '2026-12-01', targetDate: null, priority: 'low' }] })).toBeNull();
    const many = Array.from({ length: DIGEST_SECTION_LIMIT + 5 }, (_, i) => ({ title: `T${i}`, client: null, dueDate: '2026-10-20', targetDate: null, priority: 'low' }));
    const mail = buildDigest({ ...base, items: many });
    expect(DIGEST_SECTION_LIMIT).toBe(5);
    expect(mail?.text).toContain(`PARA HOJE (${DIGEST_SECTION_LIMIT + 5})`);
    expect(mail?.text).toContain('+ 5 para hoje');
    expect(mail?.html).toContain('+ 5 para hoje');
  });

  it('a client with 3 or more tasks in a section is one line; the HTML has the counts, sections and the button', () => {
    const mail = buildDigest({
      ...base,
      items: [
        { title: 'DAS', client: 'Padaria Aurora', dueDate: '2026-10-15', targetDate: null, priority: 'low' },
        { title: 'FGTS', client: 'Padaria Aurora', dueDate: '2026-10-16', targetDate: null, priority: 'urgent' },
        { title: 'INSS', client: 'Padaria Aurora', dueDate: '2026-10-17', targetDate: null, priority: 'low' },
        { title: 'Parcelamento', client: 'Ju Prado', dueDate: '2026-10-14', targetDate: null, priority: 'low' },
        { title: 'Reunião', client: 'Tecnova', dueDate: '2026-10-26', targetDate: null, priority: 'low' },
      ],
    });
    expect(mail?.text).toContain('ATRASADAS (4)\n• 14/10 · Parcelamento — Ju Prado\n• 15/10 · Padaria Aurora (3 tarefas: DAS · FGTS · INSS) (urgente)');
    expect(mail?.text).toContain('PRÓXIMOS 7 DIAS (1)\n• 26/10 · Reunião — Tecnova');
    const html = mail!.html;
    expect(html).toContain('Bom dia, Bruno');
    expect(html).toContain('3 tarefas');
    expect(html).toContain('desde 15/10');
    expect(html).toContain('venceu 14/10');
    expect(html).toContain('seg 26/10');
    expect(html).toContain('próximos 7 dias');
    expect(html).toContain('Abrir minhas tarefas');
    expect(html).toContain('href="https://efficio.com.br/tarefas?escopo=minhas"');
    expect(html).not.toContain('Para hoje <span');
  });

  it('names and titles cannot break the subject or inject lines', () => {
    const mail = buildDigest({ ...base, name: 'Eve\r\nBcc: x@y.com', items: [{ title: 'A\nB', client: null, dueDate: '2026-10-20', targetDate: null, priority: 'low' }] });
    expect(mail?.subject).not.toMatch(/[\r\n]/);
    expect(mail?.text).toContain('• 20/10 · A B');
    expect(mail?.text).not.toContain('\nBcc:');
    const html = buildDigest({ ...base, items: [{ title: '<img src=x onerror=alert(1)>', client: '"><script>', dueDate: '2026-10-20', targetDate: null, priority: 'low' }] })!.html;
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('runDailyDigest', () => {
  it('one e-mail per member with assigned open tasks; done tasks and other offices stay out', async () => {
    const { ana, bruno, carla, pessoal, fiscal } = await office(app);
    const client = await createClient(ana, { tradeName: 'Padaria Aurora' });
    expect((await ana.post('/tasks', { title: 'Folha de outubro', assigneeId: bruno.userId, departmentId: pessoal, clientId: client, dueDate: '2026-10-19' })).status).toBe(201);
    expect((await ana.post('/tasks', { title: 'Conferir guias', assigneeId: carla.userId, departmentId: fiscal, dueDate: '2026-10-20' })).status).toBe(201);
    const done = await ana.post('/tasks', { title: 'Já feita', assigneeId: carla.userId, departmentId: fiscal, dueDate: '2026-10-20' });
    expect((await ana.patch(`/tasks/${done.body.id}/status`, { status: 'done' })).status).toBe(200);
    const other = await registerUser(app, 'Outro Escritório');
    expect((await other.post('/tasks', { title: 'Segredo de outro escritório', assigneeId: other.userId, dueDate: '2026-10-20' })).status).toBeLessThan(500);

    const mailer = new MemoryMailer();
    const result = await runDailyDigest({ db: app.db, mailer, appUrl: 'https://efficio.com.br', log: silentLog(), now: () => TUESDAY_8AM });
    expect(result).toMatchObject({ date: '2026-10-20', failed: 0 });

    const toBruno = mailer.outbox.find((m) => m.to === bruno.email);
    const toCarla = mailer.outbox.find((m) => m.to === carla.email);
    expect(toBruno?.text).toContain('ATRASADAS (1)\n• 19/10 · Folha de outubro — Padaria Aurora');
    expect(toCarla?.text).toContain('PARA HOJE (1)\n• 20/10 · Conferir guias');
    expect(toCarla?.text).not.toContain('Já feita');
    expect(toCarla?.html).toContain('Conferir guias');
    expect(mailer.outbox.some((m) => m.to === ana.email)).toBe(false);
    expect(mailer.outbox.every((m) => !m.text.includes('Segredo de outro escritório') || m.to === other.email)).toBe(true);
  });

  it('weekends and national holidays send nothing', async () => {
    const { ana, bruno, pessoal } = await office(app);
    await ana.post('/tasks', { title: 'Folha', assigneeId: bruno.userId, departmentId: pessoal, dueDate: '2026-10-19' });
    const mailer = new MemoryMailer();
    const saturday = await runDailyDigest({ db: app.db, mailer, appUrl: '', log: silentLog(), now: () => new Date('2026-10-24T11:00:00Z') });
    const holiday = await runDailyDigest({ db: app.db, mailer, appUrl: '', log: silentLog(), now: () => new Date('2026-11-02T11:00:00Z') });
    expect(saturday).toEqual({ skipped: 'not_business_day', date: '2026-10-24' });
    expect(holiday).toEqual({ skipped: 'not_business_day', date: '2026-11-02' });
    expect(mailer.outbox).toHaveLength(0);
  });

  it('only the owner decides who receives it; the person cannot turn it off', async () => {
    const { ana, bruno, carla, pessoal } = await office(app);
    await ana.post('/tasks', { title: 'Folha', assigneeId: bruno.userId, departmentId: pessoal, dueDate: '2026-10-20' });

    expect((await bruno.put(`/workspaces/current/members/${bruno.userId}/daily-digest`, { dailyDigest: false })).status).toBe(403);
    expect((await carla.put(`/workspaces/current/members/${bruno.userId}/daily-digest`, { dailyDigest: false })).status).toBe(403);
    const off = await ana.put(`/workspaces/current/members/${bruno.userId}/daily-digest`, { dailyDigest: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await ana.get('/workspaces/current/members')).body.find((m: { userId: string }) => m.userId === bruno.userId).dailyDigest).toBe(false);

    const mailer = new MemoryMailer();
    await runDailyDigest({ db: app.db, mailer, appUrl: '', log: silentLog(), now: () => TUESDAY_8AM });
    expect(mailer.outbox.some((m) => m.to === bruno.email)).toBe(false);

    expect((await ana.put(`/workspaces/current/members/${bruno.userId}/daily-digest`, { dailyDigest: true })).status).toBe(200);
    await runDailyDigest({ db: app.db, mailer, appUrl: '', log: silentLog(), now: () => TUESDAY_8AM });
    expect(mailer.outbox.some((m) => m.to === bruno.email)).toBe(true);

    const foreign = await registerUser(app, 'Outra Dona');
    expect([403, 404]).toContain((await foreign.put(`/workspaces/current/members/${bruno.userId}/daily-digest`, { dailyDigest: false })).status);
  });

  it('the choice made in "Incluir pessoa" comes with the membership', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const email = `sem-email-${randomUUID()}@teste.com`;
    const invite = await ana.post('/workspaces/current/invites', { name: 'Davi', email, role: 'viewer', dailyDigest: false });
    expect(invite.status).toBe(201);
    const guest = await registerUser(app, 'Davi', email);
    expect((await guest.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
    const row = (await ana.get('/workspaces/current/members')).body.find((m: { userId: string }) => m.userId === guest.userId);
    expect(row.dailyDigest).toBe(false);
  });
});
