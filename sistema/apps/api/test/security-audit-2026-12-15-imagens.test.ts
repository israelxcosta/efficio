// Auditoria de 15/12/2026, H1 (infra I1, API-3, pentest PT-01): logo "bomba" (poucos KB, dimensões
// absurdas) aceita em PUT /office/logo travava a API ao gerar o PDF do boleto (pdf-lib decodifica o PNG
// inteiro no event loop). Regressão: dimensões lidas do cabeçalho (PNG, JPEG, WebP) e limitadas no envio,
// animações recusadas, dados do PNG que inflam além do tamanho declarado recusados, e o PDF não embute
// uma logo já gravada que passe do limite (sai o nome).

import { deflateSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import {
  decodeImageDataUri,
  decodeSafeImageDataUri,
  IMAGE_LIMITS,
  imageSize,
  isSafeImage,
  LOGO_LIMITS,
  toDataUri,
} from '../src/lib/images';
import { buildBoletosPdf, type BoletoPdfData } from '../src/modules/boletos/boleto-pdf';
import { executeRows } from '../src/lib/sql';
import { admin, createAccount, createTestApp, registerUser, resetDb } from './helpers';
import { createClient } from './task-helpers';

// ------------------------------------------------------------------ fixtures

function crc32(buf: Uint8Array): number {
  let crc = ~0;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, 'latin1');
  data.copy(b, 8);
  b.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 8 + data.length);
  return b;
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A valid PNG (gray 8 bits, all zeros) of w×h; `raw` overrides the bytes that get compressed. */
function png(w: number, h: number, opts: { raw?: Buffer; extra?: Buffer[]; depth?: number; color?: number } = {}): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = opts.depth ?? 8;
  ihdr[9] = opts.color ?? 0;
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[opts.color ?? 0] ?? 1;
  const raw = opts.raw ?? Buffer.alloc((Math.ceil((w * channels * (opts.depth ?? 8)) / 8) + 1) * h);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), ...(opts.extra ?? []), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const uri = (type: string, bytes: Uint8Array) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

// Real files (Pillow, 120×40): baseline and progressive JPEG, lossy/lossless WebP, WebP with alpha (VP8X).
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAoAHgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDnqKKK908oKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/2Q==', 'base64');
const JPEG_PROGRESSIVE = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wgARCAAoAHgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAVAQEBAAAAAAAAAAAAAAAAAAAABP/aAAwDAQACEAMQAAABnC6QAAAAAAAAAAAAAAAAAAAAAAD/xAAUEAEAAAAAAAAAAAAAAAAAAABg/9oACAEBAAEFAhf/xAAUEQEAAAAAAAAAAAAAAAAAAABA/9oACAEDAQE/AUf/xAAUEQEAAAAAAAAAAAAAAAAAAABA/9oACAECAQE/AUf/xAAUEAEAAAAAAAAAAAAAAAAAAABg/9oACAEBAAY/Ahf/xAAUEAEAAAAAAAAAAAAAAAAAAABg/9oACAEBAAE/IRf/2gAMAwEAAgADAAAAEP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AP/EABQRAQAAAAAAAAAAAAAAAAAAAED/2gAIAQMBAT8QR//EABQRAQAAAAAAAAAAAAAAAAAAAED/2gAIAQIBAT8QR//EABQQAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQEAAT8QF//Z', 'base64');
const WEBP_LOSSY = Buffer.from('UklGRlYAAABXRUJQVlA4IEoAAABwBACdASp4ACgAPtFosFKoJiSioWgBABoJaQDWIoAACzIkSJEiRVJPtk7HgAD+7ZA//mbV2J6mf+6DLOGkw2Ca5ZFNZlAAAAAAAA==', 'base64');
const WEBP_LOSSLESS = Buffer.from('UklGRiIAAABXRUJQVlA4TBYAAAAvd8AJAAdQpWhr/wNAQvg/X4rof2oF', 'base64');
const WEBP_EXTENDED = Buffer.from('UklGRoAAAABXRUJQVlA4WAoAAAAQAAAAdwAAJwAAQUxQSBAAAAABB1DAiAgACeH/fCmi/6kVVlA4IEoAAABwBACdASp4ACgAPtFosFKoJiSioWgBABoJaQDWIoAACzIkSJEiRVJPtk7HgAD+7ZA//mbV2J6mf+6DLOGkw2Ca5ZFNZlAAAAAAAA==', 'base64');

/** The JPEG with its frame header (SOF) saying w×h — decoders allocate from it. */
function jpegOf(base: Buffer, w: number, h: number): Buffer {
  const b = Buffer.from(base);
  const sof = b.findIndex((v, i) => v === 0xff && (b[i + 1] === 0xc0 || b[i + 1] === 0xc2));
  b.writeUInt16BE(h, sof + 5);
  b.writeUInt16BE(w, sof + 7);
  return b;
}
function webpLossyOf(w: number, h: number): Buffer {
  const b = Buffer.from(WEBP_LOSSY);
  b.writeUInt16LE(w, 26);
  b.writeUInt16LE(h, 28);
  return b;
}
function webpLosslessOf(w: number, h: number): Buffer {
  const b = Buffer.from(WEBP_LOSSLESS);
  const bits = (b.readUInt32LE(21) & ~0x0fffffff) | ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  b.writeUInt32LE(bits >>> 0, 21);
  return b;
}
function webpExtendedOf(w: number, h: number, animated = false): Buffer {
  const b = Buffer.from(WEBP_EXTENDED);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  if (animated) b[20] = b[20]! | 0x02;
  return b;
}

const MAX = 500 * 1024;
const decode = (type: string, bytes: Uint8Array, limits = IMAGE_LIMITS) => decodeImageDataUri(uri(type, bytes), MAX, 'grande', limits);
const refusal = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (error) {
    return { status: (error as { statusCode?: number }).statusCode, message: (error as Error).message };
  }
};

// ------------------------------------------------------------------ unit

describe('dimensões lidas do cabeçalho', () => {
  it('PNG, JPEG (baseline e progressivo) e WebP (VP8, VP8L, VP8X) reais', () => {
    expect(imageSize('image/png', png(160, 64))).toEqual({ width: 160, height: 64 });
    expect(imageSize('image/jpeg', JPEG)).toEqual({ width: 120, height: 40 });
    expect(imageSize('image/jpeg', JPEG_PROGRESSIVE)).toEqual({ width: 120, height: 40 });
    expect(imageSize('image/webp', WEBP_LOSSY)).toEqual({ width: 120, height: 40 });
    expect(imageSize('image/webp', WEBP_LOSSLESS)).toEqual({ width: 120, height: 40 });
    expect(imageSize('image/webp', WEBP_EXTENDED)).toEqual({ width: 120, height: 40 });
  });

  it('cabeçalho truncado, sem quadro ou animado não tem tamanho (é recusado)', () => {
    expect(imageSize('image/png', png(10, 10).subarray(0, 30))).toBeNull();
    expect(imageSize('image/jpeg', JPEG.subarray(0, 20))).toBeNull();
    expect(imageSize('image/webp', WEBP_LOSSY.subarray(0, 16))).toBeNull();
    expect(imageSize('image/webp', webpExtendedOf(120, 40, true))).toBeNull();
    const actl = Buffer.alloc(8);
    expect(imageSize('image/png', png(10, 10, { extra: [chunk('acTL', actl)] }))).toBeNull();
  });
});

describe('envio: bombas de pixels recusadas com mensagem em pt-BR', () => {
  const bombs: [string, string, Buffer][] = [
    ['PNG 16000×16000 (~250 KB)', 'image/png', png(16000, 16000)],
    ['PNG 30000×1 (lado)', 'image/png', png(30000, 1)],
    ['PNG 1×30000 (lado)', 'image/png', png(1, 30000)],
    ['JPEG baseline 8000×8000', 'image/jpeg', jpegOf(JPEG, 8000, 8000)],
    ['JPEG progressivo 65535×65535', 'image/jpeg', jpegOf(JPEG_PROGRESSIVE, 65535, 65535)],
    ['WebP VP8 16000×16000', 'image/webp', webpLossyOf(16000, 16000)],
    ['WebP VP8L 16384×16384', 'image/webp', webpLosslessOf(16384, 16384)],
    ['WebP VP8X 16777216×16777216', 'image/webp', webpExtendedOf(16_777_216, 16_777_216)],
  ];
  it.each(bombs)('%s', (_label, type, bytes) => {
    expect(bytes.length).toBeLessThan(MAX);
    expect(refusal(() => decode(type, bytes))).toEqual({ status: 422, message: 'A imagem é grande demais: use no máximo 4000 × 4000 pixels.' });
  });

  it('animação (APNG, WebP animado) e cabeçalho ilegível: 422', () => {
    const apng = png(10, 10, { extra: [chunk('acTL', Buffer.alloc(8))] });
    for (const [type, bytes] of [['image/png', apng], ['image/webp', webpExtendedOf(120, 40, true)], ['image/jpeg', JPEG.subarray(0, 20)]] as const) {
      expect(refusal(() => decode(type, bytes))?.status, type).toBe(422);
    }
  });

  it('logo: no máximo 2000 px por lado (o PDF do boleto decodifica no servidor); marca-d’água e foto até 4000', () => {
    expect(refusal(() => decode('image/png', png(2000, 2000), LOGO_LIMITS))).toBeNull();
    expect(refusal(() => decode('image/png', png(2001, 10), LOGO_LIMITS))?.message).toBe('A imagem é grande demais: use no máximo 2000 × 2000 pixels.');
    expect(refusal(() => decode('image/png', png(4000, 4000)))).toBeNull();
    expect(refusal(() => decode('image/png', png(4001, 10)))?.status).toBe(422);
  });

  it('imagens normais passam: PNG, JPEG baseline e progressivo, WebP com e sem perda e com transparência', () => {
    for (const [type, bytes] of [
      ['image/png', png(160, 64)],
      ['image/png', png(300, 120, { color: 6, depth: 16 })],
      ['image/jpeg', JPEG],
      ['image/jpeg', JPEG_PROGRESSIVE],
      ['image/webp', WEBP_LOSSY],
      ['image/webp', WEBP_LOSSLESS],
      ['image/webp', WEBP_EXTENDED],
    ] as const) {
      expect(decode(type, bytes).type, type).toBe(type);
    }
  });

  it('PNG de 100×100 cujos dados inflam para 50 MB (bomba de descompressão) é recusado, e rápido', async () => {
    const bomb = png(100, 100, { raw: Buffer.alloc(50_000_000) });
    expect(bomb.length).toBeLessThan(MAX);
    // O cabeçalho é pequeno: só a checagem dos dados pega.
    expect(decode('image/png', bomb).type).toBe('image/png');
    const t = performance.now();
    expect(await isSafeImage('image/png', bomb, LOGO_LIMITS)).toBe(false);
    expect(performance.now() - t).toBeLessThan(500);
    await expect(decodeSafeImageDataUri(uri('image/png', bomb), MAX, 'grande', LOGO_LIMITS)).rejects.toMatchObject({ statusCode: 422 });
    // Uma imagem normal (inclusive entrelaçada) passa.
    expect(await isSafeImage('image/png', png(160, 64), LOGO_LIMITS)).toBe(true);
    expect(await isSafeImage('image/jpeg', JPEG, LOGO_LIMITS)).toBe(true);
  });

  it('imagem gravada acima do limite não vira data URI para o navegador (a exportação guarda como está)', () => {
    const big = png(5000, 10);
    expect(toDataUri('image/png', big)).toBeNull();
    expect(toDataUri('image/png', big, null)).toMatch(/^data:image\/png;base64,/);
    expect(toDataUri('image/png', png(160, 64))).toMatch(/^data:image\/png;base64,/);
  });
});

// ------------------------------------------------------------------ PDF

const pdfData: BoletoPdfData = {
  beneficiary: { name: 'Escritório Bomba', document: '12345678000195' },
  agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', nossoNumero: 1, documentNumber: '1',
  issueDate: '2026-10-20', dueDate: '2026-11-10', amount: 100000, discount: null, fineBps: 200, interestMonthlyBps: 100,
  payer: { name: 'Cliente', document: '12345678000195', address: 'Rua A, 1', zipCode: '01311902' },
  items: [{ description: 'Honorário', amount: 100000 }],
};
const hasImage = (pdf: Uint8Array) => /\/Subtype\s*\/Image/.test(Buffer.from(pdf).toString('latin1'));
const brandWith = (logo: { bytes: Uint8Array; type: string } | null) => ({ logo, color: '#004AAD', phone: null, email: null, instagram: null });

describe('PDF do boleto com logo já gravada acima do limite', () => {
  it.each([
    ['PNG 16000×16000', 'image/png', () => png(16000, 16000)],
    ['PNG 100×100 que infla para 50 MB', 'image/png', () => png(100, 100, { raw: Buffer.alloc(50_000_000) })],
    ['PNG 3000×3000 (acima do limite da logo)', 'image/png', () => png(3000, 3000)],
    ['JPEG 8000×8000', 'image/jpeg', () => jpegOf(JPEG, 8000, 8000)],
  ])('%s: o PDF sai rápido, sem imagem (o nome no lugar)', async (_label, type, make) => {
    const bytes = make();
    const t = performance.now();
    const pdf = await buildBoletosPdf([pdfData], brandWith({ bytes, type }));
    expect(performance.now() - t).toBeLessThan(1500);
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    expect(hasImage(pdf)).toBe(false);
  });

  it('logo normal (PNG e JPEG) continua no PDF', async () => {
    for (const logo of [{ bytes: png(160, 64), type: 'image/png' }, { bytes: JPEG, type: 'image/jpeg' }]) {
      expect(hasImage(await buildBoletosPdf([pdfData], brandWith(logo))), logo.type).toBe(true);
    }
  });
});

// ------------------------------------------------------------------ HTTP

describe('rotas: PUT /office/logo, marca-d’água e GET /boletos/:id/pdf', () => {
  let app: App;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await resetDb(app);
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(app);
  });

  it('logo-bomba (PNG 8000×8000, JPEG, WebP) recusada com 422 e nada gravado; logo normal aceita', async () => {
    const owner = await registerUser(app, 'Dona Logo');
    for (const [type, bytes] of [['image/png', png(8000, 8000)], ['image/jpeg', jpegOf(JPEG, 8000, 8000)], ['image/webp', webpLossyOf(16000, 16000)], ['image/png', png(100, 100, { raw: Buffer.alloc(50_000_000) })]] as const) {
      const res = await owner.put('/office/logo', { logo: uri(type, bytes) });
      expect(res.status, type).toBe(422);
      expect(res.body.message).toMatch(/grande demais|inválida/);
    }
    expect((await owner.get('/office/branding')).body.logo).toBeNull();
    const ok = uri('image/png', png(160, 64));
    expect((await owner.put('/office/logo', { logo: ok })).status).toBe(200);
    expect((await owner.get('/office/branding')).body.logo).toBe(ok);
    expect((await owner.put('/office/logo', { logo: uri('image/jpeg', JPEG) })).status).toBe(200);
    expect((await owner.put('/office/logo', { logo: uri('image/webp', WEBP_LOSSY) })).status).toBe(200);
  });

  it('marca-d’água do contrato: até 4000 px (folha A4 em 300 dpi passa); acima, 422', async () => {
    const owner = await registerUser(app, 'Dona Marca');
    expect((await owner.put('/office/contract-template', { watermark: uri('image/png', png(2480, 3508)) })).status).toBe(200);
    const big = await owner.put('/office/contract-template', { watermark: uri('image/png', png(5000, 5000)) });
    expect(big.status).toBe(422);
    expect(big.body.message).toBe('A imagem é grande demais: use no máximo 4000 × 4000 pixels.');
  });

  it('logo-bomba gravada direto no banco (linha antiga): GET /boletos/:id/pdf responde rápido, sem imagem; a tela não recebe a imagem', async () => {
    const owner = await registerUser(app, 'Dona PDF');
    const accountId = await createAccount(owner);
    const settings = { agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620', issuer: 'company', accountId, nextNossoNumero: 100, fineBps: 200, interestMonthlyBps: 100 };
    expect((await owner.put('/boletos/settings', settings)).status).toBe(200);
    const ws = (await owner.get('/auth/me')).body.workspace.id as string;
    const clientId = await createClient(owner);
    const [boleto] = await executeRows<{ id: string }>(
      admin(),
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status) values (${ws}, ${clientId}, 7, '2026-12-20', 10000, 'sent') returning id`,
    );
    expect((await owner.put('/office/logo', { logo: uri('image/png', png(160, 64)) })).status).toBe(200);
    const normal = await owner.get(`/boletos/${boleto!.id}/pdf`);
    expect(normal.status, normal.raw.body.slice(0, 300)).toBe(200);
    expect(hasImage(normal.raw.rawPayload)).toBe(true);

    await admin().execute(sql`update offices set logo = ${png(16000, 16000)}, logo_type = 'image/png' where workspace_id = ${ws}`);
    const t = performance.now();
    const res = await owner.get(`/boletos/${boleto!.id}/pdf`);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(res.status).toBe(200);
    expect(hasImage(res.raw.rawPayload)).toBe(false);
    expect((await owner.get('/office/branding')).body.logo).toBeNull();
  });
});
