/**
 * Boleto Bradesco em PDF (empresa emite): Recibo do Pagador (ou a fatura do escritório) + Ficha de
 * Compensação, conforme o "Modelo para Boleto de Cobrança" do manual CNAB 400. Código de barras em 2 de
 * 5 intercalado com 103 mm × 13 mm, alinhado à margem esquerda da ficha (10 mm) e com o meio a 12 mm do
 * fim da folha (A4); a zona de silêncio (10 módulos ≈ 2,5 mm) fica livre dos dois lados.
 * pdf-lib is pure JS (no Node-only imports): the demo can run this module in the browser.
 */
import { formatBRL, formatDateBR, formatDocument, type ISODate } from '@effinance/shared';
import { PDFDocument, StandardFonts, rgb, setCharacterSpacing, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
import { isSafeImage, LOGO_LIMITS } from '../../lib/images';
import { barcodeDigits, bradescoAgencyDv, digitableLine, interleaved2of5, printedNossoNumero } from './boleto-barcode';
import { dailyInterest } from './cnab400-bradesco';

export interface BoletoPdfData {
  beneficiary: { name: string; document: string; address?: string | null };
  agency: string;
  agencyDv?: string | null;
  account: string;
  accountDv: string;
  carteira: string;
  nossoNumero: number;
  documentNumber: string;
  issueDate: ISODate;
  dueDate: ISODate;
  amount: number; // cents (valor do documento)
  discount?: { amount: number; until: ISODate } | null;
  fineBps: number; // 200 = 2,00%
  interestMonthlyBps: number; // 100 = 1,00% ao mês
  species?: string; // DS
  payer: { name: string; document: string; address: string; zipCode: string; city?: string | null; state?: string | null };
  items: { description: string; amount: number }[];
  reference?: string | null; // "REF 12/2026"
  /** The client's overdue receivables outside this boleto, by competence "MM/AAAA" (owner, 18/12/2026). */
  pending?: { competence: string; amount: number }[] | null;
}

const MM = 72 / 25.4;
const PAGE_W = 210 * MM;
const PAGE_H = 297 * MM;
const LEFT = 10 * MM;
const WIDTH = PAGE_W - 2 * LEFT;
const RIGHT = LEFT + WIDTH;
const RIGHT_COL = 46 * MM;
const INK = rgb(0, 0, 0);
const LOCAL = 'Pagável preferencialmente na Rede Bradesco ou no Bradesco Expresso';

/** Only what the standard PDF fonts (WinAnsi) can draw. */
function safe(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF–—‘’“”•€]/g, '');
}

function fit(text: string, font: PDFFont, size: number, max: number): string {
  let t = safe(text);
  if (font.widthOfTextAtSize(t, size) <= max) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** Breaks a text into lines no wider than `max` (a word longer than the line is cut with "…"). */
function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of safe(text).split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (!line || font.widthOfTextAtSize(next, size) <= max) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => fit(l, font, size, max));
}

const pct = (bps: number) => (bps / 100).toFixed(2).replace('.', ',');

export function boletoInstructions(d: Pick<BoletoPdfData, 'amount' | 'fineBps' | 'interestMonthlyBps' | 'discount'>): string[] {
  const lines: string[] = [];
  if (d.discount && d.discount.amount > 0) lines.push(`Até ${formatDateBR(d.discount.until)}, conceder desconto de ${formatBRL(d.discount.amount)}.`);
  const perDay = dailyInterest(d.amount, d.interestMonthlyBps); // the same value the remessa sends
  const after: string[] = [];
  if (d.fineBps > 0) after.push(`multa de ${pct(d.fineBps)}%`);
  if (d.interestMonthlyBps > 0) after.push(`juros de ${pct(d.interestMonthlyBps)}% ao mês (${formatBRL(perDay)} por dia)`);
  if (after.length) lines.push(`Após o vencimento, cobrar ${after.join(' e ')}.`);
  return lines;
}

interface Ctx {
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
  brand?: { color: RGB; tint: RGB; rule: RGB; logo: PDFImage | null; phone: string | null; email: string | null; instagram: string | null };
}

/**
 * The office's own invoice ("Fatura de serviços") printed above the Ficha de Compensação, in place of
 * the plain Recibo do Pagador: logo, client, invoice data, services, observations and a contacts footer.
 * It still carries what the manual asks of the recibo (vencimento, valor, nosso número, carteira,
 * agência/código do beneficiário). The remessa does not change.
 */
export interface BoletoBrand {
  /** PNG or JPEG bytes (the logo saved in Parâmetros); other formats print the name instead. */
  logo?: { bytes: Uint8Array; type: string } | null;
  /** Brand colour as #RRGGBB (default navy). */
  color?: string | null;
  phone?: string | null;
  email?: string | null;
  /** Instagram handle, with or without @. */
  instagram?: string | null;
}

// --- Ficha de Compensação (bank model: black on white, thin rules, small labels) ------------------

const RULE = 0.5;
const LABEL = 5.8;
const SHADE = rgb(0.94, 0.94, 0.94); // Vencimento and Valor do Documento, as banks print them

/** A labelled cell: thin border, small label at the top-left, value below (right-aligned when asked). */
function cell(c: Ctx, x: number, top: number, w: number, h: number, label: string, value = '', opts: { align?: 'right'; bold?: boolean; size?: number; shade?: boolean } = {}) {
  c.page.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: INK, borderWidth: RULE, color: opts.shade ? SHADE : undefined });
  c.page.drawText(safe(label), { x: x + 2.5, y: top - 6.8, size: LABEL, font: c.font, color: INK });
  if (!value) return;
  const size = opts.size ?? 8.8;
  const font = opts.bold ? c.bold : c.font;
  const text = fit(value, font, size, w - 7);
  const tx = opts.align === 'right' ? x + w - 3.5 - font.widthOfTextAtSize(text, size) : x + 3.5;
  c.page.drawText(text, { x: tx, y: top - h + 4.6, size, font, color: INK });
}

function bankHeader(c: Ctx, top: number, right: string) {
  const h = 24;
  c.page.drawText('Bradesco', { x: LEFT, y: top - 17, size: 15, font: c.bold, color: INK });
  const codeX = LEFT + 92;
  c.page.drawLine({ start: { x: codeX - 7, y: top - 22 }, end: { x: codeX - 7, y: top - 3 }, thickness: 1.4, color: INK });
  c.page.drawText('237-2', { x: codeX, y: top - 17, size: 15, font: c.bold, color: INK });
  const codeEnd = codeX + c.bold.widthOfTextAtSize('237-2', 15) + 7;
  c.page.drawLine({ start: { x: codeEnd, y: top - 22 }, end: { x: codeEnd, y: top - 3 }, thickness: 1.4, color: INK });
  const text = safe(right);
  c.page.drawText(text, { x: RIGHT - c.bold.widthOfTextAtSize(text, 10.5), y: top - 16, size: 10.5, font: c.bold, color: INK });
  c.page.drawLine({ start: { x: LEFT, y: top - h }, end: { x: RIGHT, y: top - h }, thickness: 1.4, color: INK });
  return top - h;
}

/** Interleaved 2 of 5, 103 mm × 13 mm, left edge on the ficha's left edge, middle 12 mm from the end of the sheet. */
function drawBarcode(c: Ctx, digits: string, middle = 12 * MM) {
  const pattern = interleaved2of5(digits);
  const units = [...pattern].reduce((s, e) => s + (e === 'w' ? 3 : 1), 0);
  const narrow = (103 * MM) / units;
  const height = 13 * MM;
  const y = middle - height / 2;
  let x = LEFT;
  [...pattern].forEach((e, i) => {
    const w = e === 'w' ? narrow * 3 : narrow;
    if (i % 2 === 0) c.page.drawRectangle({ x, y, width: w, height, color: INK });
    x += w;
  });
}

const agencyCode = (d: BoletoPdfData) =>
  `${d.agency.padStart(4, '0')}-${d.agencyDv?.trim() || bradescoAgencyDv(d.agency)} / ${d.account.padStart(7, '0')}-${d.accountDv}`;

const carteiraOf = (d: BoletoPdfData) => d.carteira.padStart(2, '0').slice(-2);
const payerLine = (d: BoletoPdfData) => `${d.payer.name} — ${formatDocument(d.payer.document)}`;
const payerAddress = (d: BoletoPdfData) => {
  const cep = d.payer.zipCode.replace(/\D/g, '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
  const city = [d.payer.city, d.payer.state].filter(Boolean).join('/');
  return [d.payer.address, city, `CEP ${cep}`].filter(Boolean).join(' — ');
};

/** Builds the PDF (one A4 page per boleto). */
export async function buildBoletosPdf(boletos: BoletoPdfData[], brand?: BoletoBrand | null): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Boleto Bradesco');
  doc.setProducer('Efficio');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let brandCtx: Ctx['brand'];
  if (brand) {
    let logo: PDFImage | null = null;
    // pdf-lib decodes the PNG on the event loop with no size limit: a logo past the upload limits (saved
    // before them, or written straight to the table) prints the name instead (security audit 15/12, H1).
    const safe = brand.logo ? await isSafeImage(brand.logo.type, brand.logo.bytes, LOGO_LIMITS) : false;
    try {
      if (safe && brand.logo?.type === 'image/png') logo = await doc.embedPng(brand.logo.bytes);
      else if (safe && brand.logo?.type === 'image/jpeg') logo = await doc.embedJpg(brand.logo.bytes);
    } catch {
      logo = null; // a damaged image prints the name instead
    }
    const color = hexColor(brand.color) ?? NAVY;
    brandCtx = { color, tint: mix(color, 0.06), rule: mix(color, 0.22), logo, phone: brand.phone?.trim() || null, email: brand.email?.trim() || null, instagram: instagramHandle(brand.instagram) };
  }
  for (const d of boletos) drawBoleto({ page: doc.addPage([PAGE_W, PAGE_H]), font, bold, brand: brandCtx }, d);
  return doc.save();
}

/** "efficio.contabilidade", "@efficio.contabilidade" or a profile URL → "@efficio.contabilidade". */
export function instagramHandle(v: string | null | undefined): string | null {
  const h = (v ?? '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(h) ? `@${h}` : null;
}

/** The Ficha de Compensação ends just above the barcode (its middle 12 mm from the end of the sheet). */
const FICHA_H = 24 + 4 * 22 + 4 * 24 + 30 + 14;
const FICHA_TOP = 27 * MM + FICHA_H;
const CUT_Y = FICHA_TOP + 8 * MM;
const ICON_CUT =
  'M9.64 7.64c.23-.5.36-1.05.36-1.64 0-2.21-1.79-4-4-4S2 3.79 2 6s1.79 4 4 4c.59 0 1.14-.13 1.64-.36L10 12l-2.36 2.36C7.14 14.13 6.59 14 6 14c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4c0-.59-.13-1.14-.36-1.64L12 14l7 7h3v-1L9.64 7.64zM6 8c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm0 12c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm6-7.5c-.28 0-.5-.22-.5-.5s.22-.5.5-.5.5.22.5.5-.22.5-.5.5zM19 3l-6 6 2 2 7-7V3h-3z';

const NAVY = rgb(0x15 / 255, 0x2b / 255, 0x61 / 255);
function hexColor(v: string | null | undefined): RGB | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(v?.trim() ?? '');
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}
/** The colour at `amount` (0–1) over white: a flat tint that prints as a light grey in black and white. */
const mix = (c: RGB, amount: number) => rgb(1 - amount * (1 - c.red), 1 - amount * (1 - c.green), 1 - amount * (1 - c.blue));

/** (19) 99685-9637 / (19) 3456-7890 */
export function formatPhone(v: string): string {
  const d = v.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return v.trim();
}

/** "REF 12/2026" or "12/2026" → "12/2026". */
const competenceOf = (reference: string | null | undefined) => /(\d{2}\/\d{4})/.exec(reference ?? '')?.[1] ?? null;

// --- Office invoice (top part) ----------------------------------------------------------------------

const TEXT = rgb(0.09, 0.11, 0.15); // near-black: softer than pure black, still solid on any printer
const MUTED = rgb(0.4, 0.43, 0.49);
const HAIRLINE = rgb(0.84, 0.86, 0.89);
const WHITE = rgb(1, 1, 1);
// WhatsApp glyph: Simple Icons (CC0); envelope: Material Icons "mail_outline" (Apache 2.0). 24 × 24 viewBox.
const ICON_WHATSAPP =
  'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z';
const ICON_INSTAGRAM_FRAME = 'M7 2.5h10a4.5 4.5 0 0 1 4.5 4.5v10a4.5 4.5 0 0 1-4.5 4.5H7A4.5 4.5 0 0 1 2.5 17V7A4.5 4.5 0 0 1 7 2.5z';
const ICON_MAIL =
  'M22 6c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6zm-2 0l-8 5-8-5h16zm0 12H4V8l8 5 8-5v10z';

// --- Shared invoice primitives (design options) -------------------------------------------------

/** Rounded rectangle via an SVG path with arcs (pdf-lib 1.17 has no borderRadius). x, y = bottom-left. */
function roundRect(
  c: Ctx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | [number, number, number, number],
  o: { color?: RGB; borderColor?: RGB; borderWidth?: number },
) {
  const clamp = (v: number) => Math.max(0, Math.min(v, w / 2, h / 2));
  const [tl, tr, br, bl] = Array.isArray(r) ? [clamp(r[0]), clamp(r[1]), clamp(r[2]), clamp(r[3])] : [clamp(r), clamp(r), clamp(r), clamp(r)];
  const arc = (rad: number, ex: number, ey: number) => (rad > 0 ? `A ${rad} ${rad} 0 0 1 ${ex} ${ey}` : `L ${ex} ${ey}`);
  const p = [
    `M ${tl} 0`,
    `H ${w - tr}`,
    arc(tr, w, tr),
    `V ${h - br}`,
    arc(br, w - br, h),
    `H ${bl}`,
    arc(bl, 0, h - bl),
    `V ${tl}`,
    arc(tl, tl, 0),
    'Z',
  ].join(' ');
  c.page.drawSvgPath(p, { x, y: y + h, color: o.color, borderColor: o.borderColor, borderWidth: o.borderWidth });
}

/** Field label: the body face a step smaller, sentence case, untracked. */
function label(c: Ctx, text: string, x: number, y: number, color: RGB, align?: 'right' | 'center', size = 7.5) {
  const t = safe(text);
  const w = c.font.widthOfTextAtSize(t, size);
  const tx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  c.page.drawText(t, { x: tx, y, size, font: c.font, color });
  return w;
}

/** Section head: bold, brand colour, sentence case. */
function section(c: Ctx, text: string, x: number, y: number, color: RGB, align?: 'right') {
  const t = safe(text);
  const size = 8.5;
  const w = c.bold.widthOfTextAtSize(t, size);
  c.page.drawText(t, { x: align === 'right' ? x - w : x, y, size, font: c.bold, color });
  return w;
}

function textRight(c: Ctx, text: string, right: number, y: number, size: number, font: PDFFont, color: RGB) {
  const t = safe(text);
  c.page.drawText(t, { x: right - font.widthOfTextAtSize(t, size), y, size, font, color });
}

const hline = (c: Ctx, y: number, color: RGB, thickness: number, x0 = LEFT, x1 = RIGHT) =>
  c.page.drawLine({ start: { x: x0, y }, end: { x: x1, y }, thickness, color });

/** Logo (or the name) at the top-left; returns its height. */
function drawLogo(c: Ctx, d: BoletoPdfData, top: number, h = 13 * MM) {
  const b = c.brand!;
  if (b.logo) {
    const w = Math.min((b.logo.width / b.logo.height) * h, 70 * MM);
    c.page.drawImage(b.logo, { x: LEFT, y: top - h, width: w, height: (w / b.logo.width) * b.logo.height });
  } else {
    c.page.drawText(fit(d.beneficiary.name, c.bold, 15, 95 * MM), { x: LEFT, y: top - 9 * MM, size: 15, font: c.bold, color: b.color });
  }
  return h;
}

/** Client block ("Faturado para"); returns its height measured from the label baseline. */
function drawClient(c: Ctx, d: BoletoPdfData, x: number, top: number, w: number) {
  const b = c.brand!;
  section(c, 'Faturado para', x, top, b.color);
  c.page.drawText(fit(d.payer.name, c.bold, 12, w), { x, y: top - 17, size: 12, font: c.bold, color: TEXT });
  const doc = formatDocument(d.payer.document);
  c.page.drawText(safe(`${doc.length > 14 ? 'CNPJ' : 'CPF'} ${doc}`), { x, y: top - 30.5, size: 8.8, font: c.font, color: MUTED });
  c.page.drawText(fit(payerAddress(d), c.font, 8.8, w), { x, y: top - 42.5, size: 8.8, font: c.font, color: MUTED });
  return 42.5;
}

/** Services table with total; `strip` puts the column heads in a rounded tint strip. Returns the height used. */
function drawServices(c: Ctx, d: BoletoPdfData, top: number, rowH: number, totalX: number, strip = false) {
  const b = c.brand!;
  const start = top;
  const items = d.items.slice(0, 10);
  if (strip) {
    const h = SERVICES_HEAD_STRIP;
    roundRect(c, LEFT, top - h, WIDTH, h, 2.4 * MM, { color: b.tint });
    const y = top - h / 2 - 3;
    const pad = 3.6 * MM;
    section(c, 'Descrição dos serviços', LEFT + pad, y, b.color);
    section(c, 'Valor', RIGHT - pad, y, b.color, 'right');
    top -= h;
  } else {
    section(c, 'Descrição dos serviços', LEFT, top, b.color);
    section(c, 'Valor', RIGHT, top, b.color, 'right');
    top -= 6;
    hline(c, top, TEXT, 0.8);
  }
  const inset = strip ? 3.6 * MM : 0;
  items.forEach((it, i) => {
    const y = top - rowH / 2 - 3.4;
    c.page.drawText(fit(it.description, c.font, 10, totalX - LEFT - 6 * MM), { x: LEFT + inset, y, size: 10, font: c.font, color: TEXT });
    textRight(c, formatBRL(it.amount), RIGHT - inset, y, 10, c.font, TEXT);
    top -= rowH;
    if (i < items.length - 1) hline(c, top, HAIRLINE, 0.5);
  });
  hline(c, top, TEXT, 0.8, totalX, RIGHT);
  c.page.drawText('Total', { x: totalX + inset, y: top - 17.5, size: 10, font: c.bold, color: TEXT });
  textRight(c, formatBRL(d.amount), RIGHT - inset, top - 18, 13, c.bold, TEXT);
  top -= 25;
  return start - top;
}
const SERVICES_HEAD_STRIP = 7.5 * MM;
const SERVICES_FIXED = 6 + 25;

function notesOf(c: Ctx, d: BoletoPdfData) {
  const comp = competenceOf(d.reference);
  const notes = [...(comp ? [`Fatura referente aos serviços contábeis de ${comp}.`] : []), ...boletoInstructions(d)];
  return notes.flatMap((n) => wrap(n, c.font, 8.8, WIDTH));
}
const notesHeight = (lines: string[]) => (lines.length ? 15 + (lines.length - 1) * 12.5 : 0);

function drawNotes(c: Ctx, lines: string[], top: number) {
  if (!lines.length) return;
  section(c, 'Observações', LEFT, top, c.brand!.color);
  top -= 15;
  for (const n of lines) {
    c.page.drawText(n, { x: LEFT, y: top, size: 8.8, font: c.font, color: TEXT });
    top -= 12.5;
  }
}

// "Boletos em aberto" (owner, 18/12/2026): a light red rounded box like the services strip, all text inside.
const PENDING_FILL = rgb(0.992, 0.925, 0.925);
const PENDING_INK = rgb(0.71, 0.14, 0.11);
const PENDING_PAD = 3.6 * MM;

type PendingLine = { text: string; strong: boolean };
function pendingLines(c: Ctx, d: BoletoPdfData): PendingLine[] {
  const list = (d.pending ?? []).filter((p) => p.amount > 0);
  if (!list.length) return [];
  const inner = WIDTH - 2 * PENDING_PAD;
  const values = list.map((p) => `${p.competence} \u2013 ${formatBRL(p.amount)}`).join('  |  ');
  const plain = (t: string) => wrap(t, c.font, 8.8, inner).map((text) => ({ text, strong: false }));
  return [
    ...plain('Constam em nosso sistema os seguintes valores pendentes:'),
    ...wrap(values, c.bold, 8.8, inner).map((text) => ({ text, strong: true })),
    ...plain('Entre em contato com nosso departamento financeiro para regularizar as pendências e evitar a suspensão dos serviços.'),
  ];
}
const pendingHeight = (lines: PendingLine[]) => (lines.length ? PENDING_PAD + 15 + (lines.length - 1) * 12.5 + PENDING_PAD + 3 : 0);

function drawPending(c: Ctx, lines: PendingLine[], top: number) {
  if (!lines.length) return;
  const h = pendingHeight(lines);
  roundRect(c, LEFT, top - h, WIDTH, h, 2.4 * MM, { color: PENDING_FILL });
  let y = top - PENDING_PAD - 8;
  section(c, 'Boletos em aberto', LEFT + PENDING_PAD, y, PENDING_INK);
  y -= 15;
  for (const n of lines) {
    c.page.drawText(n.text, { x: LEFT + PENDING_PAD, y, size: 8.8, font: n.strong ? c.bold : c.font, color: n.strong ? PENDING_INK : TEXT });
    y -= 12.5;
  }
}

/**
 * Vertical rhythm: fixed blocks, `n` service rows and gaps. Rows grow from 15 to `maxRow` pt first,
 * then the gaps share what is left (each up to `maxGap`); a long invoice squeezes rows then gaps.
 */
function rhythm(avail: number, fixed: number, n: number, base: number[], maxRow: number, maxGap: number) {
  const baseSum = base.reduce((s, g) => s + g, 0);
  const rowH = Math.max(13, Math.min(maxRow, (avail - fixed - baseSum) / Math.max(1, n)));
  const spare = avail - fixed - baseSum - rowH * n;
  const live = base.filter((g) => g > 0).length || 1;
  const extra = spare > 0 ? Math.min(maxGap, spare / live) : 0;
  const squeeze = spare < 0 ? Math.max(0.3, (avail - fixed - rowH * n) / baseSum) : 1;
  return { rowH, gaps: base.map((g) => (g ? g * squeeze + extra : 0)) };
}

type ContactIcon = 'whatsapp' | 'mail' | 'instagram';
function contactsOf(c: Ctx, size: number, icon: number) {
  const b = c.brand!;
  return [
    ...(b.phone ? [{ icon: 'whatsapp' as ContactIcon, text: formatPhone(b.phone) }] : []),
    ...(b.email ? [{ icon: 'mail' as ContactIcon, text: b.email }] : []),
    ...(b.instagram ? [{ icon: 'instagram' as ContactIcon, text: b.instagram }] : []),
  ].map((k) => ({ ...k, text: safe(k.text), w: icon + 5 + c.font.widthOfTextAtSize(safe(k.text), size) }));
}

function drawContactIcon(c: Ctx, kind: ContactIcon, x: number, mid: number, icon: number, color: RGB) {
  const s = icon / 24;
  const iy = mid + icon / 2;
  if (kind === 'whatsapp') c.page.drawSvgPath(ICON_WHATSAPP, { x, y: iy, scale: s, color });
  else if (kind === 'mail') c.page.drawSvgPath(ICON_MAIL, { x, y: iy, scale: s, color });
  else {
    c.page.drawSvgPath(ICON_INSTAGRAM_FRAME, { x, y: iy, scale: s, borderColor: color, borderWidth: 1.1 });
    c.page.drawCircle({ x: x + 12 * s, y: iy - 12 * s, size: 4.8 * s, borderColor: color, borderWidth: 1.1 });
    c.page.drawCircle({ x: x + 17.6 * s, y: iy - 6.4 * s, size: 1.5 * s, color });
  }
}

/** Contacts centred on `mid` across the content width. */
function drawContacts(c: Ctx, mid: number, color: RGB, x0 = LEFT, w = WIDTH) {
  const ICON = 11;
  const size = 9;
  const items = contactsOf(c, size, ICON);
  const spacing = 10 * MM;
  const total = items.reduce((s, k) => s + k.w, 0) + spacing * Math.max(0, items.length - 1);
  let cx = x0 + (w - total) / 2;
  for (const k of items) {
    drawContactIcon(c, k.icon, cx, mid, ICON, color);
    c.page.drawText(k.text, { x: cx + ICON + 5, y: mid - 3.2, size, font: c.font, color: TEXT });
    cx += k.w + spacing;
  }
}

/**
 * Option A, "fichas": the client on the left and, beside it, three rounded tiles sized to their
 * content (competência, vencimento, and the valor in solid brand colour). No full-width band.
 */
/**
 * Compact flow (owner, 15/12/2026): fixed gaps, each block right after the previous one; the cut
 * line, the ficha and the barcode follow the invoice, and what is left stays as the bottom margin.
 * The service rows tighten (26 → 13 pt) only when a long invoice would not fit.
 */
const FLOW = { top: 26 * MM, afterHeader: 8 * MM, afterTiles: 16.5 * MM, afterServices: 6 * MM, afterNotes: 4 * MM, band: 9 * MM, toCut: 5 * MM, toFicha: 8 * MM, toBarcode: 7 * MM, bottom: 8 * MM };
const BARCODE_H = 13 * MM;

function drawInvoice(c: Ctx, d: BoletoPdfData, _nn: string, _agency: string): number {
  const b = c.brand!;
  const comp = competenceOf(d.reference);
  const top0 = PAGE_H - FLOW.top;
  const radius = 2.4 * MM;

  // Header: logo left; document type, number and issue date right.
  const logoH = drawLogo(c, d, top0);
  section(c, 'Fatura de serviços', RIGHT, top0 - 8, b.color, 'right');
  textRight(c, `Nº ${d.documentNumber}`, RIGHT, top0 - 27, 18, c.bold, TEXT);
  label(c, `Emitida em ${formatDateBR(d.issueDate)}`, RIGHT, top0 - 38.5, MUTED, 'right', 8.5);
  let top = top0 - logoH - 6 * MM;
  hline(c, top, HAIRLINE, 0.6);

  const lines = notesOf(c, d);
  const pending = pendingLines(c, d);
  const pendingH = pendingHeight(pending);
  const items = d.items.slice(0, 10);
  const tileH = 52;
  const notesH = notesHeight(lines);
  // With overdue values, the box sits between the tiles and the services, in the gap they leave.
  const gaps = [FLOW.afterHeader, pendingH ? FLOW.afterHeader + pendingH + FLOW.afterHeader : FLOW.afterTiles, lines.length ? FLOW.afterServices : 0, FLOW.afterNotes];
  // Everything below the service rows, down to the bottom margin of the sheet.
  const below =
    tileH + SERVICES_FIXED - 6 + SERVICES_HEAD_STRIP + notesH + gaps.reduce((s, g) => s + g, 0) +
    FLOW.band + FLOW.toCut + FLOW.toFicha + FICHA_H + FLOW.toBarcode + BARCODE_H + FLOW.bottom;
  const rowH = Math.max(13, Math.min(26, (top - below) / Math.max(1, items.length)));

  // Tiles, right-aligned; their top meets the cap height of "Faturado para".
  top -= gaps[0]!;
  const tileTop = top + 6.2;
  const pad = 3.6 * MM;
  const tiles = [
    ...(comp ? [{ label: 'Competência', value: comp, size: 14, solid: false }] : []),
    { label: 'Vencimento', value: formatDateBR(d.dueDate), size: 14, solid: false },
    { label: 'Valor do documento', value: formatBRL(d.amount), size: 18, solid: true },
  ].map((t) => ({ ...t, w: Math.max(c.font.widthOfTextAtSize(t.label, 7.5), c.bold.widthOfTextAtSize(safe(t.value), t.size)) + 2 * pad }));
  const gutter = 2 * MM;
  const tilesW = tiles.reduce((s, t) => s + t.w, 0) + gutter * (tiles.length - 1);
  let x = RIGHT - tilesW;
  for (const t of tiles) {
    roundRect(c, x, tileTop - tileH, t.w, tileH, radius, { color: t.solid ? b.color : b.tint });
    c.page.drawText(safe(t.label), { x: x + pad, y: tileTop - 17, size: 7.5, font: c.font, color: t.solid ? WHITE : MUTED, opacity: t.solid ? 0.82 : 1 });
    c.page.drawText(safe(t.value), { x: x + pad, y: tileTop - tileH + 13, size: t.size, font: c.bold, color: t.solid ? WHITE : TEXT });
    x += t.w + gutter;
  }

  // Client: whatever width the tiles leave.
  drawClient(c, d, LEFT, top, RIGHT - tilesW - 8 * MM - LEFT);
  drawPending(c, pending, tileTop - tileH - FLOW.afterHeader);
  top = tileTop - tileH - gaps[1]!;

  // Services, observations.
  top -= drawServices(c, d, top, rowH, RIGHT - RIGHT_COL, true) + gaps[2]!;
  drawNotes(c, lines, top);

  // Footer: a rounded tint band with the contacts, right after the observations.
  top -= notesH + gaps[3]!;
  const bandH = FLOW.band;
  const bandY = top - bandH;
  roundRect(c, LEFT, bandY, WIDTH, bandH, radius, { color: b.tint });
  drawContacts(c, bandY + bandH / 2, b.color);
  return bandY;
}

function drawRecibo(
  c: Ctx,
  d: BoletoPdfData,
  { line, nn, beneficiary, species, leftW, rx }: { line: string; nn: string; beneficiary: string; species: string; leftW: number; rx: number },
) {
  let top = PAGE_H - 12 * MM;
  top = bankHeader(c, top, 'Recibo do Pagador');
  const r = 22;
  cell(c, LEFT, top, leftW, r, 'Beneficiário', beneficiary);
  cell(c, rx, top, RIGHT_COL, r, 'Vencimento', formatDateBR(d.dueDate), { align: 'right', bold: true, shade: true });
  top -= r;
  cell(c, LEFT, top, leftW, r, 'Pagador', payerLine(d));
  cell(c, rx, top, RIGHT_COL, r, 'Agência/Código do Beneficiário', agencyCode(d), { align: 'right' });
  top -= r;
  const q = leftW / 4;
  cell(c, LEFT, top, q, r, 'Data do Documento', formatDateBR(d.issueDate));
  cell(c, LEFT + q, top, q, r, 'Nº do Documento', d.documentNumber);
  cell(c, LEFT + 2 * q, top, q, r, 'Carteira', carteiraOf(d));
  cell(c, LEFT + 3 * q, top, q, r, 'Espécie Doc.', species);
  cell(c, rx, top, RIGHT_COL, r, 'Nosso Número', nn, { align: 'right' });
  top -= r;
  // Itens (descrição de cada valor) + valor do documento
  const itemsH = Math.max(66, 14 + d.items.length * 11);
  c.page.drawRectangle({ x: LEFT, y: top - itemsH, width: leftW, height: itemsH, borderColor: INK, borderWidth: RULE });
  c.page.drawText('Discriminação', { x: LEFT + 2.5, y: top - 6.8, size: LABEL, font: c.font, color: INK });
  d.items.slice(0, 12).forEach((it, i) => {
    const y = top - 18 - i * 11;
    c.page.drawText(fit(it.description, c.font, 8.5, leftW - 90), { x: LEFT + 4, y, size: 8.5, font: c.font, color: INK });
    const v = safe(formatBRL(it.amount));
    c.page.drawText(v, { x: LEFT + leftW - 4 - c.font.widthOfTextAtSize(v, 8.5), y, size: 8.5, font: c.font, color: INK });
  });
  const rr = itemsH / 3;
  cell(c, rx, top, RIGHT_COL, rr, 'Valor do Documento', formatBRL(d.amount), { align: 'right', bold: true, shade: true });
  cell(c, rx, top - rr, RIGHT_COL, rr, '(-) Desconto/Abatimento');
  cell(c, rx, top - 2 * rr, RIGHT_COL, rr, '(=) Valor Cobrado');
  top -= itemsH;
  c.page.drawText(safe(line), { x: LEFT, y: top - 12, size: 9, font: c.bold, color: INK });
  const auth = 'Autenticação Mecânica';
  c.page.drawText(auth, { x: RIGHT - c.font.widthOfTextAtSize(auth, 7), y: top - 12, size: 7, font: c.font, color: INK });
}

function drawBoleto(c: Ctx, d: BoletoPdfData) {
  const barcode = barcodeDigits({ agency: d.agency, carteira: d.carteira, nossoNumero: d.nossoNumero, account: d.account, dueDate: d.dueDate, amount: d.amount });
  const line = digitableLine(barcode);
  const nn = printedNossoNumero(d.carteira, d.nossoNumero);
  const beneficiary = `${d.beneficiary.name} — CNPJ ${formatDocument(d.beneficiary.document)}${d.beneficiary.address ? ` — ${d.beneficiary.address}` : ''}`;
  const species = d.species ?? 'DS';
  const leftW = WIDTH - RIGHT_COL;
  const rx = LEFT + leftW;

  let cut = CUT_Y;
  let fichaTop = FICHA_TOP;
  if (c.brand) {
    cut = drawInvoice(c, d, nn, agencyCode(d)) - FLOW.toCut;
    fichaTop = cut - FLOW.toFicha;
  } else drawRecibo(c, d, { line, nn, beneficiary, species, leftW, rx });

  // --- corte -----------------------------------------------------------------------------------
  const lineStart = c.brand ? LEFT + 16 : LEFT;
  if (c.brand) c.page.drawSvgPath(ICON_CUT, { x: LEFT, y: cut + 6, scale: 0.5, color: INK });
  c.page.drawLine({ start: { x: lineStart, y: cut }, end: { x: RIGHT, y: cut }, thickness: 0.6, color: INK, dashArray: [3, 3] });
  const cutText = 'Corte na linha pontilhada';
  c.page.drawText(cutText, { x: RIGHT - c.font.widthOfTextAtSize(cutText, 6), y: cut + 3, size: 6, font: c.font, color: INK });

  // --- Ficha de Compensação ---------------------------------------------------------------------
  let top = bankHeader(c, fichaTop, line);
  const h = 22;
  cell(c, LEFT, top, leftW, h, 'Local de Pagamento', LOCAL);
  cell(c, rx, top, RIGHT_COL, h, 'Vencimento', formatDateBR(d.dueDate), { align: 'right', bold: true, shade: true });
  top -= h;
  cell(c, LEFT, top, leftW, h, 'Nome do Beneficiário/CPF/CNPJ/Endereço', beneficiary);
  cell(c, rx, top, RIGHT_COL, h, 'Agência/Código do Beneficiário', agencyCode(d), { align: 'right' });
  top -= h;
  const w5 = [0.2, 0.2, 0.16, 0.12, 0.32].map((f) => f * leftW);
  const row3: [string, string][] = [
    ['Data do Documento', formatDateBR(d.issueDate)],
    ['Nº do Documento', d.documentNumber],
    ['Espécie Doc.', species],
    ['Aceite', 'N'],
    ['Data Processamento', formatDateBR(d.issueDate)],
  ];
  let x = LEFT;
  row3.forEach(([l, v], i) => {
    cell(c, x, top, w5[i]!, h, l, v);
    x += w5[i]!;
  });
  cell(c, rx, top, RIGHT_COL, h, 'Nosso Número', nn, { align: 'right' });
  top -= h;
  const w7 = [0.14, 0.1, 0.12, 0.1, 0.24, 0.3].map((f) => f * leftW);
  const row4: [string, string][] = [
    ['Uso do Banco', ''],
    ['CIP', '000'],
    ['Carteira', carteiraOf(d)],
    ['Moeda', 'R$'],
    ['Quantidade', ''],
    ['Valor', ''],
  ];
  x = LEFT;
  row4.forEach(([l, v], i) => {
    cell(c, x, top, w7[i]!, h, l, v);
    x += w7[i]!;
  });
  cell(c, rx, top, RIGHT_COL, h, 'Valor do Documento', formatBRL(d.amount), { align: 'right', bold: true, shade: true });
  top -= h;
  // Instruções (responsabilidade do beneficiário) + coluna de deduções/acréscimos
  const instrH = 4 * 24;
  c.page.drawRectangle({ x: LEFT, y: top - instrH, width: leftW, height: instrH, borderColor: INK, borderWidth: RULE });
  c.page.drawText('Informações de responsabilidade do beneficiário', { x: LEFT + 2.5, y: top - 6.8, size: LABEL, font: c.font, color: INK });
  const instr = [
    ...boletoInstructions(d),
    ...(d.reference ? [d.reference] : []),
    ...d.items.map((it) => `${it.description}: ${formatBRL(it.amount)}`),
  ];
  instr.slice(0, 8).forEach((t, i) => {
    c.page.drawText(fit(t, c.font, 8, leftW - 8), { x: LEFT + 3.5, y: top - 17 - i * 10, size: 8, font: c.font, color: INK });
  });
  const labels = ['(-) Desconto/Abatimento', '(+) Juros/Multa', '(+) Outros Acréscimos', '(=) Valor Cobrado'];
  labels.forEach((l, i) => cell(c, rx, top - i * 24, RIGHT_COL, 24, l));
  top -= instrH;
  const payerH = 30;
  c.page.drawRectangle({ x: LEFT, y: top - payerH, width: WIDTH, height: payerH, borderColor: INK, borderWidth: RULE });
  c.page.drawText('Nome do Pagador/CPF/CNPJ/Endereço', { x: LEFT + 2.5, y: top - 6.8, size: LABEL, font: c.font, color: INK });
  c.page.drawText(fit(payerLine(d), c.bold, 8.5, WIDTH - 8), { x: LEFT + 3.5, y: top - 17, size: 8.5, font: c.bold, color: INK });
  c.page.drawText(fit(payerAddress(d), c.font, 8, WIDTH - 8), { x: LEFT + 3.5, y: top - 27, size: 8, font: c.font, color: INK });
  top -= payerH;
  cell(c, LEFT, top, WIDTH, 14, 'Nome do Beneficiário Final/CPF/CNPJ/Endereço');
  top -= 14;
  const ficha = 'Autenticação Mecânica - Ficha de Compensação';
  c.page.drawText(ficha, { x: RIGHT - c.font.widthOfTextAtSize(ficha, 7), y: top - 9, size: 7, font: c.font, color: INK });

  // Right below the ficha in the office model; 12 mm from the end of the sheet in the plain one.
  drawBarcode(c, barcode, c.brand ? fichaTop - FICHA_H - FLOW.toBarcode - BARCODE_H / 2 : 12 * MM);
}
