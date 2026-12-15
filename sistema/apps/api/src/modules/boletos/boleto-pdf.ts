/**
 * Boleto Bradesco em PDF (empresa emite): Recibo do Pagador + Ficha de Compensação, conforme o
 * "Modelo para Boleto de Cobrança" do manual CNAB 400. Código de barras em 2 de 5 intercalado com
 * 103 mm × 13 mm, início a 5 mm da margem esquerda e meio a 12 mm do fim da folha (A4).
 * pdf-lib is pure JS (no Node-only imports): the demo can run this module in the browser.
 */
import { formatBRL, formatDateBR, formatDocument, type ISODate } from '@effinance/shared';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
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
export async function buildBoletosPdf(boletos: BoletoPdfData[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Boleto Bradesco');
  doc.setProducer('Efficio');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const d of boletos) drawBoleto({ page: doc.addPage([PAGE_W, PAGE_H]), font, bold }, d);
  return doc.save();
}

function drawBoleto(c: Ctx, d: BoletoPdfData) {
  const barcode = barcodeDigits({ agency: d.agency, carteira: d.carteira, nossoNumero: d.nossoNumero, account: d.account, dueDate: d.dueDate, amount: d.amount });
  const line = digitableLine(barcode);
  const nn = printedNossoNumero(d.carteira, d.nossoNumero);
  const beneficiary = `${d.beneficiary.name} — CNPJ ${formatDocument(d.beneficiary.document)}${d.beneficiary.address ? ` — ${d.beneficiary.address}` : ''}`;
  const species = d.species ?? 'DS';
  const leftW = WIDTH - RIGHT_COL;
  const rx = LEFT + leftW;

  // --- Recibo do Pagador (top half) -------------------------------------------------------------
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

  // --- corte -----------------------------------------------------------------------------------
  const fichaH = 24 + 4 * 22 + 4 * 24 + 30 + 14;
  const fichaTop = 27 * MM + fichaH; // ends just above the barcode (its middle 12 mm from the end of the sheet)
  const cut = fichaTop + 8 * MM;
  c.page.drawLine({ start: { x: LEFT, y: cut }, end: { x: LEFT + WIDTH, y: cut }, thickness: 0.6, color: INK, dashArray: [3, 3] });
  const cutText = 'Corte na linha pontilhada';
  c.page.drawText(cutText, { x: LEFT + WIDTH - c.font.widthOfTextAtSize(cutText, 6), y: cut + 3, size: 6, font: c.font, color: INK });

  // --- Ficha de Compensação ---------------------------------------------------------------------
  top = fichaTop;
  top = bankHeader(c, top, line, true);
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
