// QA (lógica da Gestão, 08/12/2026): renovação do certificado digital (service-billing
// `ensureCertificateRenewals`, gancho em clients/fiscal.ts e no job diário), a cobrança da Tabela de
// serviços na conclusão e a razão social (clientDisplayName) nas tarefas.
// Hoje fixo: 2026-10-20 (terça) por EFFINANCE_TODAY (vitest.config.ts). O job recebe `now` próprio.
// Testes que provam defeito ficam falhando de propósito (ver o relatório).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, isBusinessDay, TASK_TIME_ZONE } from '@effinance/shared';
import type { App } from '../src/app';
import { runDailyJobs } from '../src/jobs/daily';
import { runDailyDigest } from '../src/jobs/daily-digest';
import { todayIn } from '../src/lib/clock';
import { MemoryMailer } from '../src/lib/mailer';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, member } from './task-helpers';

let app: App;
let ana: Client;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  ana = await registerUser(app, 'Ana Dona');
});

const TODAY = () => todayIn(TASK_TIME_ZONE);
const silentLog = () => ({ info: () => {}, warn: () => {}, error: () => {} });
/** 03:00 de São Paulo do dia `day` (horário do job). */
const at3am = (day: string) => new Date(`${day}T06:00:00Z`);
const jobs = (day: string) => runDailyJobs({ db: app.db, maintenanceDb: admin(), billingEnabled: false, log: silentLog(), now: () => at3am(day) });

let seed = 31_000_000;
async function newClient(
  c: Client,
  expiresAt: string | null,
  extra: { name?: string; tradeName?: string } = {},
): Promise<string> {
  seed += 13;
  const res = await c.post('/clients', {
    name: extra.name ?? `Cliente ${seed} Ltda`,
    tradeName: extra.tradeName,
    document: cnpj(seed),
    taxRegime: 'presumed_profit',
    contractStartDate: '2025-01-01',
    openedAt: '2020-01-01',
    documents: expiresAt ? [{ kind: 'digital_certificate', expiresAt, customName: null, note: 'A1' }] : [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

/** Salva os documentos do cliente como a tela (PUT /clients/:id/documents), mantendo o id do certificado. */
async function setCertificate(c: Client, clientId: string, expiresAt: string) {
  const docs = (await c.get(`/clients/${clientId}`)).body.documents as { id: string; kind: string }[];
  const cert = docs.find((d) => d.kind === 'digital_certificate');
  const res = await c.put(`/clients/${clientId}/documents`, {
    documents: [{ ...(cert ? { id: cert.id } : {}), kind: 'digital_certificate', expiresAt, customName: null, note: 'A1' }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

type Renewal = { id: string; due_date: string; status: string; assignee_id: string; department_id: string; department: string; category: string | null; priority: string; title: string };
async function renewals(clientId: string): Promise<Renewal[]> {
  return (await admin().execute(
    sql`select t.id, t.title, t.due_date::text as due_date, t.status, t.priority, t.assignee_id, t.department_id, d.name as department, k.name as category
          from tasks t join task_departments d on d.id = t.department_id left join task_categories k on k.id = t.category_id
         where t.client_id = ${clientId} and t.title = 'Renovar certificado digital' order by t.created_at, t.id`,
  )) as unknown as Renewal[];
}
async function departmentsLikeSocietario(): Promise<{ id: string; name: string }[]> {
  return (await admin().execute(sql`select id, name from task_departments where lower(name) like '%societ%' order by name`)) as unknown as { id: string; name: string }[];
}
async function departmentOf(userId: string): Promise<string | null> {
  const [row] = (await admin().execute(sql`select department_id from task_department_members where user_id = ${userId}`)) as unknown as { department_id: string }[];
  return row?.department_id ?? null;
}

// ---------------------------------------------------------------------------------------------------
describe('janela de criação e prazo (salvar o cadastro)', () => {
  it('vence em 10 → cria, prazo = vencimento − 3; em 11 → não cria', async () => {
    const t = TODAY();
    const in10 = await newClient(ana, addDays(t, 10));
    const in11 = await newClient(ana, addDays(t, 11));
    const r10 = await renewals(in10);
    expect(r10).toHaveLength(1);
    expect(r10[0]).toMatchObject({ due_date: addDays(t, 7), priority: 'high', status: 'todo', department: 'Societário', category: 'Certificado digital' });
    expect(await renewals(in11)).toHaveLength(0);
  });

  it('vence em 3, 2 e 0 dias e vencido há 5 e há 30 → prazo hoje (nunca antes de hoje)', async () => {
    const t = TODAY();
    for (const offset of [3, 2, 0, -5, -30]) {
      const id = await newClient(ana, addDays(t, offset));
      const r = await renewals(id);
      expect(r, `offset ${offset}`).toHaveLength(1);
      expect(r[0]!.due_date, `offset ${offset}`).toBe(t);
    }
  });

  it('vencido há 31 e há 40 dias → não cria', async () => {
    const t = TODAY();
    expect(await renewals(await newClient(ana, addDays(t, -31)))).toHaveLength(0);
    expect(await renewals(await newClient(ana, addDays(t, -40)))).toHaveLength(0);
  });

  // DEFEITO (regra omissa): o prazo não é ajustado a dia útil.
  it('prazo que cai no sábado vai para o dia útil anterior (vencimento 27/10 → prazo 23/10, não 24/10 sábado)', async () => {
    const id = await newClient(ana, '2026-10-27');
    const r = await renewals(id);
    expect(r).toHaveLength(1);
    expect(isBusinessDay(r[0]!.due_date), `prazo ${r[0]!.due_date}`).toBe(true);
    expect(r[0]!.due_date).toBe('2026-10-23');
  });

  // DEFEITO (regra omissa): feriado nacional (Finados 02/11/2026, segunda).
  it('prazo em feriado nacional vai para o dia útil anterior (job de 26/10, vencimento 05/11 → prazo 30/10)', async () => {
    const id = await newClient(ana, '2026-11-05'); // +16 hoje: o salvamento não cria
    expect(await renewals(id)).toHaveLength(0);
    await jobs('2026-10-26');
    const r = await renewals(id);
    expect(r).toHaveLength(1);
    expect(r[0]!.due_date).toBe('2026-10-30');
  });
});

// ---------------------------------------------------------------------------------------------------
describe('departamento Societário e categoria Certificado digital', () => {
  for (const name of ['SOCIETÁRIO', 'Societario', 'Societário e Legal']) {
    it(`reaproveita o departamento existente "${name}" (não cria outro)`, async () => {
      const dep = await ana.post('/tasks/departments', { name, memberIds: [] });
      expect(dep.status, JSON.stringify(dep.body)).toBe(201);
      const id = await newClient(ana, addDays(TODAY(), 5));
      const r = await renewals(id);
      expect(r).toHaveLength(1);
      expect(r[0]!.department_id).toBe(dep.body.id);
      expect(await departmentsLikeSocietario()).toHaveLength(1);
    });
  }

  it('sem departamento Societário: cria "Societário" uma vez (dois clientes, dois salvamentos)', async () => {
    await newClient(ana, addDays(TODAY(), 5));
    await newClient(ana, addDays(TODAY(), 6));
    expect((await departmentsLikeSocietario()).map((d) => d.name)).toEqual(['Societário']);
  });

  it('categoria "Certificado digital" excluída é recriada; existente com outra caixa é reaproveitada', async () => {
    const cats = (await ana.get('/tasks/categories')).body as { id: string; name: string }[];
    const cert = cats.find((c) => c.name === 'Certificado digital')!;
    expect((await ana.del(`/tasks/categories/${cert.id}`)).status).toBe(204);
    const a = await newClient(ana, addDays(TODAY(), 5));
    expect((await renewals(a))[0]!.category).toBe('Certificado digital');

    const recreated = ((await ana.get('/tasks/categories')).body as { id: string; name: string }[]).find((c) => c.name === 'Certificado digital')!;
    expect((await ana.put(`/tasks/categories/${recreated.id}`, { name: 'CERTIFICADO DIGITAL', icon: 'tag', color: '#152B61' })).status).toBeLessThan(300);
    const b = await newClient(ana, addDays(TODAY(), 5));
    expect((await renewals(b))[0]!.category).toBe('CERTIFICADO DIGITAL');
    const n = (await admin().execute(sql`select count(*)::int as n from task_categories where lower(name) = 'certificado digital'`)) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('quem recebe a tarefa', () => {
  it('departamento com 1 membro: o membro (não quem salvou)', async () => {
    const bruno = await member(app, ana, 'editor', 'Bruno Societário');
    const dep = await ana.post('/tasks/departments', { name: 'Societário', memberIds: [bruno.userId] });
    const id = await newClient(ana, addDays(TODAY(), 5));
    expect((await renewals(id))[0]).toMatchObject({ assignee_id: bruno.userId, department_id: dep.body.id });
  });

  it('departamento sem membros, salvo por quem não tem departamento: quem salvou', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5));
    expect((await renewals(id))[0]!.assignee_id).toBe(ana.userId);
  });

  // DEFEITO: com Societário sem membros, a tarefa vai para quem salvou mas fica no departamento
  // Societário, quebrando a regra do sistema "o departamento da tarefa é o do responsável"; editar o
  // departamento do responsável (até só renomear) leva a tarefa embora do Societário.
  it('sem membros no Societário e quem salvou é do Fiscal: a tarefa fica no departamento do responsável e não muda sozinha', async () => {
    const fiscal = await ana.post('/tasks/departments', { name: 'Fiscal', memberIds: [ana.userId] });
    const id = await newClient(ana, addDays(TODAY(), 5));
    const [task] = await renewals(id);
    expect(task!.assignee_id).toBe(ana.userId);
    // Corrigido (08/12): departamento da tarefa = departamento do responsável (resolveTaskDepartment).
    expect(task!.department).toBe('Fiscal');
    expect(await departmentOf(ana.userId)).toBe(task!.department_id);
    expect((await ana.put(`/tasks/departments/${fiscal.body.id}`, { name: 'Fiscal e Tributário', memberIds: [ana.userId] })).status).toBe(200);
    const [after] = await renewals(id);
    expect(after!.department_id).toBe(task!.department_id);
  });

  it('2 membros no Societário: recebe quem tem menos tarefas abertas (corrigido 08/12: distribuição)', async () => {
    const m1 = await member(app, ana, 'editor', 'Membro Um');
    const m2 = await member(app, ana, 'editor', 'Membro Dois');
    const dep = await ana.post('/tasks/departments', { name: 'Societário', memberIds: [m1.userId, m2.userId] });
    expect(dep.status).toBe(201);
    // m1 já tem uma tarefa aberta: a renovação vai para m2.
    expect((await m1.post('/tasks', { title: 'Alteração contratual', departmentId: dep.body.id, assigneeId: m1.userId })).status).toBe(201);
    const id = await newClient(ana, addDays(TODAY(), 5));
    expect((await renewals(id))[0]!.assignee_id).toBe(m2.userId);
  });

  it('job diário com Societário sem membros: o dono', async () => {
    const bruno = await member(app, ana, 'editor', 'Bruno Editor');
    const id = await newClient(bruno, '2026-11-10'); // +21: o salvamento não cria
    expect(await renewals(id)).toHaveLength(0);
    await jobs('2026-11-01');
    expect((await renewals(id))[0]!.assignee_id).toBe(ana.userId);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('ciclo de vida', () => {
  it('cliente inativo: nem o salvamento nem o job criam', async () => {
    const id = await newClient(ana, null);
    expect((await ana.post(`/clients/${id}/inactivate`, { date: TODAY(), reason: 'other', notes: 'Encerrou' })).status).toBe(200);
    await setCertificate(ana, id, addDays(TODAY(), 5));
    expect(await renewals(id)).toHaveLength(0);
    await jobs(TODAY());
    expect(await renewals(id)).toHaveLength(0);
  });

  it('renovado: o novo vencimento não cria agora; o job do ciclo seguinte cria uma (e só uma)', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5));
    const [first] = await renewals(id);
    expect((await ana.patch(`/tasks/${first!.id}/status`, { status: 'done' })).status).toBe(200);
    await setCertificate(ana, id, '2027-10-25');
    expect(await renewals(id)).toHaveLength(1);
    await jobs('2027-10-14'); // +11
    expect(await renewals(id)).toHaveLength(1);
    await jobs('2027-10-15'); // +10
    await jobs('2027-10-16');
    const all = await renewals(id);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ due_date: '2027-10-22', status: 'todo' });
  });

  // DEFEITO: cada data diferente digitada dentro da janela cria outra tarefa (correção de digitação
  // duplica a tarefa de renovação).
  it('corrigir a data do certificado (25/10 → 26/10 → 27/10) não cria várias tarefas abertas', async () => {
    const id = await newClient(ana, '2026-10-25');
    await setCertificate(ana, id, '2026-10-26');
    await setCertificate(ana, id, '2026-10-27');
    const open = (await renewals(id)).filter((r) => r.status === 'todo');
    expect(open.map((r) => r.due_date)).toHaveLength(1);
  });

  it('tarefa excluída não volta (salvar de novo e job)', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5));
    const [task] = await renewals(id);
    expect((await ana.del(`/tasks/${task!.id}`)).status).toBe(204);
    await setCertificate(ana, id, addDays(TODAY(), 5));
    await jobs(TODAY());
    expect(await renewals(id)).toHaveLength(0);
  });

  it('job diário: cria em todos os escritórios, não duplica ao rodar de novo nem com o salvamento', async () => {
    const other = await registerUser(app, 'Outra Dona');
    const a = await newClient(ana, '2026-11-10');
    const b = await newClient(other, '2026-11-10');
    const saved = await newClient(ana, addDays(TODAY(), 5)); // criada pelo salvamento
    expect(await renewals(saved)).toHaveLength(1);
    await jobs(TODAY());
    expect(await renewals(saved)).toHaveLength(1);
    await jobs('2026-11-01');
    await jobs('2026-11-01');
    await jobs('2026-11-02');
    expect(await renewals(a)).toHaveLength(1);
    expect(await renewals(b)).toHaveLength(1);
    expect(await renewals(saved)).toHaveLength(1);
    const ws = (await admin().execute(
      sql`select count(distinct workspace_id)::int as n from tasks where title = 'Renovar certificado digital'`,
    )) as unknown as { n: number }[];
    expect(ws[0]!.n).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('onde a tarefa aparece', () => {
  it('e-mail diário do responsável (próximos 7 dias) e "Minhas tarefas" do Início, com a razão social', async () => {
    const bruno = await member(app, ana, 'editor', 'Bruno Societário');
    await ana.post('/tasks/departments', { name: 'Societário', memberIds: [bruno.userId] });
    await newClient(ana, addDays(TODAY(), 10), { name: 'Jorvic do Brasil Ltda', tradeName: 'Jorvic' });

    const mailer = new MemoryMailer();
    await runDailyDigest({ db: app.db, mailer, appUrl: 'https://efficio.com.br', log: silentLog(), now: () => new Date('2026-10-20T11:00:00Z') });
    const toBruno = mailer.outbox.find((m) => m.to === bruno.email);
    expect(toBruno?.text).toContain('PRÓXIMOS 7 DIAS (1)\n• 27/10 · Renovar certificado digital — Jorvic do Brasil Ltda');

    const home = (await bruno.get('/tasks/home')).body;
    const mine = home.mine.tasks as { title: string; client: { name: string } | null; priority: string; dueDate: string }[];
    expect(mine.find((t) => t.title === 'Renovar certificado digital')).toMatchObject({ client: { name: 'Jorvic do Brasil Ltda' }, priority: 'high', dueDate: '2026-10-27' });
    expect(home.mine.open).toBeGreaterThanOrEqual(1);
  });

  it('lista de tarefas e detalhe mostram a razão social, não o nome fantasia', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5), { name: 'Jorvic do Brasil Ltda', tradeName: 'Jorvic' });
    const [task] = await renewals(id);
    const list = (await ana.get(`/tasks?scope=all&clientId=${id}`)).body;
    const items = (list.items ?? list.tasks ?? list) as { id: string; client: { name: string } }[];
    expect(items.find((t) => t.id === task!.id)?.client.name).toBe('Jorvic do Brasil Ltda');
    expect((await ana.get(`/tasks/${task!.id}`)).body.client.name).toBe('Jorvic do Brasil Ltda');
  });

  // DEFEITO (baixa): o histórico da troca de cliente ainda grava o nome fantasia (service.ts:581).
  it('histórico de troca de cliente usa a razão social', async () => {
    const a = await newClient(ana, addDays(TODAY(), 5), { name: 'Jorvic do Brasil Ltda', tradeName: 'Jorvic' });
    const b = await newClient(ana, null, { name: 'Padaria Aurora Comércio de Pães Ltda', tradeName: 'Padaria Aurora' });
    const [task] = await renewals(a);
    expect((await ana.patch(`/tasks/${task!.id}`, { clientId: b })).status).toBe(200);
    const history = JSON.stringify((await ana.get(`/tasks/${task!.id}/history`)).body);
    expect(history).toContain('Jorvic do Brasil Ltda');
    expect(history).toContain('Padaria Aurora Comércio de Pães Ltda');
  });
});

// ---------------------------------------------------------------------------------------------------
describe('conclusão e cobrança (Tabela de serviços)', () => {
  async function priceCertificate(amount: number) {
    const cert = ((await ana.get('/service-prices')).body.items as { categoryId: string; categoryName: string }[]).find((i) => i.categoryName === 'Certificado digital')!;
    expect((await ana.post(`/service-prices/${cert.categoryId}/periods`, { amount })).status).toBe(200);
  }
  const incomes = async (clientId: string) =>
    (await admin().execute(
      sql`select amount::int as amount, date::text as date, paid, description, payment_method from transactions where contact_id = ${clientId} and type = 'income'`,
    )) as unknown as { amount: number; date: string; paid: boolean; description: string; payment_method: string }[];

  it('com preço: concluir gera 1 conta a receber no próximo vencimento do honorário (dia 5 → 05/11)', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5));
    expect((await ana.post(`/clients/${id}/fees`, { amount: 100_000, dueDay: 5 })).status).toBeLessThan(300);
    await priceCertificate(18_000);
    const [task] = await renewals(id);
    expect((await ana.patch(`/tasks/${task!.id}/status`, { status: 'done' })).status).toBe(200);
    const list = await incomes(id);
    const service = list.filter((t) => t.description.startsWith('Certificado digital'));
    expect(service).toHaveLength(1);
    expect(service[0]).toMatchObject({ amount: 18_000, date: '2026-11-05', paid: false, payment_method: 'bank_slip' });
  });

  it('sem preço: concluir não gera cobrança', async () => {
    const id = await newClient(ana, addDays(TODAY(), 5));
    const [task] = await renewals(id);
    expect((await ana.patch(`/tasks/${task!.id}/status`, { status: 'done' })).status).toBe(200);
    expect((await incomes(id)).filter((t) => t.description.startsWith('Certificado digital'))).toHaveLength(0);
  });

  it('colaborador sem acesso ao financeiro conclui: a cobrança é gerada (sem erro 500)', async () => {
    const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
    await ana.post('/tasks/departments', { name: 'Societário', memberIds: [carla.userId] });
    const id = await newClient(ana, addDays(TODAY(), 5));
    await priceCertificate(18_000);
    const [task] = await renewals(id);
    expect(task!.assignee_id).toBe(carla.userId);
    const res = await carla.patch(`/tasks/${task!.id}/status`, { status: 'done' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await incomes(id)).filter((t) => t.description.startsWith('Certificado digital'))).toHaveLength(1);
  });
});
