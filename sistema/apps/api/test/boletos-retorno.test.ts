// Boletos Bradesco em lote: importar o retorno e dar baixa (hoje fixo: 2026-10-20; honorário de 10/2026 vence em 10/11).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { executeRows } from '../src/lib/sql';
import { cnpj } from './task-helpers';
import { admin, createAccount, createTestApp, registerUser, resetDb, type Client } from './helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await resetDb(app);
  await app.close();
});

const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
let docSeed = 41_000_000;

async function issue(name: string, clients = 1, withEmployees = true) {
  const c = await registerUser(app, name);
  const accountId = await createAccount(c);
  const settings = {
    agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620',
    issuer: 'company', accountId, nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100,
  };
  expect((await c.put('/boletos/settings', settings)).status).toBe(200);
  const ws = (await c.get('/auth/me')).body.workspace.id as string;
  const made: { clientId: string; feeId: string; dueDate: string }[] = [];
  for (let n = 0; n < clients; n++) {
    docSeed += 7;
    const cl = await c.post('/clients', {
      name: `Empresa ${docSeed} Ltda`, tradeName: `Empresa ${docSeed}`, document: cnpj(docSeed), taxRegime: 'simples_nacional',
      simplesAnnex: 'III', contractStartDate: '2026-03-01', zipCode: '01311902', street: 'Avenida Paulista', number: '1000',
      complement: 'Sala 4', district: 'Bela Vista',
    });
    expect(cl.status, JSON.stringify(cl.body)).toBe(201);
    expect((await c.post(`/clients/${cl.body.id}/fees`, { amount: 100000, employeeFee: 5000, discountBps: 500 })).status).toBe(201);
    made.push({ clientId: cl.body.id, feeId: '', dueDate: '' });
  }
  expect((await c.post('/fee-charges/generate', { competence: '2026-10' })).status).toBeLessThan(300);
  const list = (await c.get('/transactions?type=income&pageSize=200')).body.items as any[];
  for (const m of made) {
    const fee = list.find((t) => t.contactId === m.clientId && t.feeKind === 'fee');
    m.feeId = fee.id;
    m.dueDate = fee.date;
    if (withEmployees) expect((await c.post(`/fee-charges/${fee.id}/employees`, { employees: 3 })).status).toBe(200);
    const svc = await c.post('/transactions', { type: 'income', description: 'Certificado digital', amount: 20000, date: fee.date, accountId, contactId: m.clientId });
    expect(svc.status, JSON.stringify(svc.body)).toBe(201);
  }
  const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
  const gen = await c.post('/boletos/remessa', { ...PERIOD, keys: prev.body.items.map((i: any) => i.key) });
  expect(gen.status, JSON.stringify(gen.body)).toBe(201);
  const rows = await executeRows<{ id: string; nosso_numero: string; client_id: string }>(
    admin(), sql`select id, nosso_numero, client_id from boletos where workspace_id = ${ws} order by nosso_numero`);
  return { c, accountId, ws, accountSettings: settings, boletos: rows.map((r) => ({ id: r.id, nosso: Number(r.nosso_numero), clientId: r.client_id })), made };
}

type Det = { nosso: number; occ: string; date?: string; amount?: number; discount?: number; paid?: number; interest?: number; credit?: string; reasons?: string };
function retorno(det: Det[], companyCode = '6112620') {
  const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
  const lines = det.map((d) => {
    const a = Array.from({ length: 400 }, () => ' ');
    const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
    const n13 = (v: number) => String(v).padStart(13, '0');
    put(1, '1');
    put(71, String(d.nosso).padStart(11, '0'));
    put(109, d.occ);
    put(111, d.date ?? '101126');
    put(153, n13(d.amount ?? 135000));
    if (d.discount !== undefined) put(241, n13(d.discount));
    if (d.paid !== undefined) put(254, n13(d.paid));
    if (d.interest !== undefined) put(267, n13(d.interest));
    if (d.credit) put(296, d.credit);
    if (d.reasons) put(319, d.reasons.padEnd(10));
    return a.join('');
  });
  return [header, ...lines, '9'.padEnd(400), '\x1A'].join('\r\n');
}
const send = (c: Client, text: string, name = 'CB131226.RET') => c.post('/boletos/retorno', { name, content: text });
const txs = (ws: string) =>
  executeRows<any>(admin(), sql`select id, description, amount, paid, paid_at::text as paid_at, account_id, payment_method, late_fee_of, late_fee_kind, discount_of, fee_kind from transactions where workspace_id = ${ws} order by created_at`);

describe('importar retorno', () => {
  it('confirmação 02 registra; mesmo arquivo de novo dá 409', async () => {
    const { c, boletos } = await issue('Dona Retorno 1', 2);
    const text = retorno(boletos.map((b) => ({ nosso: b.nosso, occ: '02' })));
    const res = await send(c, text);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ registered: 2, paid: 0, divergent: 0, canceled: 0, cancelRejected: 0, unknown: 0, rejected: [] });
    expect((await c.get('/boletos')).body.items.map((i: any) => i.status)).toEqual(['registered', 'registered']);
    expect((await send(c, text)).status).toBe(409);
    expect((await c.get('/boletos')).body.items.every((i: any) => i.status === 'registered')).toBe(true);
  });

  it('liquidação com atraso: 3 lançamentos pagos na data do crédito e conta configurada; juros e multa no maior', async () => {
    const { c, ws, accountId, boletos, made } = await issue('Dona Retorno 2');
    const b = boletos[0]!;
    const res = await send(c, retorno([{ nosso: b.nosso, occ: '06', date: '131126', paid: 138000, interest: 300, discount: 0, credit: '161126' }]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ paid: 1, divergent: 0 });
    const rows = await txs(ws);
    const own = rows.filter((r) => !r.late_fee_of && !r.discount_of);
    expect(own).toHaveLength(3);
    for (const r of own) {
      expect(r).toMatchObject({ paid: true, paid_at: '2026-11-13', account_id: accountId, payment_method: 'bank_slip' });
    }
    const fees = rows.filter((r) => r.late_fee_of);
    expect(fees.map((f) => [f.late_fee_kind, Number(f.amount), f.late_fee_of]).sort()).toEqual(
      [['fine', 2700, made[0]!.feeId], ['interest', 300, made[0]!.feeId]].sort(),
    );
    const listed = (await c.get('/boletos')).body.items[0];
    expect(listed).toMatchObject({ status: 'paid', paidAt: '2026-11-13', paidAmount: 138000 });
  });

  it('liquidação no prazo com desconto: o desconto vai no honorário', async () => {
    const { c, ws, boletos, made } = await issue('Dona Retorno 3');
    // The bank's discount is bounded by the registered one (5% of the fee = R$ 50,00; audit 15/12/2026, M2).
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '06', paid: 130000, discount: 5000, credit: '101126' }]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.paid).toBe(1);
    const rows = await txs(ws);
    expect(rows.filter((r) => !r.discount_of && !r.late_fee_of).every((r) => r.paid)).toBe(true);
    const disc = rows.filter((r) => r.discount_of);
    expect(disc).toHaveLength(1);
    expect(Number(disc[0].amount)).toBe(5000);
    expect(disc[0]).toMatchObject({ discount_of: made[0]!.feeId });
    expect(rows.filter((r) => r.late_fee_of)).toHaveLength(0);
  });

  it('pago no prazo e creditado depois do vencimento: mantém o desconto e baixa na data do pagamento', async () => {
    const { c, ws, boletos, made } = await issue('Dona Retorno 3b');
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '06', date: '101126', paid: 130000, discount: 5000, credit: '111126' }]));
    expect(res.body).toMatchObject({ paid: 1, divergent: 0 });
    const rows = await txs(ws);
    const own = rows.filter((r) => !r.discount_of && !r.late_fee_of);
    expect(own.every((r) => r.paid && r.paid_at === '2026-11-10')).toBe(true);
    expect(own.filter((r) => r.fee_kind === 'employees')).toHaveLength(1);
    const disc = rows.filter((r) => r.discount_of);
    expect(disc).toHaveLength(1);
    expect([Number(disc[0].amount), disc[0].discount_of]).toEqual([5000, made[0]!.feeId]);
  });

  it('excesso: atrasado vira multa no maior item; no prazo (ou com desconto) vira paid_divergent sem baixar nada', async () => {
    const late = await issue('Dona Retorno 3c');
    const res = await send(late.c, retorno([{ nosso: late.boletos[0]!.nosso, occ: '06', date: '131126', paid: 135050, interest: 0, discount: 0 }]));
    expect(res.body).toMatchObject({ paid: 1 });
    const fees = (await txs(late.ws)).filter((r) => r.late_fee_of);
    expect(fees.map((f) => [f.late_fee_kind, Number(f.amount)])).toEqual([['fine', 50]]);

    const on = await issue('Dona Retorno 3d');
    const r2 = await send(on.c, retorno([{ nosso: on.boletos[0]!.nosso, occ: '06', date: '101126', paid: 135050, discount: 0 }]));
    expect(r2.body).toMatchObject({ paid: 0, divergent: 1 });
    expect((await txs(on.ws)).every((r) => !r.paid)).toBe(true);
    expect((await on.c.get('/boletos')).body.items[0]).toMatchObject({ status: 'paid_divergent', paidAt: '2026-11-10', paidAmount: 135050 });
  });

  it('17 em boleto cancelado: paid_divergent, nada baixado, conta em divergent', async () => {
    const { c, ws, boletos } = await issue('Dona Retorno 3e');
    await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '09' }]), 'A.RET');
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '17', paid: 135000, discount: 0 }]), 'B.RET');
    expect(res.body).toMatchObject({ divergent: 1, paid: 0, unknown: 0 });
    expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'paid_divergent', paidAmount: 135000 });
    expect((await txs(ws)).every((r) => !r.paid)).toBe(true);
  });

  it('pago por Pix e marcado recebido, depois o boleto também é pago: paid_divergent, nada liquidado, conta em divergent', async () => {
    const { c, ws, boletos, made } = await issue('Dona Retorno 3e2');
    expect((await c.patch(`/transactions/${made[0]!.feeId}/paid`, { paid: true, paidAt: '2026-11-05' })).status).toBe(200);
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '06', paid: 135000, discount: 0 }]));
    expect(res.body).toMatchObject({ divergent: 1, paid: 0 });
    expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'paid_divergent', paidAmount: 135000, paidAt: '2026-11-10' });
    const own = (await txs(ws)).filter((r) => !r.late_fee_of && !r.discount_of);
    // The manual baixa of the fee also paid its employees charge; the boleto's payment touched nothing else.
    expect(own.filter((r) => !r.paid).map((r) => r.description)).toEqual(['Certificado digital']);
    expect(own.every((r) => !r.paid || r.paid_at === '2026-11-05')).toBe(true);
  });

  it('rejeição 03/24 também vale para baixa pedida (cancel_requested): rejeita e libera os lançamentos', async () => {
    const { c, boletos, made } = await issue('Dona Retorno 5b');
    await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '02' }]), 'A.RET');
    expect((await c.post(`/boletos/${boletos[0]!.id}/cancel`)).status).toBe(200);
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '24', reasons: '0100' }]), 'B.RET');
    expect(res.body.rejected).toHaveLength(1);
    expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'rejected' });
    expect((await c.put(`/transactions/${made[0]!.feeId}`, { amount: 90000 })).status).toBe(200);
  });

  it('qualquer ocorrência de pagamento (06, 15, 66) em boleto cancelado vira paid_divergent', async () => {
    for (const occ of ['06', '15', '66']) {
      const { c, ws, boletos } = await issue(`Dona Retorno 3e-${occ}`);
      await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '09' }]), 'A.RET');
      const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ, paid: 135000, discount: 0 }]), 'B.RET');
      expect(res.body, occ).toMatchObject({ divergent: 1, paid: 0, unknown: 0 });
      expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'paid_divergent', paidAmount: 135000 });
      expect((await txs(ws)).every((r) => !r.paid)).toBe(true);
    }
  });

  it('linhas seguintes no mesmo arquivo veem o status novo: 06+06, 06+02, 06+09', async () => {
    const { c, boletos } = await issue('Dona Retorno 3f', 3);
    const pay = (n: number) => ({ nosso: n, occ: '06', paid: 135000, discount: 0 });
    const res = await send(
      c,
      retorno([
        pay(boletos[0]!.nosso), pay(boletos[0]!.nosso),
        pay(boletos[1]!.nosso), { nosso: boletos[1]!.nosso, occ: '02' },
        pay(boletos[2]!.nosso), { nosso: boletos[2]!.nosso, occ: '09' },
      ]),
    );
    expect(res.body).toMatchObject({ paid: 3, registered: 0, canceled: 0, unknown: 3 });
    expect((await c.get('/boletos')).body.items.map((i: any) => i.status)).toEqual(['paid', 'paid', 'paid']);
  });

  it('ocorrências 10, 15, 24 e 66; 02 repetido é ignorado; 27 conta em cancelRejected', async () => {
    const { c, boletos } = await issue('Dona Retorno 3g', 5);
    const n = boletos.map((b) => b.nosso);
    const res = await send(
      c,
      retorno([
        { nosso: n[0]!, occ: '10' },
        { nosso: n[1]!, occ: '15', date: '111126', paid: 135000, discount: 0 },
        { nosso: n[2]!, occ: '24', reasons: '0100' },
        { nosso: n[3]!, occ: '66', date: '111126', paid: 135000, discount: 0 },
        { nosso: n[4]!, occ: '02' }, { nosso: n[4]!, occ: '02' },
      ]),
    );
    expect(res.body).toMatchObject({ canceled: 1, paid: 2, registered: 1, unknown: 0, cancelRejected: 0 });
    expect(res.body.rejected).toHaveLength(1);
    const st = (await c.get('/boletos')).body.items.map((i: any) => i.status).reverse();
    expect(st).toEqual(['canceled', 'paid', 'rejected', 'paid', 'registered']);

    const y = await issue('Dona Retorno 3h');
    await send(y.c, retorno([{ nosso: y.boletos[0]!.nosso, occ: '02' }]), 'A.RET');
    await y.c.post(`/boletos/${y.boletos[0]!.id}/cancel`);
    const r27 = await send(y.c, retorno([{ nosso: y.boletos[0]!.nosso, occ: '27', reasons: '1500' }]), 'B.RET');
    expect(r27.body).toMatchObject({ cancelRejected: 1, canceled: 0, unknown: 0 });
  });

  it('extensão: só .ret/.RET; ".Ret" dá 400 com uma única mensagem', async () => {
    const { c } = await issue('Dona Retorno 3i2');
    const res = await send(c, 'x', 'CB131226.Ret');
    expect(res.status).toBe(400);
    expect(res.body.details).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toContain('termina em');
  });

  it('retorno importado: auditoria com o id e o nome do arquivo', async () => {
    const { c, boletos } = await issue('Dona Retorno 3i3');
    expect((await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '02' }]), 'AUD.RET')).status).toBe(200);
    const [row] = await executeRows<{ entity_id: string; name: string; id: string }>(
      admin(),
      sql`select a.entity_id, a.metadata->>'name' as name, f.id from audit_logs a join boleto_files f on f.id::text = a.entity_id::text
          where a.action = 'boletos.retorno_imported' and a.user_id = ${c.userId}`,
    );
    expect(row).toMatchObject({ name: 'AUD.RET' });
    expect(row!.entity_id).toBe(row!.id);
  });

  it('nome do arquivo com aspas dá 400', async () => {
    const { c } = await issue('Dona Retorno 3i');
    expect((await send(c, 'x', 'a"b.RET')).status).toBe(400);
    expect((await send(c, 'x', 'a\\b.RET')).status).toBe(400);
  });

  it('novo "+ Empregados" num honorário que está em boleto ativo dá 422 com o número', async () => {
    const { c, made } = await issue('Dona Retorno 3j', 1, false);
    const res = await c.post(`/fee-charges/${made[0]!.feeId}/employees`, { employees: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('00000000001');
  });

  it('pagamento a menor: paid_divergent e nada baixado', async () => {
    const { c, ws, boletos } = await issue('Dona Retorno 4');
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '06', paid: 100000, discount: 0, credit: '101126' }]));
    expect(res.body).toMatchObject({ paid: 0, divergent: 1 });
    expect((await txs(ws)).every((r) => !r.paid)).toBe(true);
    expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'paid_divergent', paidAmount: 100000 });
  });

  it('rejeição: motivos, itens inativos e lançamentos editáveis de novo', async () => {
    const { c, boletos, made } = await issue('Dona Retorno 5');
    const edit = () => c.put(`/transactions/${made[0]!.feeId}`, { amount: 90000 });
    expect((await edit()).status).toBe(422);
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '03', reasons: '0204' }]));
    expect(res.status).toBe(200);
    expect(res.body.rejected).toEqual([{ nossoNumero: '00000000001-1', client: expect.any(String), reasons: ['02', '04'] }]);
    expect((await c.get('/boletos')).body.items[0]).toMatchObject({ status: 'rejected', reasons: ['02', '04'] });
    expect((await edit()).status).toBe(200);
  });

  it('baixa 09 cancela e libera; 27 volta a registrado com motivos', async () => {
    const { c, boletos } = await issue('Dona Retorno 6', 2);
    expect((await send(c, retorno(boletos.map((b) => ({ nosso: b.nosso, occ: '02' })), '6112620'), 'A.RET')).status).toBe(200);
    for (const b of boletos) expect((await c.post(`/boletos/${b.id}/cancel`)).status).toBe(200);
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '09' }, { nosso: boletos[1]!.nosso, occ: '27', reasons: '1500' }]), 'B.RET');
    expect(res.body).toMatchObject({ canceled: 1, unknown: 0 });
    const byNosso = (await c.get('/boletos')).body.items;
    expect(byNosso.find((i: any) => i.nossoNumero.startsWith('00000000001'))).toMatchObject({ status: 'canceled' });
    expect(byNosso.find((i: any) => i.nossoNumero.startsWith('00000000002'))).toMatchObject({ status: 'registered', reasons: ['15'] });
  });

  it('company_code diferente dá 422 e nada muda; arquivo que não é retorno também', async () => {
    const { c, boletos } = await issue('Dona Retorno 7');
    const res = await send(c, retorno([{ nosso: boletos[0]!.nosso, occ: '02' }], '999'));
    expect(res.status).toBe(422);
    expect((await send(c, 'lixo')).status).toBe(422);
    expect((await c.post('/boletos/retorno', { name: 'x.txt', content: 'a' })).status).toBe(400);
    expect((await c.get('/boletos')).body.items[0].status).toBe('sent');
  });

  it('nosso número de outro escritório: unknown e nada muda; ocorrência desconhecida também', async () => {
    const a = await issue('Dona Retorno 8');
    const b = await issue('Dona Retorno 9');
    const res = await send(b.c, retorno([{ nosso: 77, occ: '02' }, { nosso: b.boletos[0]!.nosso, occ: '99' }]));
    expect(res.body).toMatchObject({ registered: 0, unknown: 2 });
    // Same nosso número in the other office (both start at 1): only that office's boleto is touched.
    const res2 = await send(a.c, retorno([{ nosso: a.boletos[0]!.nosso, occ: '02' }], '6112620').replace('131226', '141226'), 'C.RET');
    expect(res2.body.registered).toBe(1);
    expect((await b.c.get('/boletos')).body.items[0].status).toBe('sent');
  });
});
