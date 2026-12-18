// Auditoria de segurança 15/12/2026 — API e caminhos bancários (agente security-node-api).
// Domínio: boletos Bradesco (CNAB 400 remessa/retorno, baixa automática, PDF/código de barras, arquivo .TST),
// logo/Instagram do escritório. Convenção: `FALHA:` = prova de uma falha (fica falhando até a correção);
// `OK:` = prova de uma defesa (passa). Hoje fixo: 2026-10-20 (vitest.config.ts).
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec1512_api \
//     npx vitest run test/security-audit-2026-12-15-api.test.ts

import zlib from 'node:zlib';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { executeRows } from '../src/lib/sql';
import { barcodeDigits, barcodeDv, digitableLine, mod10 } from '../src/modules/boletos/boleto-barcode';
import { buildBoletosPdf, type BoletoPdfData } from '../src/modules/boletos/boleto-pdf';
import { boletoMessages, buildRemessa, cnabText, type RemessaInput } from '../src/modules/boletos/cnab400-bradesco';
import { parseRetornoStrict } from '../src/modules/boletos/retorno-bradesco';
import { boletoPdfFileName, MAX_BOLETOS_PER_PDF } from '@effinance/shared';
import { MemoryMailer } from '../src/lib/mailer';
import { outboxOf } from '../src/lib/mail-outbox';
import { admin, createAccount, createTestApp, registerUser, resetDb, TEST_PASSWORD, type Client } from './helpers';
import { cnpj, member } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
  await resetDb(app);
}, 60_000);
afterAll(async () => {
  await resetDb(app);
  await app.close();
});

const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
const DUE = '2026-11-10';
let docSeed = 52_000_000;

/** Escritório com cobrança configurada, um cliente com endereço e um recebível avulso de R$ 1.000,00 em 10/11. */
async function office(name: string, companyCode = '6112620') {
  const c = await registerUser(app, name);
  const accountId = await createAccount(c);
  const settings = {
    agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode,
    issuer: 'company', accountId, nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100,
  };
  expect((await c.put('/boletos/settings', settings)).status).toBe(200);
  const ws = (await c.get('/auth/me')).body.workspace.id as string;
  docSeed += 7;
  const cl = await c.post('/clients', {
    name: `Empresa ${docSeed} Ltda`, tradeName: `Empresa ${docSeed}`, document: cnpj(docSeed), taxRegime: 'simples_nacional',
    simplesAnnex: 'III', contractStartDate: '2026-03-01', zipCode: '01311902', street: 'Avenida Paulista', number: '1000',
    complement: 'Sala 4', district: 'Bela Vista',
  });
  expect(cl.status, JSON.stringify(cl.body)).toBe(201);
  const tx = await c.post('/transactions', { type: 'income', description: 'Serviço avulso', amount: 100000, date: DUE, accountId, contactId: cl.body.id });
  expect(tx.status, JSON.stringify(tx.body)).toBe(201);
  return { c, ws, accountId, clientId: cl.body.id as string, txId: tx.body[0].id as string };
}

async function remessa(c: Client) {
  const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
  expect(prev.status).toBe(200);
  return c.post('/boletos/remessa', { ...PERIOD, keys: prev.body.items.map((i: any) => i.key) });
}

const boletosOf = (ws: string) =>
  executeRows<{ id: string; nosso_numero: string; amount: string; status: string }>(
    admin(), sql`select id, nosso_numero, amount, status from boletos where workspace_id = ${ws} order by nosso_numero`);
const txsOf = (ws: string) =>
  executeRows<{ id: string; description: string; amount: string; paid: boolean; late_fee_of: string | null; late_fee_kind: string | null }>(
    admin(), sql`select id, description, amount, paid, late_fee_of, late_fee_kind from transactions where workspace_id = ${ws} order by created_at`);

type Det = { nosso: number | string; occ: string; date?: string; amount?: number; discount?: string; paid?: string; interest?: string };
const n13 = (v: number) => String(v).padStart(13, '0');
function retornoFile(det: Det[], companyCode = '6112620') {
  const header = ('02RETORNO01COBRANCA'.padEnd(26) + companyCode.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
  const lines = det.map((d) => {
    const a = Array.from({ length: 400 }, () => ' ');
    const put = (pos: number, v: string) => [...v].forEach((ch, i) => (a[pos - 1 + i] = ch));
    put(1, '1');
    put(71, typeof d.nosso === 'number' ? String(d.nosso).padStart(11, '0') : d.nosso);
    put(109, d.occ);
    put(111, d.date ?? '101126');
    put(153, n13(d.amount ?? 100000));
    put(241, d.discount ?? n13(0));
    put(254, d.paid ?? n13(d.amount ?? 100000));
    put(267, d.interest ?? n13(0));
    return a.join('');
  });
  return [header, ...lines, '9'.padEnd(400), '\x1A'].join('\r\n');
}
const sendRet = (c: Client, text: string, name = 'CB131226.RET') => c.post('/boletos/retorno', { name, content: text });

/** Measurements go to stderr (vitest hides the console of passing tests). */
const log = (msg: string) => process.stderr.write(`${msg}\n`);

/** A grayscale PNG of `w` × `h` zero pixels: a few dozen KB that decode to w·h bytes (and w·h·4 in RGBA). */
function pngBomb(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((w + 1) * h); // filter byte 0 + zeros per row
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/** Longest event-loop pause (ms) and peak RSS growth (MB) while `work` runs. */
async function measure<T>(work: () => Promise<T>): Promise<{ result: T; stallMs: number; rssMb: number }> {
  global.gc?.();
  const base = process.memoryUsage().rss;
  let peak = base;
  let last = performance.now();
  let stallMs = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stallMs = Math.max(stallMs, now - last);
    last = now;
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 5);
  try {
    const result = await work();
    peak = Math.max(peak, process.memoryUsage().rss);
    stallMs = Math.max(stallMs, performance.now() - last);
    return { result, stallMs, rssMb: (peak - base) / 1e6 };
  } finally {
    clearInterval(timer);
  }
}

// ---------------------------------------------------------------------------------------------------
// 1. CNAB 400: texto do usuário não quebra posições nem injeta registros
// ---------------------------------------------------------------------------------------------------
describe('CNAB 400 remessa: injeção de campo/registro', () => {
  const hostile = [
    'ACME\r\n1' + '9'.repeat(398),
    'Nome\x1A\x00\u2028\u2029\u0085\t fim',
    'Ação Ünïcödé ß ﬁ İ ǰ ŉ ẞ',
    '\u202Egnp.exe 😀😀😀 中文 العربية',
    'x'.repeat(5000),
  ];
  const input = (text: string): RemessaInput => ({
    company: { code: '6112620', name: text },
    account: { agency: '1234', account: '123456', accountDv: '7', carteira: '09' },
    issuer: 'company',
    sequence: 7,
    date: '2026-10-20',
    fineBps: 200,
    interestMonthlyBps: 100,
    boletos: [
      {
        occurrence: '01', nossoNumero: 42, documentNumber: text, dueDate: '2026-11-10', issueDate: '2026-10-20', amount: 100000, discount: 0,
        payer: { document: '12345678000195', name: text, address: text, zipCode: '01311-902' },
        firstMessage: text, summary: text,
        messages: boletoMessages([{ description: text, amount: 100000 }, { description: text, amount: 5 }]).lines,
      },
    ],
  });

  it('OK: todo registro tem 400 caracteres ASCII imprimíveis, cada um terminado em CRLF, sem 0x1A, e os campos fixos no lugar', () => {
    for (const text of hostile) {
      const file = buildRemessa(input(text));
      expect(file.endsWith('\r\n')).toBe(true);
      expect(file.includes('\x1A')).toBe(false);
      const records = file.slice(0, -2).split('\r\n');
      expect(records).toHaveLength(4); // header, detalhe, mensagens (tipo 2), trailer
      for (const [i, r] of records.entries()) {
        expect(r).toHaveLength(400);
        expect(/^[\x20-\x7E]{400}$/.test(r), `registro ${i} com byte fora do ASCII: ${JSON.stringify(text.slice(0, 20))}`).toBe(true);
        expect(r.slice(394)).toBe(String(i + 1).padStart(6, '0'));
      }
      expect(records.map((r) => r[0])).toEqual(['0', '1', '2', '9']);
      expect(records[1]!.slice(126, 139)).toBe('0000000100000'); // valor (127–139)
      expect(records[1]!.slice(70, 81)).toBe('00000000042'); // nosso número (71–81)
    }
    expect(cnabText('ß\r\n', 5)).toBe('SS   ');
  });
});

// ---------------------------------------------------------------------------------------------------
// 2. Código de barras e linha digitável conferidos por uma implementação independente
// ---------------------------------------------------------------------------------------------------
describe('código de barras Bradesco', () => {
  it('OK: DV geral (mód. 11), campos da linha digitável (mód. 10), fator e campo livre conferem', () => {
    const bc = barcodeDigits({ agency: '3381', carteira: '09', nossoNumero: 12345678901, account: '0012345', dueDate: '2026-11-10', amount: 123456 });
    expect(bc).toMatch(/^2379\d{40}$/);
    // fator: dias desde 07/10/1997, reiniciado em 1000 a partir de 22/02/2025
    const days = (Date.UTC(2026, 10, 10) - Date.UTC(1997, 9, 7)) / 86_400_000;
    expect(bc.slice(5, 9)).toBe(String(days - 9000));
    expect(bc.slice(9, 19)).toBe('0000123456');
    expect(bc.slice(19)).toBe('3381' + '09' + '12345678901' + '0012345' + '0');
    // DV geral recalculado à mão
    const body = bc.slice(0, 4) + bc.slice(5);
    let sum = 0;
    for (let i = 0; i < 43; i++) sum += Number(body[42 - i]) * (2 + (i % 8));
    const r = 11 - (sum % 11);
    expect(bc[4]).toBe(r === 0 || r === 1 || r > 9 ? '1' : String(r));
    expect(barcodeDv(body)).toBe(bc[4]);
    // linha digitável → código de barras de volta
    const line = digitableLine(bc).replace(/[ .]/g, '');
    const f1 = line.slice(0, 9), f2 = line.slice(10, 20), f3 = line.slice(21, 31);
    expect(line[9]).toBe(mod10(f1));
    expect(line[20]).toBe(mod10(f2));
    expect(line[31]).toBe(mod10(f3));
    expect(f1.slice(0, 4) + line[32] + line.slice(33) + f1.slice(4) + f2 + f3).toBe(bc);
  });
});

// ---------------------------------------------------------------------------------------------------
// 3. PDF: texto hostil e logo maliciosa
// ---------------------------------------------------------------------------------------------------
const pdfData = (over: Partial<BoletoPdfData> = {}): BoletoPdfData => ({
  beneficiary: { name: 'Escritório', document: '12345678000195' },
  agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', nossoNumero: 1, documentNumber: '1',
  issueDate: '2026-10-20', dueDate: '2026-11-10', amount: 100000, discount: null, fineBps: 200, interestMonthlyBps: 100,
  payer: { name: 'Cliente', document: '12345678000195', address: 'Rua A, 1', zipCode: '01311902' },
  items: [{ description: 'Honorário', amount: 100000 }], reference: 'REF 10/2026', ...over,
});

describe('PDF do boleto', () => {
  it('OK: nome, endereço, itens e contatos com emoji, RTL, NUL, CJK e ")" não quebram o PDF nem entram crus no conteúdo', async () => {
    const evil = 'X) Tj ET (\u202E😀中文\x00\r\n\u2028 /JavaScript';
    const pdf = await buildBoletosPdf(
      [pdfData({ beneficiary: { name: evil, document: evil }, payer: { name: evil, document: evil, address: evil, zipCode: evil }, items: [{ description: evil, amount: 1 }] })],
      { logo: null, color: '#004AAD', phone: evil, email: evil, instagram: evil },
    );
    const text = Buffer.from(pdf).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).not.toContain('/JavaScript');
  });

  it('CORRIGIDO (Média, H1): logo PNG de 62 KB e 8000×8000 px é recusada no upload (teto de dimensão)', async () => {
    const { c } = await office('Dona Logo Upload');
    const bomb = pngBomb(8000, 8000);
    expect(bomb.length).toBeLessThan(500 * 1024);
    const res = await c.put('/office/logo', { logo: `data:image/png;base64,${bomb.toString('base64')}` });
    expect(res.status, `upload da logo-bomba respondeu ${res.status}`).toBe(422);
  });

  it('CORRIGIDO (Média, H1): uma logo-bomba gravada antes do teto (escrita direto no banco) não trava o GET /boletos/:id/pdf', async () => {
    const { c, ws } = await office('Dona Logo PDF');
    expect((await remessa(c)).status).toBe(201);
    const bomb = pngBomb(8000, 8000);
    // O upload já recusa (teste acima); uma logo antiga, gravada antes do teto, vai direto para o banco.
    await admin().execute(sql`update offices set logo = ${bomb}, logo_type = 'image/png' where workspace_id = ${ws}`);
    const [b] = await boletosOf(ws);
    const { result, stallMs, rssMb } = await measure(() => c.get(`/boletos/${b!.id}/pdf`));
    log(`[logo-bomba 8000x8000, ${bomb.length} bytes] status ${result.status}; event loop parado ${Math.round(stallMs)} ms; RSS +${Math.round(rssMb)} MB`);
    expect(result.status).toBe(200);
    expect(rssMb, `RSS cresceu ${Math.round(rssMb)} MB (limite do contêiner: 512 MB)`).toBeLessThan(256);
    expect(stallMs).toBeLessThan(500);
  }, 120_000);

  for (const n of [100, MAX_BOLETOS_PER_PDF]) {
    it(`medição: PDF de uma remessa com ${n} boletos (3 itens, logo JPEG pequena) — memória e event loop de uma requisição`, async () => {
      const data = Array.from({ length: n }, (_, i) => pdfData({ nossoNumero: i + 1, items: [{ description: 'Honorário 10/2026', amount: 90000 }, { description: 'Empregados (3) 10/2026', amount: 15000 }, { description: 'Certificado digital', amount: 20000 }] }));
      const { stallMs, rssMb } = await measure(() => buildBoletosPdf(data, { logo: null, color: '#004AAD', phone: '19999999999', email: 'contato@escritorio.com.br', instagram: 'escritorio' }));
      log(`[PDF ${n} boletos] event loop parado ${Math.round(stallMs)} ms; RSS +${Math.round(rssMb)} MB`);
      if (n === MAX_BOLETOS_PER_PDF) {
        // Contêiner da API: 512 MB e 0,8 vCPU (deploy/docker-compose.prod.yml): o teto mantém o PDF bem abaixo.
        expect(rssMb, `RSS +${Math.round(rssMb)} MB`).toBeLessThan(256);
        expect(stallMs, `event loop parado ${Math.round(stallMs)} ms`).toBeLessThan(2000);
      }
    }, 120_000);
  }

  it(`CORRIGIDO (Média, M4/API-4): o PDF da remessa inteira tem teto de ${MAX_BOLETOS_PER_PDF} boletos (acima: 422 com mensagem, sem montar o PDF)`, async () => {
    const { c, ws, clientId } = await office('Dona Teto PDF');
    const [file] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB201099.REM', 'x', 'teto') returning id`,
    );
    await admin().execute(sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
      select ${ws}, ${clientId}, g, '2026-11-10', 1000, 'sent', ${file!.id} from generate_series(1000, ${1000 + MAX_BOLETOS_PER_PDF}) g`);
    const { result, stallMs } = await measure(() => c.get(`/boletos/files/${file!.id}/pdf`));
    expect(result.status, JSON.stringify(result.body)).toBe(422);
    expect(result.body.message).toContain(String(MAX_BOLETOS_PER_PDF));
    expect(stallMs).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------------------------------
// 4. Retorno: isolamento, replay, corrida entre importações
// ---------------------------------------------------------------------------------------------------
describe('retorno: isolamento e repetição', () => {
  it('OK: nosso número de outro escritório no retorno vira "desconhecido" e não toca o boleto dele', async () => {
    const a = await office('Dona A Retorno');
    expect((await remessa(a.c)).status).toBe(201);
    const b = await office('Dona B Retorno', '6112620'); // mesmo código de convênio, de propósito
    const [boletoA] = await boletosOf(a.ws);
    const res = await sendRet(b.c, retornoFile([{ nosso: Number(boletoA!.nosso_numero), occ: '06' }]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ paid: 0, unknown: 1 });
    expect((await boletosOf(a.ws))[0]!.status).toBe('sent');
    expect((await txsOf(a.ws)).every((t) => !t.paid)).toBe(true);
  });

  it('OK: o mesmo retorno com um byte mudado não dá baixa duas vezes nem lança juros de novo (os registros CNAB normalizados repetem o hash: 409)', async () => {
    const { c, ws } = await office('Dona Replay');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const file = retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06', date: '201126', paid: n13(101000), interest: n13(400) }]);
    expect((await sendRet(c, file)).body).toMatchObject({ paid: 1 });
    const before = await txsOf(ws);
    const replay = await sendRet(c, file.replace('\x1A', '\r\n\x1A'), 'CB131226B.RET');
    expect(replay.status).toBe(409);
    expect(await txsOf(ws)).toEqual(before);
    // Um campo de preenchimento mudado (hash diferente) chega à máquina de estados: o boleto pago não baixa de novo.
    const altered = await sendRet(c, file.replace('131226\r\n', '131226 X\r\n'), 'CB131226C.RET');
    expect(altered.status, JSON.stringify(altered.body)).toBe(200);
    expect(altered.body).toMatchObject({ paid: 0, unknown: 1 });
    expect(await txsOf(ws)).toEqual(before);
  });

  it('OK: duas importações simultâneas do mesmo arquivo: uma baixa, a outra 409', async () => {
    const { c, ws } = await office('Dona Corrida Retorno');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const file = retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06' }]);
    const both = await Promise.all([sendRet(c, file), sendRet(c, file)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await txsOf(ws)).filter((t) => t.paid)).toHaveLength(1);
  });

  it('OK: duas gerações de remessa simultâneas não repetem nosso número nem sequência', async () => {
    const { c, ws, accountId, clientId } = await office('Dona Duas Remessas');
    for (let i = 0; i < 5; i++) {
      expect((await c.post('/transactions', { type: 'income', description: `Extra ${i}`, amount: 1000 + i, date: `2026-11-1${i}`, accountId, contactId: clientId })).status).toBe(201);
    }
    const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
    const keys = prev.body.items.map((i: any) => i.key);
    const both = await Promise.all([c.post('/boletos/remessa', { ...PERIOD, keys }), c.post('/boletos/remessa', { ...PERIOD, keys })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    const rows = await boletosOf(ws);
    expect(new Set(rows.map((r) => r.nosso_numero)).size).toBe(rows.length);
    const [{ n } = { n: 0 }] = await executeRows<{ n: number }>(admin(), sql`select count(*)::int as n from boleto_items i join boleto_items j on j.transaction_id = i.transaction_id and j.id <> i.id where i.workspace_id = ${ws} and i.active and j.active`);
    expect(n).toBe(0);
  });

  it('OK: colaborador sem "Financeiro" recebe 403 em todas as rotas de boleto; editor não salva a configuração (só o dono)', async () => {
    const { c } = await office('Dona Permissões');
    expect((await remessa(c)).status).toBe(201);
    const viewer = await member(app, c, 'viewer', 'Colaboradora Boleto');
    const editor = await member(app, c, 'editor', 'Editor Boleto');
    for (const [m, url] of [['get', '/boletos/settings'], ['get', '/boletos'], ['get', '/boletos/files'], ['post', '/boletos/test-file'], ['post', '/boletos/retorno']] as const) {
      const res = m === 'get' ? await viewer.get(url) : await viewer.post(url, { name: 'X.RET', content: 'x' });
      expect(res.status, `${m} ${url}`).toBe(403);
    }
    const settings = (await c.get('/boletos/settings')).body;
    const { configured: _c, nextRemessaSeq: _s, ...body } = settings;
    expect((await editor.put('/boletos/settings', { ...body, account: '999999' })).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------
// 5. Retorno: valores negativos / não numéricos (parseRetorno)
// ---------------------------------------------------------------------------------------------------
describe('retorno: campos numéricos', () => {
  it('CORRIGIDO (Baixa, PT-04): a leitura do retorno recusa sinal, texto, NaN e Infinity em campos numéricos', () => {
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', interest: '-000000001000' }]))).toThrow(/juros nao numerico/);
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', discount: '-000000000500' }]))).toThrow(/desconto nao numerico/);
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 'ABCDEFGHIJK', occ: '06' }]))).toThrow(/nosso numero nao numerico/);
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', paid: 'Infinity'.padStart(13) }]))).toThrow(/valor pago nao numerico/);
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', paid: 'NaN'.padStart(13, '0') }]))).toThrow(/valor pago nao numerico/);
    expect(() => parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', date: '321326' }]))).toThrow(/data da ocorrencia invalida/);
    const ok = parseRetornoStrict(retornoFile([{ nosso: 1, occ: '06', interest: n13(450) }]));
    expect(ok.items[0]).toMatchObject({ nossoNumero: 1, interest: 450, paid: 100000 });
  });

  it('CORRIGIDO (Baixa, API-2): retorno com juros negativo é recusado (422) e não lança multa nenhuma', async () => {
    const { c, ws, txId } = await office('Dona Juros Negativo');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const res = await sendRet(c, retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06', date: '201126', paid: n13(100100), interest: '-000000001000' }]));
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    const fees = (await txsOf(ws)).filter((t) => t.late_fee_of === txId);
    log(`[juros negativo] ${JSON.stringify(res.body)}; encargos lançados ${JSON.stringify(fees.map((f) => [f.late_fee_kind, Number(f.amount)]))}`);
    // Seguro: encargos somam o que o banco recebeu além do valor (R$ 1,00), ou o título fica divergente.
    expect(fees).toEqual([]);
    expect((await txsOf(ws)).find((t) => t.id === txId)!.paid).toBe(false);
  });

  it('CORRIGIDO (Média, API-2/PT-02): retorno com "desconto" de R$ 999,00 (boleto registrado sem desconto) e R$ 1,00 pago fica divergente; o recebível segue em aberto', async () => {
    const { c, ws, txId } = await office('Dona Desconto Forjado');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    expect(Number(b!.amount)).toBe(100000);
    const res = await sendRet(c, retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06', date: '051126', paid: n13(100), discount: n13(99900) }]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [t] = (await txsOf(ws)).filter((r) => r.id === txId);
    log(`[desconto forjado] resposta ${JSON.stringify(res.body)}; recebível pago=${t!.paid}`);
    // Seguro: divergente (o desconto passa do registrado no boleto) e o recebível continua em aberto.
    expect(res.body).toMatchObject({ paid: 0, divergent: 1 });
    expect(t!.paid).toBe(false);
    // Pago 0 e desconto igual ao valor (PT-02): também divergente.
    const second = await office('Dona Desconto Total');
    expect((await remessa(second.c)).status).toBe(201);
    const [b2] = await boletosOf(second.ws);
    const res2 = await sendRet(second.c, retornoFile([{ nosso: Number(b2!.nosso_numero), occ: '06', date: '051126', paid: n13(0), discount: n13(100000) }]));
    expect(res2.body).toMatchObject({ paid: 0, divergent: 1 });
    expect((await txsOf(second.ws)).every((r) => !r.paid)).toBe(true);
  });

  it('CORRIGIDO (Baixa, API-6): nosso número não numérico dá 422 (não 500)', async () => {
    const { c } = await office('Dona NaN');
    expect((await remessa(c)).status).toBe(201);
    const res = await sendRet(c, retornoFile([{ nosso: 'ABCDEFGHIJK', occ: '06' }]));
    expect(res.status, JSON.stringify(res.body)).toBe(422);
  });
});

// ---------------------------------------------------------------------------------------------------
// 6. Remessa recusada manualmente: pagamento depois vira "desconhecido"
// ---------------------------------------------------------------------------------------------------
describe('remessa marcada como recusada', () => {
  it('CORRIGIDO (Baixa, M6/API-5): liquidação (06) de boleto de remessa marcada "recusada" conta como divergente (paid_divergent), não desconhecida', async () => {
    const { c, ws } = await office('Dona Recusa');
    const gen = await remessa(c);
    expect(gen.status).toBe(201);
    expect((await c.post(`/boletos/files/${gen.body.fileId}/reject`)).body).toMatchObject({ rejected: 1 });
    const [b] = await boletosOf(ws);
    const res = await sendRet(c, retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06' }]));
    expect(res.status).toBe(200);
    // Dinheiro entrou no banco por um boleto que o sistema julga recusado: deveria aparecer como divergente.
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ divergent: 1, unknown: 0 });
    expect((await boletosOf(ws))[0]!.status).toBe('paid_divergent');
  });
});

// ---------------------------------------------------------------------------------------------------
// 7. Corrida: editar o valor do recebível enquanto a remessa é gerada
// ---------------------------------------------------------------------------------------------------
describe('trava de edição × geração da remessa (TOCTOU)', () => {
  it('CORRIGIDO (Média, M3/API-1): editar o valor durante a geração espera a remessa e é barrado (422); boleto e recebível ficam iguais', async () => {
    const { c, ws, txId } = await office('Dona Corrida Remessa');
    const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
    const keys = prev.body.items.map((i: any) => i.key);

    // Segura a gravação de boleto_files: a geração lê os recebíveis e para no INSERT do arquivo.
    let release!: () => void;
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const releaseP = new Promise<void>((r) => (release = r));
    const holder = admin().transaction(async (tx) => {
      await tx.execute(sql`lock table boleto_files in exclusive mode`);
      locked();
      await releaseP;
    });
    await lockedP;
    const gen = c.post('/boletos/remessa', { ...PERIOD, keys });
    for (let i = 0; i < 200; i++) {
      const [w] = await executeRows<{ n: number }>(admin(), sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike 'insert into "boleto_files"%'`);
      if (w!.n > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    // Outra pessoa do financeiro sobe o valor do recebível: a edição trava na linha do lançamento (a geração já a
    // travou) até a remessa sair, e então vê o boleto ativo.
    const editP = c.put(`/transactions/${txId}`, { amount: 900000 });
    for (let i = 0; i < 200; i++) {
      const [w] = await executeRows<{ n: number }>(admin(), sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%for update%' and query ilike '%transactions%'`);
      if (w!.n > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await holder;
    const done = await gen;
    const edit = await editP;
    expect(edit.status, JSON.stringify(edit.body)).toBe(422);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    log(`[corrida] edição do valor durante a geração respondeu ${edit.status} ${JSON.stringify(edit.body)}; remessa ${JSON.stringify(done.body)}`);

    const [b] = await boletosOf(ws);
    const [t] = (await txsOf(ws)).filter((r) => r.id === txId);
    // O banco cobra o boleto; quando ele é pago, a baixa automática quita o recebível inteiro.
    const ret = await sendRet(c, retornoFile([{ nosso: Number(b!.nosso_numero), occ: '06', paid: n13(Number(b!.amount)), amount: Number(b!.amount) }]));
    const [after] = (await txsOf(ws)).filter((r) => r.id === txId);
    log(`[corrida] boleto R$ ${Number(b!.amount) / 100}; recebível R$ ${Number(t!.amount) / 100}; depois do retorno pago=${after!.paid} (${JSON.stringify(ret.body)})`);
    // Seguro: ou a edição é barrada (422), ou o boleto sai com o valor novo. Nunca os dois diferentes.
    expect(Number(b!.amount), `boleto ${b!.amount} × recebível ${t!.amount}`).toBe(Number(t!.amount));
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------
// 8. Valor do boleto sem teto coerente com o código de barras
// ---------------------------------------------------------------------------------------------------
describe('valor do boleto', () => {
  it('CORRIGIDO (Baixa, API-7): grupo acima de R$ 99.999.999,99 vira problema na prévia e nunca vai para a remessa (validado antes de montar o arquivo)', async () => {
    const { c, accountId, clientId } = await office('Dona Valor Alto');
    const big = await c.post('/transactions', { type: 'income', description: 'Valor alto', amount: 10_000_000_000, date: '2026-11-20', accountId, contactId: clientId });
    expect(big.status, JSON.stringify(big.body)).toBe(201);
    const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
    const high = prev.body.items.find((i: any) => i.dueDate === '2026-11-20');
    expect(high.problems).toContain('amount_too_high');
    const res = await c.post('/boletos/remessa', { ...PERIOD, keys: [high.key] });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
  });
});

// ---------------------------------------------------------------------------------------------------
// 9. Correções de 17–18/12 (F1): reautenticação, aviso por e-mail, cifra, PDF pela remessa, nome do PDF
// ---------------------------------------------------------------------------------------------------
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
      body = zlib.inflateSync(body);
    } catch {
      /* not compressed */
    }
    const text = body.toString('latin1');
    for (const h of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += Buffer.from(h[1]!, 'hex').toString('latin1') + ' ';
    re.lastIndex = end;
  }
  return out;
}

const ageSessions = (userId: string, minutes: number) =>
  admin().execute(sql`update sessions set session_started_at = now() - make_interval(mins => ${minutes}) where user_id = ${userId}`);

describe('reautenticação nas ações bancárias (H2/L15-1)', () => {
  it('CORRIGIDO (Alta): com a sessão de 3 h, salvar a cobrança, gerar remessa, importar retorno e recusar remessa dão 422 reauth_required e nada muda', async () => {
    const { c, ws } = await office('Dona Sessão Velha');
    const settings = (await c.get('/boletos/settings')).body;
    const { configured: _c, nextRemessaSeq: _s, ...body } = settings;
    const prev = await c.get(`/boletos/preview?from=${PERIOD.from}&to=${PERIOD.to}`);
    const keys = prev.body.items.map((i: any) => i.key);
    const first = await c.post('/boletos/remessa', { ...PERIOD, keys });
    expect(first.status).toBe(201);
    await ageSessions(c.userId, 180);
    const probes: [string, () => Promise<any>][] = [
      ['settings', () => c.put('/boletos/settings', { ...body, agency: '6666', account: '999999' })],
      ['remessa', () => c.post('/boletos/remessa', { ...PERIOD, keys: [] })],
      ['retorno', () => sendRet(c, retornoFile([{ nosso: 1, occ: '02' }]))],
      ['reject', () => c.post(`/boletos/files/${first.body.fileId}/reject`)],
    ];
    for (const [what, probe] of probes) {
      const res = await probe();
      expect([res.status, res.body.error], what).toEqual([422, 'reauth_required']);
    }
    expect((await c.get('/boletos/settings')).body.agency).toBe('1234');
    expect((await boletosOf(ws)).map((b) => b.status)).toEqual(['sent']);
    // Reading stays without step-up (list, files, PDF).
    expect((await c.get('/boletos')).status).toBe(200);
    expect((await c.get(`/boletos/files/${first.body.fileId}/download`)).status).toBe(200);
  });

  it('CORRIGIDO (Alta): a senha no corpo (ou POST /auth/reauthenticate) libera a ação; senha errada é 422 e não grava', async () => {
    const { c } = await office('Dona Senha No Corpo');
    const settings = (await c.get('/boletos/settings')).body;
    const { configured: _c, nextRemessaSeq: _s, ...body } = settings;
    await ageSessions(c.userId, 180);
    const wrong = await c.put('/boletos/settings', { ...body, agency: '4444', password: 'senha-errada-0' });
    expect([wrong.status, wrong.body.message]).toEqual([422, 'Senha incorreta']);
    expect((await c.get('/boletos/settings')).body.agency).toBe('1234');
    const ok = await c.put('/boletos/settings', { ...body, agency: '4444', password: TEST_PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.agency).toBe('4444');
    // The full check stamped the session: the next bank action within the window does not ask again.
    expect((await c.post('/boletos/remessa', { ...PERIOD, keys: [] })).body.error).not.toBe('reauth_required');
  });

  it('CORRIGIDO (Média, M6/AUTHZ-1512-01): marcar a remessa como recusada é só da dona (`office`): editor com Financeiro leva 403', async () => {
    const { c, ws } = await office('Dona Recusa Só Dona');
    const gen = await remessa(c);
    expect(gen.status).toBe(201);
    const editor = await member(app, c, 'editor', 'Editor Recusa');
    expect((await editor.post(`/boletos/files/${gen.body.fileId}/reject`)).status).toBe(403);
    expect((await boletosOf(ws))[0]!.status).toBe('sent');
    expect((await c.post(`/boletos/files/${gen.body.fileId}/reject`)).body).toEqual({ rejected: 1 });
  });
});

describe('aviso de troca dos dados bancários (M8/L15-4)', () => {
  it('CORRIGIDO (Média): trocar agência/conta/convênio manda e-mail de segurança à dona, só com os nomes dos campos', async () => {
    const mail = new MemoryMailer();
    const app2 = await createTestApp({ mailer: mail });
    try {
      const c = await registerUser(app2, 'Dona Aviso Banco');
      const accountId = await createAccount(c);
      const base = {
        agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620',
        issuer: 'company', accountId, nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100,
      };
      expect((await c.put('/boletos/settings', base)).status).toBe(200);
      // A first save is not a change of the receiving account: no notice.
      await outboxOf(app2.platform.mailer)?.idle();
      expect(mail.outbox.filter((m) => m.to === c.email)).toEqual([]);
      expect((await c.put('/boletos/settings', { ...base, fineBps: 300 })).status).toBe(200);
      expect((await c.put('/boletos/settings', { ...base, fineBps: 300, agency: '7777', account: '888888' })).status).toBe(200);
      let notices = mail.outbox.filter((m) => m.to === c.email);
      for (let i = 0; i < 100 && notices.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20));
        await outboxOf(app2.platform.mailer)?.idle();
        notices = mail.outbox.filter((m) => m.to === c.email);
      }
      expect(notices).toHaveLength(1);
      expect(notices[0]!.subject).toContain('Dados bancários');
      expect(notices[0]!.text).toContain('agência, conta');
      expect(notices[0]!.text).not.toMatch(/7777|888888|1234|123456/);
    } finally {
      await outboxOf(app2.platform.mailer)?.idle();
      await app2.close();
    }
  });
});

describe('dados bancários e arquivos cifrados (H3, M1)', () => {
  it('CORRIGIDO (Alta/Média): remessa, retorno e agência/conta/convênio ficam cifrados (v1.); a tela e o download leem em claro', async () => {
    const { c, ws } = await office('Dona Cifra');
    const gen = await remessa(c);
    expect(gen.status).toBe(201);
    const [s] = await executeRows<Record<string, string | null>>(admin(), sql`select agency, agency_dv, account, account_dv, company_code from billing_settings where workspace_id = ${ws}`);
    for (const v of Object.values(s!)) expect(v).toMatch(/^v1\./);
    expect((await c.get('/boletos/settings')).body).toMatchObject({ agency: '1234', account: '123456', companyCode: '00000000000006112620' });
    const [b] = await boletosOf(ws);
    expect((await sendRet(c, retornoFile([{ nosso: Number(b!.nosso_numero), occ: '02' }]))).status).toBe(200);
    const files = await executeRows<{ id: string; kind: string; content: string }>(admin(), sql`select id, kind, content from boleto_files where workspace_id = ${ws}`);
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(f.content).toMatch(/^v1\./);
      const down = await c.get(`/boletos/files/${f.id}/download`);
      expect(down.status).toBe(200);
      expect(String(down.raw.payload)).toMatch(f.kind === 'remessa' ? /^01REMESSA01/ : /^02RETORNO01/);
    }
  });

  it('CORRIGIDO (Média): agência trocada direto no banco (sem a chave) não decifra: remessa e PDF param com 409, a tela mostra o campo vazio', async () => {
    const { c, ws } = await office('Dona Integridade');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const [own] = await executeRows<{ agency: string }>(admin(), sql`select agency from billing_settings where workspace_id = ${ws}`);
    const [other] = await executeRows<{ account: string }>(admin(), sql`select account from billing_settings where workspace_id = ${ws}`);
    // Ciphertext of another column (or a value in clear): neither is accepted.
    await admin().execute(sql`update billing_settings set agency = ${other!.account} where workspace_id = ${ws}`);
    expect((await c.get(`/boletos/${b!.id}/pdf`)).status).toBe(409);
    expect((await c.post('/boletos/remessa', { ...PERIOD, keys: [] })).status).toBe(409);
    expect((await c.get('/boletos/settings')).body.agency).toBeNull();
    // The database itself refuses a new clear value (0048, NOT VALID only for rows saved before it).
    const refused = await admin().execute(sql`update billing_settings set agency = '6666' where workspace_id = ${ws}`).then(() => null, (e: any) => e);
    expect(String(refused?.cause?.message ?? refused)).toMatch(/billing_settings_bank_fields_chk/);
    await admin().execute(sql`update billing_settings set agency = ${own!.agency} where workspace_id = ${ws}`);
    expect((await c.get(`/boletos/${b!.id}/pdf`)).status).toBe(200);
  });

  it('OK: linha de cobrança salva em claro antes da 0048 é lida e fica cifrada na próxima remessa', async () => {
    const { c, ws } = await office('Dona Legado');
    const [row] = await executeRows<{ conname: string }>(admin(), sql`select conname from pg_constraint where conname = 'billing_settings_bank_fields_chk'`);
    expect(row).toBeDefined();
    // Simula a linha antiga: o CHECK NOT VALID é recriado depois de gravar em claro.
    await admin().execute(sql`alter table billing_settings drop constraint billing_settings_bank_fields_chk`);
    try {
      await admin().execute(sql`update billing_settings set agency = '1234', agency_dv = '5', account = '123456', account_dv = '7', company_code = '00000000000006112620' where workspace_id = ${ws}`);
    } finally {
      await admin().execute(sql.raw(`alter table billing_settings add constraint billing_settings_bank_fields_chk check (agency ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and (agency_dv is null or agency_dv ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') and account ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and account_dv ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and company_code ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$') not valid`));
    }
    expect((await c.get('/boletos/settings')).body.agency).toBe('1234');
    expect((await remessa(c)).status).toBe(201);
    const [s] = await executeRows<{ agency: string }>(admin(), sql`select agency from billing_settings where workspace_id = ${ws}`);
    expect(s!.agency).toMatch(/^v1\./);
  });
});

describe('remessa antiga com 0x1A (Net Empresa, 18/12/2026)', () => {
  it('OK: uma remessa gravada antes da correção (termina em CRLF + 0x1A, em claro ou cifrada) baixa sem o 0x1A; o retorno não muda', async () => {
    const { c, ws } = await office('Dona Remessa Antiga');
    const gen = await remessa(c);
    expect(gen.status).toBe(201);
    const fresh = String((await c.get(`/boletos/files/${gen.body.fileId}/download`)).raw.payload);
    expect(fresh.endsWith('\r\n')).toBe(true);
    expect(fresh.includes('\x1A')).toBe(false);
    // As saved before 18/12 (clear text, legacy row): the record bytes plus the EOF that the bank refused.
    const old = `${fresh}\x1A`;
    const [legacy] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB181201.REM', ${old}, 'antigo') returning id`,
    );
    const down = await c.get(`/boletos/files/${legacy!.id}/download`);
    expect(down.status).toBe(200);
    expect(String(down.raw.payload)).toBe(fresh);
    // A retorno keeps whatever it stored.
    const [ret] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'retorno', 'CB181201.RET', ${'02RETORNO\r\n\x1A'}, 'ret-antigo') returning id`,
    );
    expect(String((await c.get(`/boletos/files/${ret!.id}/download`)).raw.payload)).toBe('02RETORNO\r\n\x1A');
  });
});

describe('PDF de boleto já enviado (M5/PT-03) e nome do arquivo', () => {
  it('CORRIGIDO (Média): depois de trocar agência e conta, o PDF do boleto enviado sai com a conta registrada na remessa', async () => {
    const { c, ws } = await office('Dona Reimpressão');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const before = await c.get(`/boletos/${b!.id}/pdf`);
    expect(before.status).toBe(200);
    const settings = (await c.get('/boletos/settings')).body;
    const { configured: _c, nextRemessaSeq: _s, ...body } = settings;
    expect((await c.put('/boletos/settings', { ...body, agency: '7777', account: '777777', accountDv: '1' })).status).toBe(200);
    const after = await c.get(`/boletos/${b!.id}/pdf`);
    expect(after.status).toBe(200);
    // The linha digitável printed is the one of the account in the remessa (1234 / 0123456), before and after.
    const line = (agency: string, account: string) =>
      digitableLine(barcodeDigits({ agency, carteira: '09', nossoNumero: Number(b!.nosso_numero), account, dueDate: DUE, amount: 100000 }));
    expect(pdfText(before.raw.rawPayload)).toContain(line('1234', '0123456'));
    expect(pdfText(after.raw.rawPayload)).toContain(line('1234', '0123456'));
    expect(pdfText(after.raw.rawPayload)).not.toContain(line('7777', '0777777'));
    // The stored remessa still carries the registered account.
    const [{ id: fileId } = { id: '' }] = await executeRows<{ id: string }>(admin(), sql`select id from boleto_files where workspace_id = ${ws} and kind = 'remessa'`);
    expect(String((await c.get(`/boletos/files/${fileId}/download`)).raw.payload).split('\r\n')[1]!.slice(24, 36)).toBe('012340123456');
  });

  it('OK (dono, 18/12): o PDF de um boleto baixa como RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf', async () => {
    expect(boletoPdfFileName({ payerName: 'Padaria Aurora Ltda', competence: '2026-12', amount: 95000, dueDate: '2027-01-15' })).toBe(
      'PADARIA AURORA LTDA-12.2026-950,00-15.01.2027.pdf',
    );
    // Longa (mais de 30 caracteres): só as duas primeiras palavras; acentos e símbolos saem; sem competência, a parte some.
    expect(
      boletoPdfFileName({ payerName: 'José da Conceição Ñandú & Filhos Comércio de Alimentos Ltda', competence: null, amount: 123456789, dueDate: '2026-11-10' }),
    ).toBe('JOSE DA-1234567,89-10.11.2026.pdf');
    expect(boletoPdfFileName({ payerName: '"/\\\r\n<x>', competence: null, amount: 5, dueDate: '2026-11-10' })).toBe('X-0,05-10.11.2026.pdf');
    const { c, ws } = await office('Dona Nome PDF');
    expect((await remessa(c)).status).toBe(201);
    const [b] = await boletosOf(ws);
    const res = await c.get(`/boletos/${b!.id}/pdf`);
    const [cl] = await executeRows<{ name: string }>(admin(), sql`select c.name from contacts c join boletos b on b.client_id = c.id where b.id = ${b!.id}`);
    expect(res.raw.headers['content-disposition']).toBe(`attachment; filename="${cl!.name.toUpperCase()}-1000,00-10.11.2026.pdf"`);
  });
});
