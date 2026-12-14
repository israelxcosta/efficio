// Auditoria de segurança da API Node/Fastify — 13/12/2026 (agente security-node-api, do zero).
// Domínio: injeção (SQL, cabeçalho de e-mail, template), uploads/anexos, parsing de CSV/OFX, SSRF,
// criptografia, webhooks, tratamento de erros, limites (bodyLimit, paginação, consultas caras) e
// prototype pollution. Convenção: `FALHA:` = prova de uma falha (fica falhando até a correção);
// `OK:` = prova de uma defesa (passa).
//
// Rodar (em sistema/apps/api):
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec_node \
//     npx vitest run test/security-audit-2026-12-13-node.test.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_IMPORT_COLUMNS, clientRegistrationInputSchema, parseClientImport } from '@effinance/shared';
import type { App } from '../src/app';
import { FieldCipher } from '../src/lib/crypto/field-cipher';
import { randomToken, timingSafeEqualStr } from '../src/lib/crypto/encoding';
import { oneLine, safeReplyTo } from '../src/lib/mailer';
import { smtpTransportOptions, createSmtpMailer } from '../src/lib/mailer-smtp';
import { deliveryEmailHtml } from '../src/modules/deliveries/email';
import { deliveryMessages } from '../src/modules/deliveries/service';
import { attachmentProblem } from '../src/modules/tasks/file-check';
import { FakeDriveProvider, driveQueryValue } from '../src/modules/drive/provider';
import { bindingOf, signState, verifyState } from '../src/modules/drive/service';
import { BrasilApiCnpjProvider } from '../src/modules/clients/providers/brasilapi';
import { PublicCepProvider } from '../src/modules/cep/provider';
import { IbgeCnaeProvider } from '../src/modules/cnae/provider';
import { parseOfx } from '../src/modules/imports/ofx';
import { splitCsv } from '../src/modules/imports/csv';
import { verifySignature, hmacSha256Hex } from '../src/modules/billing/providers/signature';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, createClient, member, myTask, PDF_BASE64 } from './task-helpers';

const STATE_SECRET = 'state-secret-for-the-node-audit-0123456789';
const drive = new FakeDriveProvider();

let app: App;
let ana: Client; // proprietária do escritório A
let carla: Client; // colaboradora (viewer) do escritório A — papel mais baixo
beforeAll(async () => {
  app = await createTestApp({ drive: { provider: drive, stateSecret: STATE_SECRET, secureCookie: false } });
  await resetDb(app);
  ana = await registerUser(app, 'Ana Dona');
  carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
}, 60_000);
afterAll(async () => {
  await app.close();
});

const header = CLIENT_IMPORT_COLUMNS.map((c) => c.header);
const sheet = (...rows: Record<string, string>[]) =>
  '﻿' + [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))].map((r) => r.join(';')).join('\r\n');

/** Maior intervalo (ms) em que o event loop ficou parado enquanto `work` rodava. */
async function eventLoopStall<T>(work: () => Promise<T>): Promise<{ result: T; stallMs: number; totalMs: number }> {
  let last = performance.now();
  let stallMs = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stallMs = Math.max(stallMs, now - last);
    last = now;
  }, 5);
  const t0 = performance.now();
  try {
    const result = await work();
    return { result, stallMs: Math.round(stallMs), totalMs: Math.round(performance.now() - t0) };
  } finally {
    clearInterval(timer);
  }
}

async function taskOf(c: Client): Promise<string> {
  const res = await myTask(c, { title: 'Tarefa da auditoria' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

// ---------------------------------------------------------------------------------------------------
// 1. Parsing de CSV da importação de clientes (função nova, 13/12/2026)
// ---------------------------------------------------------------------------------------------------
describe('importação do cadastro por CSV (/clients/import*)', () => {
  it('OK: N1 (corrigido) — um cabeçalho com 150 mil colunas não trava mais a API (qualquer membro, até o Colaborador)', async () => {
    // ~152 KB (o limite do corpo é 1 MB): "CNPJ;;;;…" + 2000 linhas "x". parseClientImport percorre TODAS as
    // colunas do cabeçalho para CADA linha (columns.map → filter → sort): 2000 × 150 000 iterações síncronas.
    const content = 'CNPJ' + ';'.repeat(150_000) + '\n' + Array.from({ length: 2000 }, () => 'x').join('\n');
    const { result, stallMs, totalMs } = await eventLoopStall(() => carla.post('/clients/import/preview', { content }));
    console.info(`[N1] prévia: status ${result.status}, ${totalMs} ms no total, event loop parado por ${stallMs} ms`);
    // Uma requisição de 150 KB não pode congelar o processo (health check, login e as outras empresas param junto).
    expect(stallMs, `event loop parado por ${stallMs} ms`).toBeLessThan(1000);
  }, 180_000);

  it('OK: N1 (unidade, corrigido) — arquivo com colunas demais é recusado logo, sem custo por linha', () => {
    const run = (cols: number) => {
      const content = 'CNPJ' + ';'.repeat(cols) + '\n' + Array.from({ length: 2000 }, () => 'x').join('\n');
      const t0 = performance.now();
      expect(() => parseClientImport(content)).toThrow('A planilha tem colunas demais');
      return Math.round(performance.now() - t0);
    };
    const small = run(5_000);
    const big = run(50_000);
    console.info(`[N1] parseClientImport: 5 mil colunas ${small} ms, 50 mil colunas ${big} ms`);
    // Um parser com teto de colunas (como o splitCsv do extrato, MAX_CSV_COLUMNS = 201) não passaria de ~100 ms.
    expect(big).toBeLessThan(500);
  }, 120_000);

  it('OK: BOM, aspas abertas e linhas imensas não derrubam a prévia (422/200 com erros, nunca 500)', async () => {
    const unclosed = sheet({ CNPJ: cnpj(70_000_001) }).replace(/\r\n(.*)$/, '\r\n"$1');
    const r1 = await ana.post('/clients/import/preview', { content: unclosed });
    expect([200, 422]).toContain(r1.status);
    const longLine = '﻿CNPJ;Razão social\r\n' + cnpj(70_000_002) + ';' + 'A'.repeat(900_000);
    const r2 = await ana.post('/clients/import/preview', { content: longLine });
    expect([200, 422]).toContain(r2.status);
    const tooMany = '﻿CNPJ\r\n' + Array.from({ length: 2001 }, (_, i) => cnpj(71_000_000 + i)).join('\r\n');
    const r3 = await ana.post('/clients/import/preview', { content: tooMany });
    expect(r3.status).toBe(422);
    expect(r3.body.message).toMatch(/Máximo de 2000/);
    // Acima de 1 MB: recusado antes do parser.
    const huge = await ana.post('/clients/import/preview', { content: 'CNPJ\n' + '1'.repeat(1_100_000) });
    expect([400, 413]).toContain(huge.status);
  }, 60_000);

  it('OK: células com quebra de linha/vírgula no e-mail são recusadas pelas regras do formulário (sem cabeçalho extra no SMTP)', () => {
    for (const email of ['a@x.com\r\nBcc: vitima@evil.com', 'a@x.com, b@evil.com', 'Nome <a@x.com>', 'a@x.com\nb@y.com']) {
      expect(clientRegistrationInputSchema.safeParse({ email }).success, email).toBe(false);
      expect(clientRegistrationInputSchema.safeParse({ responsibleEmail: email }).success, email).toBe(false);
      expect(clientRegistrationInputSchema.safeParse({ extraEmails: [email] }).success, email).toBe(false);
    }
  });

  it('OK: a importação não aplica mudanças em cliente de OUTRO escritório (casamento pelo índice cego do escritório)', async () => {
    const outro = await registerUser(app, 'Outro Escritório');
    const id = await createClient(outro, { name: 'Empresa do Outro Ltda' });
    const doc = (await outro.get(`/clients/${id}`)).body.document as string;
    const res = await ana.post('/clients/import', { content: sheet({ CNPJ: doc, 'E-mail': 'roubo@evil.com' }) });
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(0);
    expect((await outro.get(`/clients/${id}`)).body.email).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------
// 2. Parsing de extratos (OFX/CSV) — ReDoS e arquivos gigantes
// ---------------------------------------------------------------------------------------------------
describe('importação de extratos (OFX/CSV)', () => {
  it('OK: OFX com "<A" repetido (3 MB) é lido em tempo linear', () => {
    const content = 'OFXHEADER:100\n<OFX>' + '<A'.repeat(1_400_000);
    const t0 = performance.now();
    parseOfx(content);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('OK: CSV com uma linha só de aspas / delimitadores (3 MB) é dividido em tempo linear e com teto de colunas', () => {
    const t0 = performance.now();
    splitCsv('"'.repeat(3_000_000), ';');
    const records = splitCsv(';'.repeat(3_000_000), ';');
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(records[0]!.length).toBeLessThanOrEqual(201);
  });

  it('OK: prévia de extrato com 3 MB maliciosos responde sem travar o event loop', async () => {
    const acc = await ana.post('/accounts', { name: 'Conta Auditoria', type: 'checking', initialBalance: 0 });
    expect(acc.status).toBe(201);
    const content = '01/10/2026;' + ',1 '.repeat(900_000);
    const { result, stallMs } = await eventLoopStall(() =>
      ana.post('/imports/preview', { content, fileName: 'x.csv', target: { kind: 'account', accountId: acc.body.id } }),
    );
    console.info(`[extrato] status ${result.status}, event loop parado por ${stallMs} ms`);
    expect(result.status).toBeLessThan(500);
    expect(stallMs).toBeLessThan(1500);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------
// 3. Uploads e anexos — tipo real × declarado, zip bomb, zip slip, executáveis
// ---------------------------------------------------------------------------------------------------
function zipWith(entries: { name: string; uncompressed: number }[]): Uint8Array {
  // ZIP mínimo: um local header por entrada + diretório central + EOCD (sem dados; tamanhos declarados).
  const parts: number[] = [];
  const central: number[] = [];
  const u16 = (a: number[], v: number) => a.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = (a: number[], v: number) => a.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  for (const e of entries) {
    const name = [...new TextEncoder().encode(e.name)];
    const offset = parts.length;
    u32(parts, 0x04034b50); u16(parts, 20); u16(parts, 0); u16(parts, 0); u16(parts, 0); u16(parts, 0);
    u32(parts, 0); u32(parts, 0); u32(parts, e.uncompressed); u16(parts, name.length); u16(parts, 0); parts.push(...name);
    u32(central, 0x02014b50); u16(central, 20); u16(central, 20); u16(central, 0); u16(central, 0); u16(central, 0); u16(central, 0);
    u32(central, 0); u32(central, 0); u32(central, e.uncompressed); u16(central, name.length); u16(central, 0); u16(central, 0);
    u16(central, 0); u16(central, 0); u32(central, 0); u32(central, offset); central.push(...name);
  }
  const cdOffset = parts.length;
  const eocd: number[] = [];
  u32(eocd, 0x06054b50); u16(eocd, 0); u16(eocd, 0); u16(eocd, entries.length); u16(eocd, entries.length);
  u32(eocd, central.length); u32(eocd, cdOffset); u16(eocd, 0);
  return new Uint8Array([...parts, ...central, ...eocd]);
}
const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64');

describe('anexos de tarefa (upload)', () => {
  it('OK: HTML/SVG/executável disfarçados de PDF/PNG/TXT são recusados pela assinatura (422)', async () => {
    const task = await taskOf(ana);
    const cases = [
      { fileName: 'boleto.pdf', contentType: 'application/pdf', content: b64('<html><script>alert(1)</script></html>') },
      { fileName: 'foto.png', contentType: 'image/png', content: b64('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>') },
      { fileName: 'nota.txt', contentType: 'text/plain', content: b64('<!doctype html><script>x</script>') },
      { fileName: 'recibo.pdf', contentType: 'application/pdf', content: b64('MZ' + '\0'.repeat(58) + '\x40\0\0\0' + 'PE\0\0') },
    ];
    for (const body of cases) {
      const res = await ana.post(`/tasks/${task}/attachments`, body);
      expect(res.status, `${body.fileName}: ${JSON.stringify(res.body)}`).toBe(422);
    }
    // Extensão que não bate com o tipo declarado.
    expect((await ana.post(`/tasks/${task}/attachments`, { fileName: 'x.html', contentType: 'application/pdf', content: PDF_BASE64 })).status).toBe(422);
    // Tipo fora da lista (HTML) nem passa no schema.
    expect((await ana.post(`/tasks/${task}/attachments`, { fileName: 'x.html', contentType: 'text/html', content: b64('<p>') })).status).toBe(400);
  });

  it('OK: zip bomb (tamanho descompactado declarado), zip slip, executável e zip dentro do zip são recusados', () => {
    expect(attachmentProblem('a.zip', 'application/zip', zipWith([{ name: 'a.txt', uncompressed: 200 * 1024 * 1024 }]))).toMatch(/expande/);
    expect(attachmentProblem('a.zip', 'application/zip', zipWith([{ name: '../../etc/cron.d/x', uncompressed: 1 }]))).toMatch(/caminho inválido/);
    expect(attachmentProblem('a.zip', 'application/zip', zipWith([{ name: 'nota.pdf.exe', uncompressed: 1 }]))).toMatch(/macros|programas/);
    expect(attachmentProblem('a.zip', 'application/zip', zipWith([{ name: 'x/dentro.zip', uncompressed: 1 }]))).toMatch(/compactado/);
    expect(attachmentProblem('a.zip', 'application/zip', zipWith([{ name: 'ok.txt', uncompressed: 10 }]))).toBeNull();
  });

  it('OK: download sempre como anexo, nosniff, CSP sandbox e nome sem quebra de cabeçalho', async () => {
    const task = await taskOf(ana);
    const up = await ana.post(`/tasks/${task}/attachments`, { fileName: 'a"b\r\nSet-Cookie: x=1.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const raw = await app.inject({ method: 'GET', url: `/api/tasks/${task}/attachments/${up.body.id}/download`, headers: { authorization: `Bearer ${ana.token}` } });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers['content-disposition']).toMatch(/^attachment; /);
    expect(String(raw.headers['content-disposition'])).not.toMatch(/[\r\n]/);
    expect(raw.headers['set-cookie']).toBeUndefined();
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.headers['content-security-policy']).toContain('sandbox');
  });

  it('OK: tamanho — anexo acima do limite do corpo recebe 413 e não chega ao parser', async () => {
    const task = await taskOf(ana);
    const res = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task}/attachments`,
      headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ fileName: 'a.pdf', contentType: 'application/pdf', content: 'A'.repeat(16 * 1024 * 1024) }),
    });
    expect(res.statusCode).toBe(413);
  });
});

// ---------------------------------------------------------------------------------------------------
// 4. E-mail: injeção de cabeçalho (SMTP), HTML e template
// ---------------------------------------------------------------------------------------------------
describe('e-mails enviados', () => {
  it('OK: assunto vira uma linha só; Reply-To com CRLF, lista ou nome é descartado', () => {
    expect(oneLine('Arquivos\r\nBcc: vitima@evil.com')).not.toMatch(/[\r\n]/);
    expect(oneLine('a b\u0000c')).toBe('a b c');
    expect(safeReplyTo('contato@escritorio.com.br\r\nBcc: x@evil.com')).toBeUndefined();
    expect(safeReplyTo('a@x.com, b@evil.com')).toBeUndefined();
    expect(safeReplyTo('"Eu" <a@x.com>')).toBeUndefined();
    expect(safeReplyTo('contato@escritorio.com.br')).toBe('contato@escritorio.com.br');
  });

  it('OK: o transporte SMTP recebe assunto limpo e não lê arquivos/URLs dos campos', async () => {
    const sent: { subject: string; replyTo?: string }[] = [];
    const mailer = await createSmtpMailer({ from: 'f@x.com', host: 'h', port: 465, secure: true, user: 'u', password: 'p' }, () => ({
      sendMail: async (m) => void sent.push(m),
    }));
    await mailer.send({ to: 'c@x.com', subject: 'Olá\r\nBcc: v@evil.com', text: 't', replyTo: 'r@x.com\nBcc: v@evil.com' });
    expect(sent[0]!.subject).not.toMatch(/[\r\n]/);
    expect(sent[0]!.replyTo).toBeUndefined();
    const options = smtpTransportOptions({ from: 'f', host: 'h', port: 587, secure: false, user: 'u', password: 'p' });
    expect(options).toMatchObject({ disableFileAccess: true, disableUrlAccess: true, requireTLS: true, tls: { rejectUnauthorized: true } });
  });

  it('OK: modelo de entrega — assunto com CRLF vira uma linha; valores com "$&" não são reinterpretados; HTML escapado', () => {
    const templates = { emailSubject: '{tarefa}\r\nBcc: v@evil.com', emailBody: 'Olá {cliente}', signature: '{escritorio}', whatsappText: '' };
    const m = deliveryMessages(templates as never, { '{tarefa}': 'DAS $& $` 10/2026', '{cliente}': '<img src=x onerror=alert(1)>', '{escritorio}': 'Efficio' });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.subject).toContain('DAS $& $` 10/2026');
    const html = deliveryEmailHtml({
      officeName: '<b>Efficio</b>',
      title: '"><script>alert(1)</script>',
      clientName: m.email,
      competence: null,
      message: m.email,
      signature: m.signature,
      pageUrl: 'https://app.efficio.com.br/d/x"onmouseover="alert(1)',
      expires: '01/01/2027',
      files: [{ id: 'f', name: '<svg onload=alert(1)>.pdf', sizeBytes: 10 }],
    });
    expect(html).not.toMatch(/<script>|<img src=x|<svg onload|"onmouseover="/);
  });

  it('OK: e-mail do cliente com CRLF/lista é recusado pela API (não chega ao SMTP)', async () => {
    const id = await createClient(ana, { name: 'Cliente E-mail Ltda' });
    for (const email of ['a@x.com\r\nBcc: v@evil.com', 'a@x.com,b@evil.com']) {
      expect((await ana.patch(`/clients/${id}/registration`, { email })).status).toBe(400);
      expect((await ana.patch(`/clients/${id}/registration`, { extraEmails: [email] })).status).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// 5. SSRF — provedores de CNPJ/CEP/CNAE, Google Drive
// ---------------------------------------------------------------------------------------------------
describe('SSRF', () => {
  it('OK: CEP, CNPJ e CNAE só aceitam dígitos (nada de "../", "@host" ou "?" na URL do provedor)', async () => {
    for (const path of ['/cep/..%2F..%2Fadmin', '/cnae/..%2F1', '/cnpj/..%2F..%2Fx', '/cep/0131010%3F', '/cep/http%3A%2F%2F169.254.169.254']) {
      const res = await ana.get(path);
      expect(res.status, path).toBe(400);
    }
    // Letras e símbolos são descartados: só os 8 dígitos chegam ao provedor (aqui o fake responde o CEP real).
    expect((await ana.get('/cep/01310100@evil.com')).body).toMatchObject({ zipCode: '01310100' });
  });

  it('OK: os provedores montam a URL só com os dígitos validados, em hosts fixos', async () => {
    const urls: string[] = [];
    const fakeFetch = (async (url: string) => {
      urls.push(String(url));
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    await new BrasilApiCnpjProvider({ fetch: fakeFetch }).lookup('11.222.333/0001-81').catch(() => null);
    await new PublicCepProvider({ fetch: fakeFetch }).lookup('01310100').catch(() => null);
    await new IbgeCnaeProvider({ fetch: fakeFetch }).lookup('6920601').catch(() => null);
    for (const u of urls) expect(new URL(u).host).toMatch(/^(brasilapi\.com\.br|viacep\.com\.br|servicodados\.ibge\.gov\.br)$/);
    expect(urls[0]).toBe('https://brasilapi.com.br/api/cnpj/v1/11222333000181');
  });

  it('OK: nome de pasta do Drive escapado na consulta (sem injeção na query do Drive)', () => {
    expect(driveQueryValue("Cliente' or name contains '")).toBe("Cliente\\' or name contains \\'");
    expect(driveQueryValue('a\\')).toBe('a\\\\');
  });
});

// ---------------------------------------------------------------------------------------------------
// 6. Criptografia
// ---------------------------------------------------------------------------------------------------
describe('criptografia', () => {
  const key = () => globalThis.crypto.getRandomValues(new Uint8Array(32));

  it('OK: AES-256-GCM com IV aleatório por operação e AAD (espaço:tabela:coluna)', async () => {
    const wsA = '11111111-1111-4111-8111-111111111111';
    const wsB = '22222222-2222-4222-8222-222222222222';
    const k = key();
    const a = await FieldCipher.create(wsA, k);
    const b = await FieldCipher.create(wsB, k);
    const c1 = (await a.encrypt('contacts', 'email', 'x@y.com'))!;
    const c2 = (await a.encrypt('contacts', 'email', 'x@y.com'))!;
    expect(c1).not.toBe(c2);
    expect(c1.split('.')[1]).not.toBe(c2.split('.')[1]);
    await expect(a.decrypt('contacts', 'phone', c1)).rejects.toThrow();
    await expect(a.decrypt('users', 'email', c1)).rejects.toThrow();
    await expect(b.decrypt('contacts', 'email', c1)).rejects.toThrow();
    // Texto cifrado adulterado (1 bit) não decifra.
    // Troca o penúltimo caractere por outro (sempre diferente do original).
    const tampered = c1.slice(0, -2) + (c1.at(-2) === 'A' ? 'B' : 'A') + c1.slice(-1);
    await expect(a.decrypt('contacts', 'email', tampered)).rejects.toThrow();
  });

  it('OK: tokens aleatórios de 256 bits (base64url) e comparação em tempo constante', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => randomToken()));
    expect(tokens.size).toBe(1000);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(timingSafeEqualStr('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStr('abc', 'abd')).toBe(false);
    expect(timingSafeEqualStr('abc', 'abcd')).toBe(false);
  });

  it('OK: state do OAuth do Drive — HMAC, validade, adulteração e vínculo ao navegador', async () => {
    const ws = '11111111-1111-4111-8111-111111111111';
    const user = '22222222-2222-4222-8222-222222222222';
    const binding = await bindingOf('segredo-do-navegador');
    const state = await signState(STATE_SECRET, ws, user, binding);
    expect(await verifyState(STATE_SECRET, state)).toMatchObject({ workspaceId: ws, userId: user, binding });
    // Outra chave, outro espaço, MAC truncado, expirado.
    expect(await verifyState('outra-chave', state)).toBeNull();
    expect(await verifyState(STATE_SECRET, state.replace(ws, '33333333-3333-4333-8333-333333333333'))).toBeNull();
    expect(await verifyState(STATE_SECRET, state.slice(0, -3))).toBeNull();
    expect(await verifyState(STATE_SECRET, state, Date.now() + 11 * 60_000)).toBeNull();
  });

  it('OK: callback do Drive — redireciona sempre para o APP_URL (sem open redirect) e recusa state de outro navegador', async () => {
    const connect = await ana.post('/drive/google/connect');
    expect(connect.status).toBe(200);
    const state = new URL(connect.body.url).searchParams.get('state')!;
    // Sem o cookie do navegador que pediu: recusado, e o destino é o APP_URL, nunca um parâmetro.
    const res = await app.inject({
      method: 'GET',
      url: `/api/public/drive/google/callback?code=abc&state=${encodeURIComponent(state)}&redirect=https://evil.com&next=//evil.com`,
    });
    expect(res.statusCode).toBe(302);
    const location = String(res.headers.location);
    expect(location).toMatch(/drive=erro$/);
    expect(new URL(location).host).toBe(new URL(app.platform.appUrl).host);
    const [row] = (await admin().execute(sql`select count(*)::int as n from drive_connections`)) as unknown as { n: number }[];
    expect(row!.n).toBe(0);
  });

  it('OK: assinatura do webhook do Mercado Pago — HMAC em tempo constante, janela de 5 min', async () => {
    const secret = 's3cr3t';
    const ts = String(Math.floor(Date.now() / 1000));
    const v1 = await hmacSha256Hex(secret, `id:123;request-id:r1;ts:${ts};`);
    expect(await verifySignature({ header: `ts=${ts},v1=${v1}`, requestId: 'r1', dataId: '123', secret })).toBe(true);
    expect(await verifySignature({ header: `ts=${ts},v1=${v1}`, requestId: 'r1', dataId: '124', secret })).toBe(false);
    const old = String(Math.floor(Date.now() / 1000) - 600);
    const v1old = await hmacSha256Hex(secret, `id:123;request-id:r1;ts:${old};`);
    expect(await verifySignature({ header: `ts=${old},v1=${v1old}`, requestId: 'r1', dataId: '123', secret })).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------
// 7. Webhooks
// ---------------------------------------------------------------------------------------------------
describe('webhooks', () => {
  it('OK: webhook de cobrança desativado (404) e webhook do Open Finance com segredo errado não é aceito', async () => {
    const billing = await app.inject({ method: 'POST', url: '/api/billing/webhooks/mercadopago', payload: { type: 'payment', data: { id: '1' } } });
    expect(billing.statusCode).toBe(404);
    const of = await app.inject({ method: 'POST', url: '/api/open-finance/webhooks/fake/segredo-errado', payload: { event: 'item/updated', itemId: 'x' } });
    expect([401, 404]).toContain(of.statusCode);
    const big = await app.inject({
      method: 'POST',
      url: '/api/open-finance/webhooks/fake/segredo-errado',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    });
    expect(big.statusCode).toBe(413);
  });
});

// ---------------------------------------------------------------------------------------------------
// 8. Tratamento de erros, limites e prototype pollution
// ---------------------------------------------------------------------------------------------------
describe('erros, limites e prototype pollution', () => {
  it('OK: JSON inválido e corpo grande recebem mensagens genéricas (sem FST_ERR, stack ou versão)', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/accounts', headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'application/json' }, payload: '{"name":' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toMatch(/FST_|at .*\.js|Unexpected|SyntaxError/);
    const big = await app.inject({
      method: 'POST',
      url: '/api/accounts',
      headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'x'.repeat(1_100_000) }),
    });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: 'payload_too_large', message: 'O conteúdo enviado é grande demais.' });
  });

  it('OK: __proto__ / constructor.prototype no JSON são recusados e não poluem Object.prototype', async () => {
    for (const payload of ['{"name":"x","__proto__":{"polluted":true}}', '{"name":"x","constructor":{"prototype":{"polluted":true}}}']) {
      const res = await app.inject({ method: 'POST', url: '/api/accounts', headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'application/json' }, payload });
      expect(res.statusCode, payload).toBe(400);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('OK: paginação com teto (pageSize > 200 é recusado) e relatório com teto de períodos', async () => {
    expect((await ana.get('/transactions?pageSize=100000')).status).toBe(400);
    const r = await ana.get('/reports/categories?from=1900-01-01&to=2199-12-31&granularity=day');
    expect([400, 422]).toContain(r.status);
  });

  it('OK: SQL — busca com curingas e aspas é tratada como texto (sem injeção nem 500)', async () => {
    for (const q of ["%' or 1=1 --", '\\', '_%_', "'; drop table users; --"]) {
      const res = await ana.get(`/search?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBeLessThan(500);
    }
    const [row] = (await admin().execute(sql`select count(*)::int as n from users`)) as unknown as { n: number }[];
    expect(row!.n).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------------
// 9. Importação do cadastro — mensagens de erro e custo da prévia/importação
// ---------------------------------------------------------------------------------------------------
describe('importação do cadastro — erros e custo', () => {
  it('OK: N2 (corrigido) — /clients/import não devolve mais a mensagem crua do banco (SQL, nomes de colunas e parâmetros)', async () => {
    const id = await createClient(ana, { name: 'Vazamento Ltda', taxRegime: 'presumed_profit' });
    const doc = (await ana.get(`/clients/${id}`)).body.document as string;
    // Um NUL numa coluna em texto claro (razão social): o PATCH do formulário responde 400 genérico, mas a
    // importação captura o erro e devolve `error.message` do Drizzle em `failed[].error`.
    const res = await carla.post('/clients/import', { content: sheet({ CNPJ: doc, 'Razão social': 'A\u0000B' }) });
    expect(res.status).toBe(200);
    const message = String(res.body.failed?.[0]?.error ?? '');
    console.info(`[N2] failed[0].error = ${JSON.stringify(message).slice(0, 300)}`);
    expect(message).not.toMatch(/Failed query|update "contacts"|params:|workspace_id/);
  });

  it('OK: a mesma entrada pelo formulário recebe 400 genérico (sem SQL)', async () => {
    const id = await createClient(ana, { name: 'Formulario Ltda', taxRegime: 'presumed_profit' });
    const res = await ana.patch(`/clients/${id}/registration`, { name: 'A\u0000B' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/Failed query|contacts|params/);
  });

  it('OK: custo da prévia/importação é linear e moderado (60 empresas: prévia < 3 s, importação < 15 s)', async () => {
    const w = await registerUser(app, 'Escritório Grande');
    const docs: string[] = [];
    for (let i = 0; i < 60; i += 10) {
      const ids = await Promise.all(Array.from({ length: 10 }, (_, j) => createClient(w, { name: `Empresa ${i + j} Ltda`, taxRegime: 'presumed_profit' })));
      for (const id of ids) docs.push((await w.get(`/clients/${id}`)).body.document);
    }
    const content = sheet(...docs.map((d, i) => ({ CNPJ: d, 'E-mail': `e${i}@x.com`, 'Certificado digital': '25/12/2027' })));
    let t0 = performance.now();
    const preview = await w.post('/clients/import/preview', { content });
    const previewMs = Math.round(performance.now() - t0);
    t0 = performance.now();
    const done = await w.post('/clients/import', { content });
    const importMs = Math.round(performance.now() - t0);
    console.info(`[custo] prévia 60 empresas ${previewMs} ms; importação ${importMs} ms`);
    expect(preview.status).toBe(200);
    expect(done.body.updated).toBe(60);
    expect(previewMs).toBeLessThan(3000);
    expect(importMs).toBeLessThan(15000);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------
// 10. Triagem SAST — regexes apontadas como regex_dos (semgrep-registry) medidas com entrada maliciosa
// ---------------------------------------------------------------------------------------------------
describe('triagem SAST: regex_dos', () => {
  const timed = (fn: () => unknown) => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  };
  it('OK: as regexes de env.ts, signature.ts, brasilapi.ts, values.ts e onboarding.ts são lineares (100 mil caracteres < 200 ms)', async () => {
    const { masterKeyProblem } = await import('../src/env');
    const { signatureManifest } = await import('../src/modules/billing/providers/signature');
    const { titleCase } = await import('../src/modules/clients/providers/brasilapi');
    const { parseAmount } = await import('../src/modules/imports/values');
    const { onboardingLinkInputSchema } = await import('@effinance/shared');
    const evil = 'a'.repeat(100_000) + '!';
    const cases: [string, () => unknown][] = [
      ['env.ts:39 masterKeyProblem', () => masterKeyProblem('A'.repeat(100_000) + '!', false)],
      // env.ts:209/212/217 (variáveis de ambiente, não entrada de usuário): as mesmas expressões.
      ['env.ts:209', () => /^[A-Za-z0-9_-]{32,200}$/.test('a'.repeat(100_000) + '!')],
      ['env.ts:212', () => /^https?:\/\/[^/\s?#]+(\/[^\s?#]*)?$/.test('http://' + 'a'.repeat(50_000) + '/' + 'b'.repeat(50_000) + ' ')],
      ['env.ts:217', () => /dev-?only|change-?me|replace-?me|example|placeholder|secret-of-32/i.test('dev-'.repeat(25_000))],
      ['signature.ts:22', () => signatureManifest(evil, 'r', '1')],
      ['brasilapi.ts:55', () => titleCase(('da ' + 'x'.repeat(50) + ' ').repeat(2_000))],
      ['values.ts:14', () => parseAmount('R$'.repeat(50_000) + '(' + '1'.repeat(1000))],
      ['onboarding.ts:339', () => onboardingLinkInputSchema.safeParse({ channel: 'whatsapp', to: '9'.repeat(200) })],
    ];
    for (const [label, fn] of cases) {
      const ms = timed(fn);
      expect(ms, `${label}: ${Math.round(ms)} ms`).toBeLessThan(200);
    }
    expect(evil.length).toBeGreaterThan(0);
  });
});
