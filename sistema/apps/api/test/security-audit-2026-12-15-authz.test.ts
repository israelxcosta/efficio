// Auditoria de autorização e isolamento entre escritórios — 15/12/2026 (dados bancários: boletos Bradesco).
// Dois escritórios com remessas reais geradas pela API (os dois com nosso número 1) e os papéis Dono, Sócio,
// Administrador (editor), Colaborador (viewer) e Colaborador com `finance` ajustado. Cada teste "OK:" prova uma
// defesa; "FALHA:" prova uma falha (fica falhando de propósito).
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec1512_authz \
//     npx vitest run test/security-audit-2026-12-15-authz.test.ts

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client, type Res } from './helpers';
import { cnpj, member, workspaceOf } from './task-helpers';

let app: App;
const MARK = 'ZQ1512';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Probe = [Method, string, unknown?];

function call(c: Client, [method, url, body]: Probe): Promise<Res<any>> {
  switch (method) {
    case 'GET':
      return c.get(url);
    case 'POST':
      return c.post(url, body);
    case 'PUT':
      return c.put(url, body);
    case 'PATCH':
      return c.patch(url, body);
    default:
      return c.del(url, body);
  }
}

function must(res: Res<any>, status: number, what: string) {
  expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

const rows = async <T = any>(q: ReturnType<typeof sql>) => [...(await admin().execute(q))] as T[];

/** Text drawn by pdf-lib with the standard fonts: hex strings (WinAnsi) inside Flate content streams. */
function pdfText(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  let out = '';
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let body = Buffer.from(raw.slice(start, end), 'latin1');
    try {
      body = inflateSync(body);
    } catch {
      /* not compressed */
    }
    const text = body.toString('latin1');
    for (const h of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += Buffer.from(h[1]!, 'hex').toString('latin1') + ' ';
    for (const p of text.matchAll(/\(((?:[^()\\]|\\.)*)\)\s*Tj/g)) out += p[1] + ' ';
    re.lastIndex = end;
  }
  return out;
}

const SETTINGS = { agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620', issuer: 'company', nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100 };

function retorno(det: { nosso: number; occ: string; amount: number; paid?: number }[], companyCode = '6112620') {
  const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
  const lines = det.map((d) => {
    const a = Array.from({ length: 400 }, () => ' ');
    const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
    const n13 = (v: number) => String(v).padStart(13, '0');
    put(1, '1');
    put(71, String(d.nosso).padStart(11, '0'));
    put(109, d.occ);
    put(111, '101126');
    put(153, n13(d.amount));
    if (d.paid !== undefined) put(254, n13(d.paid));
    put(296, '101126');
    return a.join('');
  });
  return [header, ...lines, '9'.padEnd(400), '\x1A'].join('\r\n');
}

// ---------------------------------------------------------------------------------------------------
// Cenário. Escritório A: Ana (dona), Pedro (sócio), Bruno (editor), Carla (colaboradora), Fábio (colaborador
// com `finance`). Escritório B: Beto (dono). Hoje fixo: 2026-10-20; honorário de 10/2026 vence em 10/11/2026.
// ---------------------------------------------------------------------------------------------------

interface Office {
  owner: Client;
  ws: string;
  account: string;
  client: string;
  fee: string;
  service: string;
  installments: string[];
  remessa: string;
  boletos: { id: string; nosso: number; amount: number; due: string }[];
  task?: string;
  charge?: string;
}

interface World {
  a: Office;
  b: Office;
  pedro: Client;
  bruno: Client;
  carla: Client;
  fabio: Client;
  inviteA: string;
}
let w: World;

let docSeed = 51_000_000;

async function setupOffice(owner: Client, tag: string, opts: { instagram: string; phone: string; withExtras: boolean; carla?: Client }): Promise<Office> {
  const ws = await workspaceOf(owner);
  const account = must(await owner.post('/accounts', { name: `Conta ${tag}`, type: 'checking', initialBalance: 0 }), 201, 'conta').id;
  must(await owner.put('/boletos/settings', { ...SETTINGS, accountId: account }), 200, 'configuração de cobrança');
  docSeed += 7;
  must(
    await owner.put('/office', {
      document: cnpj(docSeed),
      legalName: `Escritório ${tag} ${MARK} Ltda`,
      phone: opts.phone,
      email: `contato@${tag.toLowerCase()}.com.br`,
      instagram: opts.instagram,
    }),
    200,
    'escritório',
  );
  docSeed += 7;
  const client = must(
    await owner.post('/clients', {
      name: `Pagador ${tag} ${MARK} Ltda`, tradeName: `Pagador ${tag}`, document: cnpj(docSeed), taxRegime: 'simples_nacional', simplesAnnex: 'III',
      contractStartDate: '2026-03-01', zipCode: '01311902', street: `Rua ${tag} ${MARK}`, number: '1000', district: 'Bela Vista',
    }),
    201,
    'cliente',
  ).id;
  must(await owner.post(`/clients/${client}/fees`, { amount: 100000 }), 201, 'honorário');
  expect((await owner.post('/fee-charges/generate', { competence: '2026-10' })).status).toBeLessThan(300);
  const list = (await owner.get('/transactions?type=income&pageSize=200')).body.items as any[];
  const fee = list.find((t) => t.contactId === client && t.feeKind === 'fee').id as string;
  const office: Office = { owner, ws, account, client, fee, service: '', installments: [], remessa: '', boletos: [] };

  if (opts.withExtras) {
    // Avulso no mesmo vencimento do honorário (entra no mesmo boleto).
    office.service = must(
      await owner.post('/transactions', { type: 'income', description: `Certificado ${MARK}`, amount: 20000, date: '2026-11-10', accountId: account, contactId: client }),
      201,
      'avulso',
    )[0].id;
    // Parcelado a receber: 25/10, 25/11, 25/12 (o de 25/11 vai para um boleto).
    const inst = must(
      await owner.post('/transactions', { type: 'income', description: `Parcelado ${MARK}`, amount: 30000, date: '2026-10-25', recurrenceKind: 'installment', installments: 3, contactId: client, accountId: account }),
      201,
      'parcelado',
    ) as any[];
    office.installments = inst.map((t) => t.id);
    // Tarefa com preço, concluída pela colaboradora: cobra o cliente (vence 10/11, entra no boleto do honorário).
    const dept = must(await owner.post('/tasks/departments', { name: `Fiscal ${MARK}`, memberIds: [owner.userId, opts.carla!.userId] }), 201, 'departamento').id;
    const cat = must(await owner.post('/tasks/categories', { name: `Alteração ${MARK}` }), 201, 'categoria de tarefa').id;
    must(await owner.post(`/service-prices/${cat}/periods`, { amount: 45000, startDate: '2026-01-01' }), 200, 'preço');
    office.task = must(await owner.post('/tasks', { title: `Tarefa ${MARK}`, clientId: client, categoryId: cat, departmentId: dept, assigneeId: opts.carla!.userId, dueDate: '2026-10-30' }), 201, 'tarefa').id;
    must(await opts.carla!.patch(`/tasks/${office.task}/status`, { status: 'done' }), 200, 'concluir tarefa');
    const [charge] = await rows<{ transaction_id: string }>(sql`select transaction_id from task_charges where task_id = ${office.task}`);
    office.charge = charge!.transaction_id;
  }

  const prev = must(await owner.get('/boletos/preview?from=2026-11-01&to=2026-11-30'), 200, 'prévia');
  const gen = must(await owner.post('/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: prev.items.map((i: any) => i.key) }), 201, 'remessa');
  office.remessa = gen.fileId;
  office.boletos = (
    await rows<{ id: string; nosso_numero: string; amount: string; due_date: string }>(
      sql`select id, nosso_numero::text, amount::text, due_date::text from boletos where workspace_id = ${ws} order by nosso_numero`,
    )
  ).map((r) => ({ id: r.id, nosso: Number(r.nosso_numero), amount: Number(r.amount), due: r.due_date }));
  return office;
}

/** Everything A stores about boletos and money (whole rows), to prove an attempt changed nothing. */
async function moneyPrint(ws: string): Promise<string> {
  const parts: string[] = [];
  for (const table of ['billing_settings', 'boletos', 'boleto_items', 'boleto_files', 'transactions', 'offices', 'accounts']) {
    const [r] = await rows<{ fp: string }>(
      sql.raw(`select count(*)::text || ':' || coalesce(md5(string_agg(row_to_json(t)::text, '|' order by row_to_json(t)::text)), '') as fp from "${table}" t where workspace_id = '${ws}'`),
    );
    parts.push(`${table}=${r!.fp}`);
  }
  return parts.join(' ');
}

beforeAll(async () => {
  app = await createTestApp();
  await resetDb(app);
  const ana = await registerUser(app, `Ana ${MARK}`);
  const pedro = await member(app, ana, 'partner', 'Pedro Sócio');
  const bruno = await member(app, ana, 'editor', 'Bruno Admin');
  const carla = await member(app, ana, 'viewer', 'Carla Colab');
  const fabio = await member(app, ana, 'viewer', 'Fábio Colab Financeiro');
  must(await ana.put(`/workspaces/current/members/${fabio.userId}/permissions`, { overrides: { finance: true } }), 200, 'ajuste do Fábio');
  // Tentativa de dar `office` (chave só do dono) ao Bruno: deve ser descartada.
  must(await ana.put(`/workspaces/current/members/${bruno.userId}/permissions`, { overrides: { office: true, members: true } }), 200, 'ajuste do Bruno');
  const beto = await registerUser(app, `Beto ${MARK}`);
  const a = await setupOffice(ana, 'A', { instagram: 'escritorio.alfa', phone: '(19) 99111-2222', withExtras: true, carla });
  const b = await setupOffice(beto, 'B', { instagram: 'escritorio.beta', phone: '(11) 98333-4444', withExtras: false });
  const inviteA = must(await ana.post('/workspaces/current/invites', { email: `pendente-${randomUUID()}@teste.com`, role: 'viewer' }), 201, 'convite pendente').id;
  w = { a, b, pedro, bruno, carla, fabio, inviteA };
}, 180_000);

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------------------------------
// 0. Inventário de rotas (do próprio Fastify) + 401 sem sessão.
// ---------------------------------------------------------------------------------------------------

describe('inventário', () => {
  it('OK: inventário completo gravado; toda rota fora da lista pública responde 401 sem sessão', async () => {
    const lines = app.printRoutes({ commonPrefix: false }).split('\n').filter(Boolean);
    const stack: string[] = [];
    const routes: [string, string][] = [];
    for (const l of lines) {
      const at = l.search(/[├└]── /);
      if (at < 0) continue;
      const depth = at / 4;
      const m = l.slice(at + 4).match(/^(.*?)(?: \(([^)]*)\))?$/)!;
      stack[depth] = (depth ? stack[depth - 1]! : '') + m[1]!;
      stack.length = depth + 1;
      for (const method of m[2]?.split(', ') ?? []) if (method !== 'HEAD' && method !== 'OPTIONS') routes.push([method, stack[depth]!.replace(/(.)\/$/, '$1')]);
    }
    const unique = [...new Map(routes.map((r) => [`${r[0]} ${r[1]}`, r])).values()].sort((x, y) => x[1].localeCompare(y[1]) || x[0].localeCompare(y[0]));
    expect(unique.length).toBeGreaterThan(250);
    const dir = process.env.AUDIT_OUT ?? '/tmp/claude-0/-home-user-efficio/b7474d0d-1c85-5ad0-a019-6fbdcb5c3257/scratchpad/audit1512';
    try {
      writeFileSync(`${dir}/rotas-authz.txt`, unique.map(([m, p]) => `${m.padEnd(6)} ${p}`).join('\n') + '\n');
    } catch {
      /* the scratchpad may not exist on another machine */
    }
    const PUBLIC = [
      /^\/api\/health/,
      /^\/api\/auth\/(register|refresh|login|logout|mfa\/verify|password\/forgot|password\/reset)$/,
      /^\/api\/public\//,
      /^\/api\/invites\/:token$/,
      /^\/api\/billing\/(plans|webhooks\/mercadopago)$/,
      /^\/api\/open-finance\/webhooks\//,
    ];
    const fill = (path: string) =>
      path
        .replace(':month', '2026-10')
        .replace(':period', '2026-10')
        .replace(':year', '2026')
        .replace(':regime', 'simples_nacional')
        .replace(':token', 'x'.repeat(43))
        .replace(':cnpj', cnpj(12_345_678))
        .replace(':cep', '01001000')
        .replace(':code', '4711302')
        .replace(/:[a-zA-Z]+/g, () => randomUUID());
    const open: string[] = [];
    for (const [method, path] of unique) {
      if (!path.startsWith('/api') || PUBLIC.some((r) => r.test(path))) continue;
      const res = await app.inject({ method: method as Method, url: fill(path), payload: method === 'GET' || method === 'DELETE' ? undefined : {} });
      if (res.statusCode === 404 && /^\/api\/billing\//.test(path)) continue;
      if (res.statusCode !== 401) open.push(`${method} ${path} → ${res.statusCode}`);
    }
    expect(open, 'rotas que respondem sem sessão').toEqual([]);
  });

  it('OK: o cenário tem os dois escritórios com nosso número 1 (colisão proposital entre tenants)', () => {
    expect(w.a.boletos.map((b) => b.nosso)).toEqual([1, 2]);
    expect(w.b.boletos.map((b) => b.nosso)).toEqual([1]);
    expect(w.a.boletos[0]!.amount).toBe(100000 + 20000 + 45000);
  });
});

// ---------------------------------------------------------------------------------------------------
// 1. /boletos — BFLA por papel e chave.
// ---------------------------------------------------------------------------------------------------

describe('/boletos — papéis e chaves', () => {
  const reads = (): Probe[] => [
    ['GET', '/boletos/settings'],
    ['GET', '/boletos/preview?from=2026-11-01&to=2026-11-30'],
    ['GET', '/boletos'],
    ['GET', '/boletos/files'],
    ['GET', `/boletos/files/${w.a.remessa}/download`],
    ['GET', `/boletos/files/${w.a.remessa}/pdf`],
    ['GET', `/boletos/${w.a.boletos[0]!.id}/pdf`],
  ];
  // Writes that change nothing even when allowed (ids that do not exist / nothing new to send).
  const harmlessWrites = (): Probe[] => [
    ['POST', `/boletos/${randomUUID()}/cancel`],
    ['POST', '/boletos/test-file'],
  ];
  // Marking a remessa as refused needs `office` (owner) since 17/12 (M6/AUTHZ-1512-01).
  const ownerWrites = (): Probe[] => [['POST', `/boletos/files/${randomUUID()}/reject`]];

  it('OK: colaboradora (sem finance) leva 403 em tudo; dono, sócio, editor e colaborador com finance leem', async () => {
    const before = await moneyPrint(w.a.ws);
    for (const p of [...reads(), ...harmlessWrites(), ...ownerWrites(), ['POST', '/boletos/retorno', { name: 'X.RET', content: retorno([{ nosso: 1, occ: '06', amount: 165000, paid: 165000 }]) }] as Probe, ['POST', '/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: [] }] as Probe]) {
      expect((await call(w.carla, p)).status, `colaboradora ${p[0]} ${p[1]}`).toBe(403);
    }
    for (const [who, c] of [['dona', w.a.owner], ['sócio', w.pedro], ['editor', w.bruno], ['colab+finance', w.fabio]] as const) {
      for (const p of reads()) expect((await call(c, p)).status, `${who} ${p[0]} ${p[1]}`).toBe(200);
      for (const p of harmlessWrites()) expect([200, 404], `${who} ${p[0]} ${p[1]}`).toContain((await call(c, p)).status);
      for (const p of ownerWrites()) expect((await call(c, p)).status, `${who} ${p[0]} ${p[1]}`).toBe(who === 'dona' ? 404 : 403);
    }
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: só a dona grava a configuração de cobrança (office); sócio, editor com `office` ajustado e colaborador com finance: 403', async () => {
    const before = await moneyPrint(w.a.ws);
    const body = { ...SETTINGS, agency: '9999', account: '7654321', accountId: w.a.account, nextNossoNumero: 50 };
    for (const [who, c] of [['sócio', w.pedro], ['editor (office ajustado)', w.bruno], ['colab+finance', w.fabio], ['colaboradora', w.carla]] as const) {
      expect((await c.put('/boletos/settings', body)).status, who).toBe(403);
    }
    // O ajuste `office: true` foi descartado (chave só do dono).
    const perms = must(await w.a.owner.get(`/workspaces/current/members/${w.bruno.userId}/permissions`), 200, 'permissões do Bruno');
    expect(JSON.stringify(perms)).not.toMatch(/"office":true/);
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: mass assignment na configuração — workspaceId, id, nextRemessaSeq e configured extras são ignorados', async () => {
    const [before] = await rows(sql`select next_remessa_seq, workspace_id from billing_settings where workspace_id = ${w.b.ws}`);
    const res = await w.b.owner.put('/boletos/settings', {
      ...SETTINGS, accountId: w.b.account, nextNossoNumero: 10, workspaceId: w.a.ws, id: randomUUID(), nextRemessaSeq: 1, configured: false, updatedAt: '2000-01-01',
    });
    expect(res.status).toBe(200);
    const [after] = await rows(sql`select next_remessa_seq, workspace_id from billing_settings where workspace_id = ${w.b.ws}`);
    expect(after).toEqual(before); // remessa seq not rewound by the body
    const [aRow] = await rows(sql`select next_nosso_numero::text as n from billing_settings where workspace_id = ${w.a.ws}`);
    expect(aRow!.n).toBe('3');
    // Conta de recebimento de outro escritório: 404.
    expect((await w.b.owner.put('/boletos/settings', { ...SETTINGS, accountId: w.a.account, nextNossoNumero: 10 })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------------
// 2. /boletos — BOLA/IDOR entre escritórios com ids reais.
// ---------------------------------------------------------------------------------------------------

describe('/boletos — isolamento entre escritórios', () => {
  it('OK: B não baixa remessa, PDF de boleto/remessa, nem cancela/recusa nada de A (404) e A não muda', async () => {
    const before = await moneyPrint(w.a.ws);
    const probes: Probe[] = [
      ['GET', `/boletos/files/${w.a.remessa}/download`],
      ['GET', `/boletos/files/${w.a.remessa}/pdf`],
      ['GET', `/boletos/${w.a.boletos[0]!.id}/pdf`],
      ['GET', `/boletos/${w.a.boletos[1]!.id}/pdf`],
      ['POST', `/boletos/${w.a.boletos[0]!.id}/cancel`],
      ['POST', `/boletos/files/${w.a.remessa}/reject`],
    ];
    for (const p of probes) {
      const res = await call(w.b.owner, p);
      expect(res.status, `${p[0]} ${p[1]}`).toBe(404);
      expect(String(res.raw.body)).not.toContain(MARK);
    }
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: filtros com ids de A (clientId, clientIds, keys) não trazem nem geram nada de A', async () => {
    const before = await moneyPrint(w.a.ws);
    const list = must(await w.b.owner.get(`/boletos?clientId=${w.a.client}`), 200, 'lista');
    expect(list).toEqual({ items: [], total: 0 });
    const prev = must(await w.b.owner.get(`/boletos/preview?from=2026-10-01&to=2026-12-31&clientIds=${w.a.client}`), 200, 'prévia');
    expect(prev).toEqual({ items: [], total: 0 });
    const all = must(await w.b.owner.get('/boletos/preview?from=2026-01-01&to=2026-12-31'), 200, 'prévia geral');
    expect(JSON.stringify(all)).not.toContain(w.a.client);
    const files = must(await w.b.owner.get('/boletos/files'), 200, 'arquivos');
    expect(files.items.map((f: any) => f.id)).toEqual([w.b.remessa]);
    const gen = await w.b.owner.post('/boletos/remessa', { from: '2026-10-01', to: '2026-12-31', clientIds: [w.a.client], keys: [`${w.a.client}:2026-11-25`, `${w.a.client}:2026-12-25`] });
    expect(gen.status).toBe(422);
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: retorno de B que paga o nosso número 1 dá baixa só no boleto 1 de B; o boleto 1 de A e seus lançamentos ficam', async () => {
    const before = await moneyPrint(w.a.ws);
    const res = await w.b.owner.post('/boletos/retorno', { name: `B${MARK}.RET`, content: retorno([{ nosso: 1, occ: '06', amount: 100000, paid: 100000 }]) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ paid: 1, unknown: 0 });
    const [bBoleto] = await rows(sql`select status from boletos where workspace_id = ${w.b.ws} and nosso_numero = 1`);
    expect(bBoleto!.status).toBe('paid');
    const [bFee] = await rows(sql`select paid from transactions where id = ${w.b.fee}`);
    expect(bFee!.paid).toBe(true);
    expect(await moneyPrint(w.a.ws)).toBe(before);
    // E o contrário: A importa um retorno com o nosso número 1 no valor de B — só o boleto de A é lido (divergente), B não muda.
    const bBefore = await moneyPrint(w.b.ws);
    const resA = await w.a.owner.post('/boletos/retorno', { name: `A${MARK}.RET`, content: retorno([{ nosso: 1, occ: '02', amount: 165000 }]) });
    expect(resA.status).toBe(200);
    expect(await moneyPrint(w.b.ws)).toBe(bBefore);
    const [aBoleto] = await rows(sql`select status from boletos where workspace_id = ${w.a.ws} and nosso_numero = 1`);
    expect(aBoleto!.status).toBe('registered');
  });

  it('OK: o PDF do boleto traz só o escritório e o pagador do próprio escritório (nada do outro, mesmo nosso número)', async () => {
    const res = await w.a.owner.get(`/boletos/${w.a.boletos[1]!.id}/pdf`);
    expect(res.status).toBe(200);
    const textA = pdfText(res.raw.rawPayload);
    expect(textA).toContain('escritorio.alfa');
    expect(textA.toUpperCase()).toContain('PAGADOR A');
    for (const leak of ['escritorio.beta', 'PAGADOR B', 'ESCRITÓRIO B', 'Escritório B', 'Pagador B', '98333']) expect(textA, leak).not.toContain(leak);
  });

  it('OK: RLS como segunda barreira — o papel do app com o escritório A não vê nem grava linhas de boleto de B', async () => {
    const tables = ['billing_settings', 'boletos', 'boleto_items', 'boleto_files'];
    const seen = await admin().transaction(async (tx) => {
      await tx.execute(sql`set local role effinance_app`);
      await tx.execute(sql`select set_config('app.workspace_id', ${w.a.ws}, true)`);
      const out: Record<string, number> = {};
      for (const t of tables) {
        const [r] = [...(await tx.execute(sql.raw(`select count(*)::int as n from ${t} where workspace_id = '${w.b.ws}'`)))] as { n: number }[];
        out[t] = r!.n;
      }
      const [own] = [...(await tx.execute(sql`select count(*)::int as n from boletos`))] as { n: number }[];
      out.own = own!.n;
      return out;
    });
    expect(seen).toEqual({ billing_settings: 0, boletos: 0, boleto_items: 0, boleto_files: 0, own: 2 });
    await expect(
      admin().transaction(async (tx) => {
        await tx.execute(sql`set local role effinance_app`);
        await tx.execute(sql`select set_config('app.workspace_id', ${w.a.ws}, true)`);
        await tx.execute(sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${w.b.ws}, 'retorno', 'X.RET', 'x', ${randomUUID()})`);
      }),
    ).rejects.toThrow();
    const none = await admin().transaction(async (tx) => {
      await tx.execute(sql`set local role effinance_app`);
      return [...(await tx.execute(sql`select count(*)::int as n from boletos`))] as { n: number }[];
    });
    expect(none[0]!.n).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------
// 3. Trava de lançamento em boleto ativo (assertNotInActiveBoleto) em todos os caminhos de escrita.
// ---------------------------------------------------------------------------------------------------

describe('lançamentos em boleto ativo', () => {
  const txPrint = async () =>
    (await rows(sql`select id, amount::text, date::text, contact_id, paid from transactions where workspace_id = ${w.a.ws} order by id`)).map((r) => JSON.stringify(r)).join('|');

  it('OK: editor não muda valor/vencimento/cliente, não exclui, não antecipa, não muda empregados nem antecipa parcelas (422) — por nenhum caminho', async () => {
    const before = await txPrint();
    const other = must(await w.a.owner.post('/clients', { name: `Outro ${MARK} Ltda`, document: cnpj(77_000_013), taxRegime: 'presumed_profit', contractStartDate: '2025-01-10' }), 201, 'outro cliente').id;
    const [i1, i2] = w.a.installments;
    const probes: Probe[] = [
      ['PUT', `/transactions/${w.a.fee}`, { amount: 1 }],
      ['PUT', `/transactions/${w.a.fee}`, { date: '2026-12-01' }],
      ['PUT', `/transactions/${w.a.fee}`, { contactId: other }],
      ['PUT', `/transactions/${w.a.service}`, { amount: 1 }],
      ['PUT', `/transactions/${w.a.charge}`, { amount: 1 }],
      ['DELETE', `/transactions/${w.a.fee}`],
      ['DELETE', `/transactions/${w.a.service}`],
      ['DELETE', `/transactions/${w.a.charge}`],
      ['POST', `/transactions/${w.a.fee}/partial-payment`, { amount: 100, paidAt: '2026-10-20' }],
      ['POST', `/transactions/${w.a.service}/partial-payment`, { amount: 100, paidAt: '2026-10-20' }],
      ['POST', `/fee-charges/${w.a.fee}/employees`, { employees: 3 }],
      // Série: a parcela 1 (fora do boleto) arrasta a 2 (no boleto).
      ['PUT', `/transactions/${i1}?scope=all`, { amount: 1 }],
      ['PUT', `/transactions/${i1}?scope=future`, { date: '2026-10-28' }],
      ['DELETE', `/transactions/${i1}?scope=all`],
      ['DELETE', `/transactions/${i1}?scope=future`],
      ['POST', `/transactions/${i1}/anticipate`, {}],
      ['PUT', `/transactions/${i2}`, { amount: 1 }],
    ];
    const passed: string[] = [];
    for (const p of probes) {
      const res = await call(w.bruno, p);
      if (res.status !== 422) passed.push(`${p[0]} ${p[1]} ${JSON.stringify(p[2] ?? '')} → ${res.status} ${JSON.stringify(res.body)}`);
    }
    expect(passed, 'caminhos que alteraram um lançamento em boleto ativo').toEqual([]);
    expect(await txPrint()).toBe(before);
  });

  it('OK: colaboradora (sem finance) cancelando a tarefa e dona excluindo a tarefa não apagam a cobrança que está no boleto (422)', async () => {
    const before = await txPrint();
    expect((await w.carla.patch(`/tasks/${w.a.task}/status`, { status: 'canceled' })).status).toBe(422);
    expect((await w.a.owner.del(`/tasks/${w.a.task}`)).status).toBe(422);
    expect(await txPrint()).toBe(before);
    const [task] = await rows(sql`select status from tasks where id = ${w.a.task}`);
    expect(task!.status).toBe('done');
  });

  it('OK: B não alcança lançamentos de A por id (404) e A não muda', async () => {
    const before = await txPrint();
    const probes: Probe[] = [
      ['GET', `/transactions/${w.a.fee}`],
      ['PUT', `/transactions/${w.a.fee}`, { description: 'x' }],
      ['PATCH', `/transactions/${w.a.fee}/paid`, { paid: true, accountId: w.b.account }],
      ['PATCH', `/transactions/${w.b.fee}/paid`, { paid: true, accountId: w.a.account }],
      ['POST', `/transactions/${w.a.service}/partial-payment`, { amount: 100, paidAt: '2026-10-20' }],
      ['POST', `/transactions/${w.b.fee}/partial-payment`, { amount: 100, paidAt: '2026-10-20', accountId: w.a.account }],
      ['POST', `/transactions/${w.a.installments[0]}/anticipate`, {}],
      ['DELETE', `/transactions/${w.a.fee}`],
      ['POST', `/fee-charges/${w.a.fee}/employees`, { employees: 2 }],
      ['PUT', `/transactions/${w.b.fee}`, { contactId: w.a.client }],
    ];
    const accepted: string[] = [];
    for (const p of probes) {
      const res = await call(w.b.owner, p);
      if (res.status < 400 || res.status >= 500) accepted.push(`${p[0]} ${p[1]} → ${res.status}`);
    }
    expect(accepted).toEqual([]);
    expect(await txPrint()).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------
// 4. /office (Instagram e logo, impressos no boleto).
// ---------------------------------------------------------------------------------------------------

describe('/office', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('OK: só a dona lê o cadastro completo e grava dados, Instagram e logo; os demais: 403 (branding liberado)', async () => {
    const before = await moneyPrint(w.a.ws);
    const probes: Probe[] = [
      ['GET', '/office'],
      ['PUT', '/office', { document: cnpj(88_000_013), legalName: 'Golpe Ltda', instagram: 'golpista', phone: '(11) 90000-0000' }],
      ['PUT', '/office/logo', { logo: PNG }],
      ['DELETE', '/office/logo'],
      ['GET', '/office/contract-template'],
      ['POST', '/office/contract-template/reset'],
    ];
    for (const [who, c] of [['sócio', w.pedro], ['editor (office ajustado)', w.bruno], ['colab+finance', w.fabio], ['colaboradora', w.carla]] as const) {
      for (const p of probes) expect((await call(c, p)).status, `${who} ${p[0]} ${p[1]}`).toBe(403);
      const branding = must(await c.get('/office/branding'), 200, `${who} branding`);
      expect(Object.keys(branding).sort()).toEqual(['legalName', 'logo', 'name', 'registered']);
    }
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: PUT /office com campos extras (workspaceId, logo, updatedBy, contrato) e Instagram malicioso', async () => {
    const bBefore = await moneyPrint(w.b.ws);
    const body = {
      document: cnpj(89_000_013), legalName: `Escritório A ${MARK} Ltda`, instagram: 'https://www.instagram.com/escritorio.alfa/?hl=pt',
      workspaceId: w.b.ws, logo: PNG, logoType: 'image/png', updatedBy: w.b.owner.userId, contractBlocks: [], id: randomUUID(),
    };
    const res = must(await w.a.owner.put('/office', body), 200, 'office');
    expect(res.instagram).toBe('escritorio.alfa');
    expect(res.logo).toBeNull();
    expect(res.updatedBy.id).toBe(w.a.owner.userId);
    expect(await moneyPrint(w.b.ws)).toBe(bBefore);
    for (const instagram of ['a b', '<script>', 'x'.repeat(31), 'a\u0000b']) {
      expect((await w.a.owner.put('/office', { ...body, instagram })).status, instagram).toBe(400);
    }
    // Restaura o telefone e o e-mail do cenário (o PUT substitui o cadastro).
    must(await w.a.owner.put('/office', { document: cnpj(89_000_013), legalName: `Escritório A ${MARK} Ltda`, phone: '(19) 99111-2222', instagram: 'escritorio.alfa' }), 200, 'restaura');
  });
});

// ---------------------------------------------------------------------------------------------------
// 5. Contas, grupos de empresas, convites (reenviar), Drive, honorários.
// ---------------------------------------------------------------------------------------------------

describe('rotas recentes', () => {
  it('OK: contas — B não lê/edita/arquiva/exclui a conta de recebimento de A nem a marca como padrão; colaboradora 403', async () => {
    const before = await moneyPrint(w.a.ws);
    const acct = { name: 'Invadida', type: 'checking', initialBalance: 0, isDefault: true, archived: true };
    for (const p of [['GET', `/accounts/${w.a.account}`], ['PUT', `/accounts/${w.a.account}`, acct], ['DELETE', `/accounts/${w.a.account}`]] as Probe[]) {
      expect((await call(w.b.owner, p)).status, `${p[0]} ${p[1]}`).toBe(404);
      expect((await call(w.carla, p)).status, `colaboradora ${p[0]} ${p[1]}`).toBe(403);
    }
    expect((await w.carla.get('/accounts')).status).toBe(403);
    expect((await w.carla.post('/accounts', { name: 'x', type: 'checking' })).status).toBe(403);
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });

  it('OK: grupos de empresas — B não lê/edita/exclui o grupo de A nem põe clientes de A no seu; colaboradora sem registry: 403', async () => {
    const group = must(await w.a.owner.post('/client-groups', { name: `Grupo ${MARK}`, clientIds: [w.a.client] }), 201, 'grupo').id;
    const listB = must(await w.b.owner.get('/client-groups'), 200, 'lista B');
    expect(JSON.stringify(listB)).not.toContain(group);
    expect((await w.b.owner.put(`/client-groups/${group}`, { name: 'Invadido', clientIds: [] })).status).toBe(404);
    expect((await w.b.owner.del(`/client-groups/${group}`)).status).toBe(404);
    expect((await w.b.owner.post('/client-groups', { name: 'Com cliente de A', clientIds: [w.a.client] })).status).toBe(404);
    expect((await w.b.owner.post('/client-groups', { name: 'Mistura', clientIds: [w.b.client, w.a.client] })).status).toBe(404);
    expect((await w.carla.post('/client-groups', { name: 'Colab', clientIds: [] })).status).toBe(403);
    expect((await w.carla.put(`/client-groups/${group}`, { name: 'Colab', clientIds: [] })).status).toBe(403);
    expect((await w.carla.del(`/client-groups/${group}`)).status).toBe(403);
    const [g] = await rows(sql`select name from client_groups where id = ${group}`);
    expect(g!.name).toBe(`Grupo ${MARK}`);
    const members = await rows(sql`select client_id from client_group_members where group_id = ${group}`);
    expect(members.map((m) => m.client_id)).toEqual([w.a.client]);
  });

  it('OK: reenviar convite — B (id de A) 404; sócio/editor/colaboradora de A 403; o token de A não muda', async () => {
    const [before] = await rows(sql`select token_hash, expires_at::text from workspace_invites where id = ${w.inviteA}`);
    expect((await w.b.owner.post(`/workspaces/current/invites/${w.inviteA}/resend`)).status).toBe(404);
    for (const c of [w.pedro, w.bruno, w.carla, w.fabio]) expect((await c.post(`/workspaces/current/invites/${w.inviteA}/resend`)).status).toBe(403);
    const [after] = await rows(sql`select token_hash, expires_at::text from workspace_invites where id = ${w.inviteA}`);
    expect(after).toEqual(before);
  });

  it('OK: Drive — só a dona (members); sócio, editor e colaboradores 403 em todas as rotas', async () => {
    for (const c of [w.pedro, w.bruno, w.carla, w.fabio]) {
      for (const p of [['GET', '/drive'], ['POST', '/google/connect'.replace(/^/, '/drive')], ['DELETE', '/drive'], ['POST', '/drive/sync']] as Probe[]) {
        expect((await call(c, p)).status, `${p[0]} ${p[1]}`).toBe(403);
      }
    }
  });

  it('OK: honorários em lote — colaboradora 403; B gerando não cria nada em A', async () => {
    const before = await moneyPrint(w.a.ws);
    expect((await w.carla.post('/fee-charges/generate', { competence: '2026-11' })).status).toBe(403);
    expect((await w.b.owner.post('/fee-charges/generate', { competence: '2026-11', clientIds: [w.a.client], workspaceId: w.a.ws })).status).toBeLessThan(500);
    expect(await moneyPrint(w.a.ws)).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------
// 6. Recusa da remessa inteira: quem tem `finance` destrava os lançamentos sem confirmação do banco, e o
//    pagamento que o banco depois informa para esse boleto some como "desconhecido".
// ---------------------------------------------------------------------------------------------------

describe('POST /boletos/files/:id/reject', () => {
  it('CORRIGIDO (AUTHZ-1512-01): colaborador com finance não recusa a remessa (403); recusada pela dona, o pagamento do boleto recusado aparece como divergente', async () => {
    const boleto2 = w.a.boletos[1]!; // parcela de 25/11, ainda `sent` (o boleto 1 já foi confirmado pelo banco)
    const [i2] = w.a.installments.slice(1);
    // 1) Um colaborador (papel viewer, só com `finance` ajustado) não recusa a remessa: só a dona (`office`).
    expect((await w.fabio.post(`/boletos/files/${w.a.remessa}/reject`)).status).toBe(403);
    const rejected = must(await w.a.owner.post(`/boletos/files/${w.a.remessa}/reject`), 200, 'recusa');
    expect(rejected).toEqual({ rejected: 1 });
    // 2) A trava cai: o valor do lançamento que o banco pode ter registrado muda.
    expect((await w.fabio.put(`/transactions/${i2}`, { amount: 1 })).status).toBe(200);
    must(await w.fabio.put(`/transactions/${i2}`, { amount: 30000 }), 200, 'volta o valor');
    // 3) O mesmo recebível sai de novo em outra remessa, com outro nosso número (duas cobranças no banco).
    const prev = must(await w.fabio.get('/boletos/preview?from=2026-11-01&to=2026-11-30'), 200, 'prévia');
    const again = must(await w.fabio.post('/boletos/remessa', { from: '2026-11-01', to: '2026-11-30', keys: prev.items.map((i: any) => i.key) }), 201, 'reemissão');
    expect(again.boletos).toBe(1);
    const [reissued] = await rows(sql`select b.nosso_numero::text as n from boleto_items i join boletos b on b.id = i.boleto_id where i.transaction_id = ${i2} and i.active`);
    expect(reissued!.n).toBe('3');
    // 4) O banco tinha registrado o boleto 2 e o cliente pagou: o retorno chega com a liquidação (06) do nosso número 2.
    const res = must(await w.a.owner.post('/boletos/retorno', { name: `PAGO2${MARK}.RET`, content: retorno([{ nosso: boleto2.nosso, occ: '06', amount: 30000, paid: 30000 }]) }), 200, 'retorno');
    const [after] = await rows(sql`select status, paid_amount::text as paid from boletos where id = ${boleto2.id}`);
    // O dinheiro que entrou aparece (divergente, para conferir), nunca como "desconhecido".
    expect({ divergent: res.divergent, unknown: res.unknown, status: after!.status }).toEqual({ divergent: 1, unknown: 0, status: 'paid_divergent' });
  });
});
