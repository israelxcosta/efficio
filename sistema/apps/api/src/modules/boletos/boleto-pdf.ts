/**
 * Boleto Bradesco em PDF (empresa emite): Recibo do Pagador + Ficha de Compensação, conforme o
 * "Modelo para Boleto de Cobrança" do manual CNAB 400. Código de barras em 2 de 5 intercalado com
 * 103 mm × 13 mm, início a 5 mm da margem esquerda e meio a 12 mm do fim da folha (A4).
 * pdf-lib is pure JS (no Node-only imports): the demo can run this module in the browser.
 */
import { formatBRL, formatDateBR, formatDocument, type ISODate } from '@effinance/shared';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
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
}

const MM = 72 / 25.4;
const PAGE_W = 210 * MM;
const PAGE_H = 297 * MM;
const LEFT = 10 * MM;
const WIDTH = PAGE_W - 2 * LEFT;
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
  brand?: { color: RGB; logo: PDFImage | null; phone: string | null; email: string | null };
}

/**
 * The office's own invoice ("Fatura de serviços") printed above the Ficha de Compensação, in place of
 * the plain Recibo do Pagador: logo, client, invoice data, services, observations and contacts. It
 * still carries what the manual asks of the recibo (vencimento, valor, nosso número, carteira,
 * agência/código do beneficiário). The remessa does not change.
 */
export interface BoletoBrand {
  /** PNG or JPEG bytes (the logo saved in Parâmetros); other formats print the name instead. */
  logo?: { bytes: Uint8Array; type: string } | null;
  /** Brand colour as #RRGGBB (default navy). */
  color?: string | null;
  phone?: string | null;
  email?: string | null;
}

/** A labelled cell: thin border, 6 pt label at the top-left, value below (right-aligned when asked). */
function cell(c: Ctx, x: number, top: number, w: number, h: number, label: string, value = '', opts: { align?: 'right'; bold?: boolean; size?: number } = {}) {
  c.page.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: INK, borderWidth: 0.5 });
  c.page.drawText(safe(label), { x: x + 2, y: top - 7, size: 6, font: c.font, color: INK });
  if (!value) return;
  const size = opts.size ?? 9;
  const font = opts.bold ? c.bold : c.font;
  const text = fit(value, font, size, w - 6);
  const tx = opts.align === 'right' ? x + w - 3 - font.widthOfTextAtSize(text, size) : x + 3;
  c.page.drawText(text, { x: tx, y: top - h + 4, size, font, color: INK });
}

function bankHeader(c: Ctx, top: number, right: string, rightBold: boolean) {
  const h = 24;
  c.page.drawText('Bradesco', { x: LEFT, y: top - 17, size: 15, font: c.bold, color: INK });
  const codeX = LEFT + 92;
  c.page.drawLine({ start: { x: codeX - 6, y: top - 22 }, end: { x: codeX - 6, y: top - 2 }, thickness: 1.2, color: INK });
  c.page.drawText('237-2', { x: codeX, y: top - 17, size: 15, font: c.bold, color: INK });
  c.page.drawLine({ start: { x: codeX + 50, y: top - 22 }, end: { x: codeX + 50, y: top - 2 }, thickness: 1.2, color: INK });
  const size = rightBold ? 11 : 10;
  const font = rightBold ? c.bold : c.font;
  const text = safe(right);
  c.page.drawText(text, { x: LEFT + WIDTH - font.widthOfTextAtSize(text, size), y: top - 16, size, font, color: INK });
  c.page.drawLine({ start: { x: LEFT, y: top - h }, end: { x: LEFT + WIDTH, y: top - h }, thickness: 1.2, color: INK });
  return top - h;
}

function drawBarcode(c: Ctx, digits: string) {
  const pattern = interleaved2of5(digits);
  const units = [...pattern].reduce((s, e) => s + (e === 'w' ? 3 : 1), 0);
  const narrow = (103 * MM) / units;
  const height = 13 * MM;
  const y = 12 * MM - height / 2; // the middle of the bars 12 mm from the end of the sheet
  let x = 5 * MM; // start 0.5 cm from the left edge
  [...pattern].forEach((e, i) => {
    const w = e === 'w' ? narrow * 3 : narrow;
    if (i % 2 === 0) c.page.drawRectangle({ x, y, width: w, height, color: INK });
    x += w;
  });
}

const agencyCode = (d: BoletoPdfData) =>
  `${d.agency.padStart(4, '0')}-${d.agencyDv?.trim() || bradescoAgencyDv(d.agency)} / ${d.account.padStart(7, '0')}-${d.accountDv}`;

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
    try {
      if (brand.logo?.type === 'image/png') logo = await doc.embedPng(brand.logo.bytes);
      else if (brand.logo?.type === 'image/jpeg') logo = await doc.embedJpg(brand.logo.bytes);
    } catch {
      logo = null; // a damaged image prints the name instead
    }
    brandCtx = { color: hexColor(brand.color) ?? NAVY, logo, phone: brand.phone?.trim() || null, email: brand.email?.trim() || null };
  }
  for (const d of boletos) drawBoleto({ page: doc.addPage([PAGE_W, PAGE_H]), font, bold, brand: brandCtx }, d);
  return doc.save();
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

/** (19) 99685-9637 / (19) 3456-7890 */
export function formatPhone(v: string): string {
  const d = v.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return v.trim();
}

/** "REF 12/2026" or "12/2026" → "12/2026". */
const competenceOf = (reference: string | null | undefined) => /(\d{2}\/\d{4})/.exec(reference ?? '')?.[1] ?? null;

const SOFT = rgb(0.95, 0.96, 0.97);
const LINE = rgb(0.85, 0.87, 0.9);
const MUTED = rgb(0.35, 0.38, 0.43);
const WHITE = rgb(1, 1, 1);
const WHATSAPP = rgb(0x25 / 255, 0xd3 / 255, 0x66 / 255);
// Material icons (Apache 2.0), 24 × 24 viewBox.
const ICON_PHONE =
  'M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z';
const ICON_MAIL =
  'M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z';

/** A filled tab with the section title, as the office invoice shows it. */
function sectionTab(c: Ctx, x: number, top: number, label: string, color: RGB, width?: number) {
  const w = width ?? c.bold.widthOfTextAtSize(label, 8) + 18;
  c.page.drawRectangle({ x, y: top - 15, width: w, height: 15, color });
  c.page.drawText(label, { x: x + 9, y: top - 10.6, size: 8, font: c.bold, color: WHITE });
}

function drawInvoice(c: Ctx, d: BoletoPdfData, nn: string, agency: string) {
  const b = c.brand!;
  const top0 = PAGE_H - 10 * MM;
  // Header: logo (or the name) on the left, the invoice title on the right.
  const logoH = 15 * MM;
  if (b.logo) {
    const w = Math.min((b.logo.width / b.logo.height) * logoH, 70 * MM);
    c.page.drawImage(b.logo, { x: LEFT, y: top0 - logoH, width: w, height: (w / b.logo.width) * b.logo.height });
  } else {
    c.page.drawText(fit(d.beneficiary.name, c.bold, 15, 85 * MM), { x: LEFT, y: top0 - 11 * MM, size: 15, font: c.bold, color: b.color });
  }
  const title = 'FATURA DE SERVIÇOS';
  const tx = LEFT + WIDTH - c.bold.widthOfTextAtSize(title, 17);
  c.page.drawText(title, { x: tx, y: top0 - 6 * MM, size: 17, font: c.bold, color: b.color });
  const num = `Nº ${d.documentNumber}`;
  c.page.drawText(num, { x: tx, y: top0 - 12.5 * MM, size: 11, font: c.bold, color: INK });
  const comp = competenceOf(d.reference);
  if (comp) {
    const label = `Competência: ${comp}`;
    const w = c.bold.widthOfTextAtSize(label, 8.5) + 16;
    c.page.drawRectangle({ x: LEFT + WIDTH - w, y: top0 - 14.5 * MM, width: w, height: 15, color: b.color });
    c.page.drawText(label, { x: LEFT + WIDTH - w + 8, y: top0 - 14.5 * MM + 4.6, size: 8.5, font: c.bold, color: WHITE });
  }
  c.page.drawLine({ start: { x: LEFT, y: top0 - 19 * MM }, end: { x: LEFT + WIDTH, y: top0 - 19 * MM }, thickness: 1, color: b.color });

  // Client and invoice data, side by side.
  let top = top0 - 23 * MM;
  const gap = 4 * MM;
  const leftW = WIDTH * 0.58;
  const rightW = WIDTH - leftW - gap;
  const boxH = 64;
  sectionTab(c, LEFT, top, 'DADOS DO CLIENTE', b.color);
  sectionTab(c, LEFT + leftW + gap, top, 'DADOS DA FATURA', b.color);
  const boxTop = top - 15;
  c.page.drawRectangle({ x: LEFT, y: boxTop - boxH, width: leftW, height: boxH, borderColor: LINE, borderWidth: 0.7 });
  c.page.drawRectangle({ x: LEFT + leftW + gap, y: boxTop - boxH, width: rightW, height: boxH, borderColor: LINE, borderWidth: 0.7 });
  c.page.drawText(fit(d.payer.name, c.bold, 10, leftW - 14), { x: LEFT + 7, y: boxTop - 15, size: 10, font: c.bold, color: INK });
  c.page.drawText(safe(`${formatDocument(d.payer.document).length > 14 ? 'CNPJ' : 'CPF'}: ${formatDocument(d.payer.document)}`), { x: LEFT + 7, y: boxTop - 30, size: 8.5, font: c.font, color: INK });
  c.page.drawText(fit(payerAddress(d), c.font, 8.5, leftW - 14), { x: LEFT + 7, y: boxTop - 44, size: 8.5, font: c.font, color: INK });
  const rows: [string, string][] = [
    ['Data de emissão', formatDateBR(d.issueDate)],
    ['Vencimento', formatDateBR(d.dueDate)],
    ['Nosso número', nn],
    ['Agência/Código', agency],
  ];
  const rx = LEFT + leftW + gap;
  rows.forEach(([l, v], i) => {
    const y = boxTop - 13 - i * 13;
    c.page.drawText(l, { x: rx + 7, y, size: 8, font: c.font, color: MUTED });
    const tv = safe(v);
    c.page.drawText(tv, { x: rx + rightW - 7 - c.bold.widthOfTextAtSize(tv, 8.5), y, size: 8.5, font: c.bold, color: INK });
  });

  // Services.
  top = boxTop - boxH - 4 * MM;
  c.page.drawRectangle({ x: LEFT, y: top - 16, width: WIDTH, height: 16, color: b.color });
  c.page.drawText('DESCRIÇÃO DOS SERVIÇOS', { x: LEFT + 9, y: top - 11, size: 8, font: c.bold, color: WHITE });
  top -= 16;
  c.page.drawRectangle({ x: LEFT, y: top - 15, width: WIDTH, height: 15, color: SOFT });
  c.page.drawText('DISCRIMINAÇÃO', { x: LEFT + 9, y: top - 10.5, size: 7.5, font: c.bold, color: INK });
  const vh = 'VALOR (R$)';
  c.page.drawText(vh, { x: LEFT + WIDTH - 9 - c.bold.widthOfTextAtSize(vh, 7.5), y: top - 10.5, size: 7.5, font: c.bold, color: INK });
  top -= 15;
  const rowH = 16;
  const items = d.items.slice(0, 10);
  for (const it of items) {
    c.page.drawText(fit(it.description, c.font, 9, WIDTH - 110), { x: LEFT + 9, y: top - 11.5, size: 9, font: c.font, color: INK });
    const v = safe(formatBRL(it.amount));
    c.page.drawText(v, { x: LEFT + WIDTH - 9 - c.font.widthOfTextAtSize(v, 9), y: top - 11.5, size: 9, font: c.font, color: INK });
    c.page.drawLine({ start: { x: LEFT, y: top - rowH }, end: { x: LEFT + WIDTH, y: top - rowH }, thickness: 0.5, color: LINE });
    top -= rowH;
  }
  const totalH = 22;
  c.page.drawRectangle({ x: LEFT, y: top - totalH, width: WIDTH, height: totalH, color: rgb(0.91, 0.94, 0.98) });
  c.page.drawText('TOTAL A PAGAR', { x: LEFT + 9, y: top - 14.5, size: 9.5, font: c.bold, color: INK });
  const total = safe(formatBRL(d.amount));
  c.page.drawText(total, { x: LEFT + WIDTH - 9 - c.bold.widthOfTextAtSize(total, 13), y: top - 15.5, size: 13, font: c.bold, color: INK });
  top -= totalH + 4 * MM;

  // Observations and contacts.
  const notes = [
    ...(comp ? [`Fatura referente aos serviços contábeis de ${comp}.`] : []),
    ...boletoInstructions(d),
  ];
  const obsH = 18 + notes.length * 11;
  c.page.drawRectangle({ x: LEFT, y: top - obsH, width: WIDTH, height: obsH, color: SOFT });
  c.page.drawText('OBSERVAÇÕES', { x: LEFT + 9, y: top - 12, size: 8, font: c.bold, color: INK });
  notes.forEach((n, i) => {
    const y = top - 24 - i * 11;
    c.page.drawCircle({ x: LEFT + 12, y: y + 2.6, size: 1.3, color: INK });
    c.page.drawText(fit(n, c.font, 8.3, WIDTH - 30), { x: LEFT + 18, y, size: 8.3, font: c.font, color: INK });
  });
  // Contacts close the invoice, right above the cut line (or below the observations if they run long).
  top = Math.min(top - obsH - 4 * MM, CUT_Y + 12 * MM);
  c.page.drawLine({ start: { x: LEFT, y: top + 5 }, end: { x: LEFT + WIDTH, y: top + 5 }, thickness: 0.5, color: LINE });
  top -= 2;
  let cx = LEFT + 2;
  if (b.phone) {
    c.page.drawCircle({ x: cx + 7, y: top - 7, size: 7.5, color: WHATSAPP });
    c.page.drawSvgPath(ICON_PHONE, { x: cx + 1.6, y: top - 1.6, scale: 0.45, color: WHITE });
    const t = formatPhone(b.phone);
    c.page.drawText(t, { x: cx + 19, y: top - 10, size: 9.5, font: c.font, color: INK });
    cx += 19 + c.font.widthOfTextAtSize(t, 9.5) + 22;
  }
  if (b.email) {
    c.page.drawCircle({ x: cx + 7, y: top - 7, size: 7.5, color: b.color });
    c.page.drawSvgPath(ICON_MAIL, { x: cx + 1.9, y: top - 1.8, scale: 0.43, color: WHITE });
    c.page.drawText(safe(b.email), { x: cx + 19, y: top - 10, size: 9.5, font: c.font, color: INK });
  }
}


function drawRecibo(
  c: Ctx,
  d: BoletoPdfData,
  { line, nn, beneficiary, species, leftW, rx }: { line: string; nn: string; beneficiary: string; species: string; leftW: number; rx: number },
) {
  let top = PAGE_H - 12 * MM;
  top = bankHeader(c, top, 'Recibo do Pagador', true);
  const r = 22;
  cell(c, LEFT, top, leftW, r, 'Beneficiário', beneficiary);
  cell(c, rx, top, RIGHT_COL, r, 'Vencimento', formatDateBR(d.dueDate), { align: 'right', bold: true });
  top -= r;
  cell(c, LEFT, top, leftW, r, 'Pagador', payerLine(d));
  cell(c, rx, top, RIGHT_COL, r, 'Agência/Código do Beneficiário', agencyCode(d), { align: 'right' });
  top -= r;
  const q = leftW / 4;
  cell(c, LEFT, top, q, r, 'Data do Documento', formatDateBR(d.issueDate));
  cell(c, LEFT + q, top, q, r, 'Nº do Documento', d.documentNumber);
  cell(c, LEFT + 2 * q, top, q, r, 'Carteira', d.carteira.padStart(2, '0').slice(-2));
  cell(c, LEFT + 3 * q, top, q, r, 'Espécie Doc.', species);
  cell(c, rx, top, RIGHT_COL, r, 'Nosso Número', nn, { align: 'right' });
  top -= r;
  // Itens (descrição de cada valor) + valor do documento
  const itemsH = Math.max(66, 14 + d.items.length * 11);
  c.page.drawRectangle({ x: LEFT, y: top - itemsH, width: leftW, height: itemsH, borderColor: INK, borderWidth: 0.5 });
  c.page.drawText('Discriminação', { x: LEFT + 2, y: top - 7, size: 6, font: c.font, color: INK });
  d.items.slice(0, 12).forEach((it, i) => {
    const y = top - 18 - i * 11;
    c.page.drawText(fit(it.description, c.font, 8.5, leftW - 90), { x: LEFT + 4, y, size: 8.5, font: c.font, color: INK });
    const v = safe(formatBRL(it.amount));
    c.page.drawText(v, { x: LEFT + leftW - 4 - c.font.widthOfTextAtSize(v, 8.5), y, size: 8.5, font: c.font, color: INK });
  });
  const rr = itemsH / 3;
  cell(c, rx, top, RIGHT_COL, rr, 'Valor do Documento', formatBRL(d.amount), { align: 'right', bold: true });
  cell(c, rx, top - rr, RIGHT_COL, rr, '(-) Desconto/Abatimento');
  cell(c, rx, top - 2 * rr, RIGHT_COL, rr, '(=) Valor Cobrado');
  top -= itemsH;
  c.page.drawText(safe(line), { x: LEFT, y: top - 12, size: 9, font: c.bold, color: INK });
  const auth = 'Autenticação Mecânica';
  c.page.drawText(auth, { x: LEFT + WIDTH - c.font.widthOfTextAtSize(auth, 7), y: top - 12, size: 7, font: c.font, color: INK });

}

function drawBoleto(c: Ctx, d: BoletoPdfData) {
  const barcode = barcodeDigits({ agency: d.agency, carteira: d.carteira, nossoNumero: d.nossoNumero, account: d.account, dueDate: d.dueDate, amount: d.amount });
  const line = digitableLine(barcode);
  const nn = printedNossoNumero(d.carteira, d.nossoNumero);
  const beneficiary = `${d.beneficiary.name} — CNPJ ${formatDocument(d.beneficiary.document)}${d.beneficiary.address ? ` — ${d.beneficiary.address}` : ''}`;
  const species = d.species ?? 'DS';
  const leftW = WIDTH - RIGHT_COL;
  const rx = LEFT + leftW;

  if (c.brand) drawInvoice(c, d, nn, agencyCode(d));
  else drawRecibo(c, d, { line, nn, beneficiary, species, leftW, rx });

  // --- corte -----------------------------------------------------------------------------------
  const fichaTop = FICHA_TOP;
  const cut = CUT_Y;
  const lineStart = c.brand ? LEFT + 16 : LEFT;
  if (c.brand) c.page.drawSvgPath(ICON_CUT, { x: LEFT, y: cut + 6, scale: 0.5, color: INK });
  c.page.drawLine({ start: { x: lineStart, y: cut }, end: { x: LEFT + WIDTH, y: cut }, thickness: 0.6, color: INK, dashArray: [3, 3] });
  const cutText = 'Corte na linha pontilhada';
  c.page.drawText(cutText, { x: LEFT + WIDTH - c.font.widthOfTextAtSize(cutText, 6), y: cut + 3, size: 6, font: c.font, color: INK });

  // --- Ficha de Compensação ---------------------------------------------------------------------
  let top = bankHeader(c, fichaTop, line, true);
  const h = 22;
  cell(c, LEFT, top, leftW, h, 'Local de Pagamento', LOCAL);
  cell(c, rx, top, RIGHT_COL, h, 'Vencimento', formatDateBR(d.dueDate), { align: 'right', bold: true });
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
    ['Carteira', d.carteira.padStart(2, '0').slice(-2)],
    ['Moeda', 'R$'],
    ['Quantidade', ''],
    ['Valor', ''],
  ];
  x = LEFT;
  row4.forEach(([l, v], i) => {
    cell(c, x, top, w7[i]!, h, l, v);
    x += w7[i]!;
  });
  cell(c, rx, top, RIGHT_COL, h, 'Valor do Documento', formatBRL(d.amount), { align: 'right', bold: true });
  top -= h;
  // Instruções (responsabilidade do beneficiário) + coluna de deduções/acréscimos
  const instrH = 4 * 24;
  c.page.drawRectangle({ x: LEFT, y: top - instrH, width: leftW, height: instrH, borderColor: INK, borderWidth: 0.5 });
  c.page.drawText('Informações de responsabilidade do beneficiário', { x: LEFT + 2, y: top - 7, size: 6, font: c.font, color: INK });
  const instr = [
    ...boletoInstructions(d),
    ...(d.reference ? [d.reference] : []),
    ...d.items.map((it) => `${it.description}: ${formatBRL(it.amount)}`),
  ];
  instr.slice(0, 8).forEach((t, i) => {
    c.page.drawText(fit(t, c.font, 8, leftW - 8), { x: LEFT + 4, y: top - 17 - i * 10, size: 8, font: c.font, color: INK });
  });
  const labels = ['(-) Desconto/Abatimento', '(+) Juros/Multa', '(+) Outros Acréscimos', '(=) Valor Cobrado'];
  labels.forEach((l, i) => cell(c, rx, top - i * 24, RIGHT_COL, 24, l));
  top -= instrH;
  const payerH = 30;
  c.page.drawRectangle({ x: LEFT, y: top - payerH, width: WIDTH, height: payerH, borderColor: INK, borderWidth: 0.5 });
  c.page.drawText('Nome do Pagador/CPF/CNPJ/Endereço', { x: LEFT + 2, y: top - 7, size: 6, font: c.font, color: INK });
  c.page.drawText(fit(payerLine(d), c.bold, 8.5, WIDTH - 8), { x: LEFT + 4, y: top - 17, size: 8.5, font: c.bold, color: INK });
  c.page.drawText(fit(payerAddress(d), c.font, 8, WIDTH - 8), { x: LEFT + 4, y: top - 27, size: 8, font: c.font, color: INK });
  top -= payerH;
  cell(c, LEFT, top, WIDTH, 14, 'Nome do Beneficiário Final/CPF/CNPJ/Endereço');
  top -= 14;
  const ficha = 'Autenticação Mecânica - Ficha de Compensação';
  c.page.drawText(ficha, { x: LEFT + WIDTH - c.font.widthOfTextAtSize(ficha, 7), y: top - 9, size: 7, font: c.font, color: INK });

  drawBarcode(c, barcode);
}
