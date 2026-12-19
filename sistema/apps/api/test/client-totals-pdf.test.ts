// Conferência em PDF (dono, 19/12/2026): "ter a opção de gerar um relatório em PDF" com exatamente o que está na
// tela — mesmos filtros (vencimento, Todos/Em aberto/Recebidos, período) e mesma ordem das setas.
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';
import { createClient, member } from './task-helpers';

let app: App;
let c: Client;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  c = await registerUser(app, 'Ana Dona');
});

/**
 * The drawn text of a pdf-lib PDF without external tools (CI has no pdftotext): every Flate content stream
 * inflated and its `<hex> Tj` strings decoded (WinAnsi, read as Latin-1), one line per string.
 */
function pdfText(buf: Buffer): string {
  const raw = buf.toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    let content: string;
    try {
      content = inflateSync(buf.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
    } catch {
      continue; // fonts and images
    }
    for (const t of content.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) out.push(Buffer.from(t[1]!, 'hex').toString('latin1'));
  }
  return out.join('\n');
}

const PERIOD = 'from=2025-11-01&to=2025-11-30';

async function pdf(client: Client, query: string) {
  const res = await client.get(`/reports/client-totals/pdf?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.raw.headers['content-type']).toBe('application/pdf');
  const buf = res.raw.rawPayload;
  expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
  return { buf, text: pdfText(buf), name: String(res.raw.headers['content-disposition']) };
}

/** Position of each name in the text (fails when one is missing). */
function order(text: string, names: string[]): string[] {
  for (const n of names) expect(text, n).toContain(n);
  return [...names].sort((a, b) => text.indexOf(a) - text.indexOf(b));
}

async function seed() {
  const padaria = await createClient(c, { name: 'Padaria Pão Dourado Ltda', contractStartDate: '2025-01-10' });
  const tecnova = await createClient(c, { name: 'Tecnova Sistemas Ltda', contractStartDate: '2025-01-10' });
  const agua = await createClient(c, { name: 'Água Clara Serviços Ltda', contractStartDate: '2025-01-10' });
  await c.post(`/clients/${padaria}/fees`, { amount: 80_000, employeeFee: 3_000, dueDay: 15 });
  await c.post(`/clients/${tecnova}/fees`, { amount: 120_000, dueDay: 15 });
  await c.post('/fee-charges/generate', { competence: '2025-10' });
  const fee = ((await c.get('/transactions?type=income&pageSize=50')).body.items as any[]).find((t) => t.contactId === padaria && t.feeKind === 'fee');
  expect((await c.post(`/fee-charges/${fee.id}/employees`, { employees: 5 })).status).toBeLessThan(300);
  await c.post('/transactions', { type: 'income', description: 'Certificado digital', amount: 25_000, date: '2025-11-15', contactId: tecnova });
  await c.post('/transactions', { type: 'income', description: 'Alteração contratual', amount: 30_000, date: '2025-11-25', contactId: agua });
  return { padaria, tecnova, agua, fee: fee.id as string };
}

const NAMES = ['Padaria Pão Dourado Ltda', 'Tecnova Sistemas Ltda', 'Água Clara Serviços Ltda'];

describe('conferência em PDF', () => {
  it('200 application/pdf com cabeçalho, filtros, os 4 números, a tabela e o total', async () => {
    await seed();
    const { buf, text, name } = await pdf(c, PERIOD);
    expect(name).toContain('Conferencia-2025-11.pdf');
    expect((await PDFDocument.load(buf)).getPage(0).getSize().width).toBeGreaterThan((await PDFDocument.load(buf)).getPage(0).getSize().height);
    for (const part of [
      'Conferência',
      'Novembro de 2025',
      'Todos os vencimentos',
      'Vencimento, crescente',
      'Emitido em',
      'A receber no mês',
      'Recebido',
      'Em aberto',
      'Vencido',
      'R$ 2.700,00', // total: 950 + 1.450 + 300
      'Honorários',
      'Empregados',
      '5 empregados',
      'R$ 950,00',
      '17/11/2025',
      '15 e 17/11/2025',
      'Total',
      'Página 1 de 1',
    ]) expect(text, part).toContain(part);
    // CNPJ formatado sob o nome; "—" (WinAnsi 0x97) para zero; situação em texto (hoje fixado em 20/10/2026).
    expect(text).toMatch(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/);
    expect(text).toContain('\x97');
    expect(text).toMatch(/Vencido há \d+ dias/);
  });

  it('mesma ordem da tela: vencimento (padrão), cliente sem acento e valores nos dois sentidos', async () => {
    await seed();
    // Vencimento: Tecnova 15/11, Padaria 17/11, Água 25/11.
    expect(order((await pdf(c, PERIOD)).text, NAMES)).toEqual(['Tecnova Sistemas Ltda', 'Padaria Pão Dourado Ltda', 'Água Clara Serviços Ltda']);
    expect(order((await pdf(c, `${PERIOD}&sort=due&dir=desc`)).text, NAMES)).toEqual(['Água Clara Serviços Ltda', 'Padaria Pão Dourado Ltda', 'Tecnova Sistemas Ltda']);
    // "Água" entra no A, não depois do Z.
    const byName = await pdf(c, `${PERIOD}&sort=name&dir=asc`);
    expect(order(byName.text, NAMES)).toEqual(['Água Clara Serviços Ltda', 'Padaria Pão Dourado Ltda', 'Tecnova Sistemas Ltda']);
    expect(byName.text).toContain('Cliente, crescente');
    expect(order((await pdf(c, `${PERIOD}&sort=total&dir=desc`)).text, NAMES)).toEqual(['Tecnova Sistemas Ltda', 'Padaria Pão Dourado Ltda', 'Água Clara Serviços Ltda']);
    // Empregados: zero ("—") primeiro na crescente.
    const emp = order((await pdf(c, `${PERIOD}&sort=employees&dir=asc`)).text, NAMES);
    expect(emp[2]).toBe('Padaria Pão Dourado Ltda');
    expect((await c.get(`/reports/client-totals/pdf?${PERIOD}&sort=valor`)).status).toBe(400);
  });

  it('respeita os filtros: Recebidos, Em aberto e um dia de vencimento', async () => {
    const s = await seed();
    expect((await c.patch(`/transactions/${s.fee}/paid`, { paid: true, paidAt: '2025-11-14' })).status).toBe(200);
    const received = (await pdf(c, `${PERIOD}&filter=received`)).text;
    expect(received).toContain('Padaria Pão Dourado Ltda');
    expect(received).not.toContain('Tecnova Sistemas Ltda');
    expect(received).toContain('Recebidos');
    const open = (await pdf(c, `${PERIOD}&filter=open`)).text;
    expect(open).not.toContain('Padaria Pão Dourado Ltda');
    expect(open).toContain('Tecnova Sistemas Ltda');
    const day = await pdf(c, `${PERIOD}&dueDate=2025-11-25`);
    expect(day.name).toContain('Conferencia-2025-11-25.pdf');
    expect(day.text).toContain('Água Clara Serviços Ltda');
    expect(day.text).not.toContain('Tecnova Sistemas Ltda');
    expect(day.text).toContain('A receber em 25/11/2025');
    expect((await c.get(`/reports/client-totals/pdf?${PERIOD}&dueDate=2025-12-05`)).status).toBe(400);
  });

  it('outro escritório não vê os dados; quem não tem o financeiro recebe 403', async () => {
    await seed();
    const other = await registerUser(app, 'Bia Outra');
    await createClient(other, { name: 'Mercado Bom Preço Ltda' }).then((id) =>
      other.post('/transactions', { type: 'income', description: 'Honorário', amount: 10_000, date: '2025-11-10', contactId: id }),
    );
    const text = (await pdf(other, PERIOD)).text;
    expect(text).toContain('Mercado Bom Preço Ltda');
    for (const n of NAMES) expect(text).not.toContain(n);
    const viewer = await member(app, c, 'viewer', 'Carla');
    expect((await viewer.get(`/reports/client-totals/pdf?${PERIOD}`)).status).toBe(403);
  });

  it('muitos clientes: quebra de página, cabeçalho da tabela em cada página e "Página X de Y"', async () => {
    for (let n = 1; n <= 40; n++) {
      const id = await createClient(c, { name: `Cliente Quebra ${String(n).padStart(2, '0')} Ltda` });
      await c.post('/transactions', { type: 'income', description: 'Serviço', amount: 10_000 + n, date: '2025-11-10', contactId: id });
    }
    const { buf, text } = await pdf(c, `${PERIOD}&sort=name&dir=asc`);
    const pages = (await PDFDocument.load(buf)).getPageCount();
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(text).toContain(`Página ${pages} de ${pages}`);
    expect(text.split('\n').filter((l) => l === 'Honorários').length).toBe(pages);
    const names = Array.from({ length: 40 }, (_, i) => `Cliente Quebra ${String(i + 1).padStart(2, '0')} Ltda`);
    expect(order(text, names)).toEqual(names);
    expect(text).toContain('R$ 4.008,20'); // total: 40 × 100,00 + (1 + … + 40) centavos
  });
});
