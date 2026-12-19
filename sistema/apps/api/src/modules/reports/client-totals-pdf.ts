// Conferência em PDF (owner, 19/12/2026): exactly what Relatórios › Conferência shows — same period, due
// date, "Todos / Em aberto / Recebidos" filter and order — on A4 landscape, with the table header repeated
// on every page and "Página X de Y". Text has no colour (owner rule): colour only on the situation marks.
// pdf-lib is pure JS (no Node-only imports): the demo can run this module in the browser.
import { eq } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
import {
  CLIENT_TOTALS_FILTER_LABELS,
  CLIENT_TOTALS_SORT_LABELS,
  TASK_TIME_ZONE,
  clientSituation,
  clientTotalsPdfFileName,
  clientTotalsPeriodLabel,
  clientTotalsSummary,
  conferenciaRows,
  dueDatesLabel,
  formatBRL,
  formatDateBR,
  formatDocument,
  situationLabel,
  type ClientSituation,
  type ClientTotalsFilter,
  type ClientTotalsItem,
  type ClientTotalsSort,
  type ClientTotalsResponse,
} from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { offices } from '../../db/schema';
import { now, todayIn } from '../../lib/clock';
import { isSafeImage, LOGO_LIMITS } from '../../lib/images';
import { clientTotalsReport } from './client-totals';

export interface ClientTotalsPdfQuery {
  from: string;
  to: string;
  dueDate?: string;
  filter: ClientTotalsFilter;
  sort: ClientTotalsSort['field'];
  dir: ClientTotalsSort['dir'];
}

const MM = 72 / 25.4;
const PAGE_W = 297 * MM;
const PAGE_H = 210 * MM;
const MARGIN = 14 * MM;
const WIDTH = PAGE_W - 2 * MARGIN;
const RIGHT = MARGIN + WIDTH;
const FOOTER_Y = MARGIN - 4;
const INK = rgb(0.1, 0.11, 0.13);
const MUTED = rgb(0.42, 0.44, 0.48);
const RULE = rgb(0.8, 0.81, 0.83);
const HAIRLINE = rgb(0.9, 0.9, 0.91);
const hex = (h: string): RGB => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
/** The marks of the screen (light theme): received, overdue, due today, upcoming. */
const SITUATION_COLOR: Record<ClientSituation['kind'], RGB> = {
  received: hex('#b1bed8'),
  overdue: hex('#c95d58'),
  today: hex('#f3b5b1'),
  upcoming: hex('#caced4'),
};

const BODY = 8.5;
const SMALL = 7.5;
const ROW_H = 25;
const HEAD_H = 20;

type Align = 'left' | 'right';
interface Column {
  label: string;
  w: number;
  align: Align;
}
const COLUMNS = {
  name: { label: 'Cliente', w: 176, align: 'left' },
  due: { label: 'Vencimento', w: 78, align: 'left' },
  fees: { label: 'Honorários', w: 62, align: 'right' },
  employees: { label: 'Empregados', w: 66, align: 'right' },
  others: { label: 'Outros', w: 58, align: 'right' },
  total: { label: 'Total', w: 66, align: 'right' },
  received: { label: 'Recebido', w: 66, align: 'right' },
  open: { label: 'Em aberto', w: 66, align: 'right' },
  situation: { label: 'Situação', w: 0, align: 'left' },
} satisfies Record<string, Column>;
type ColumnKey = keyof typeof COLUMNS;
const SITUATION_GAP = 12;
const X: Record<ColumnKey, number> = (() => {
  const out = {} as Record<ColumnKey, number>;
  let x = MARGIN;
  for (const [k, c] of Object.entries(COLUMNS) as [ColumnKey, Column][]) {
    out[k] = k === 'situation' ? x + SITUATION_GAP : x;
    x += c.w;
  }
  return out;
})();
const SITUATION_W = RIGHT - X.situation;

/** Only what the standard PDF fonts (WinAnsi) can draw (the rule of boleto-pdf.ts, plus the ellipsis of `fit`). */
function safe(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF–—‘’“”•€…]/g, '');
}

function fit(text: string, font: PDFFont, size: number, max: number): string {
  let t = safe(text);
  if (font.widthOfTextAtSize(t, size) <= max) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

const stampFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TASK_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** "19/12/2026 14:03" in São Paulo time. */
function formatStamp(d: Date): string {
  const p = Object.fromEntries(stampFormat.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

const money = (cents: number) => (cents ? formatBRL(cents) : '—');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface ClientTotalsPdfData {
  officeName: string;
  logo: { bytes: Uint8Array; type: string } | null;
  query: ClientTotalsPdfQuery;
  report: ClientTotalsResponse;
  today: string;
  issuedAt: Date;
}

export async function buildClientTotalsPdf(d: ClientTotalsPdfData): Promise<Uint8Array> {
  const { query: q, report: r, today } = d;
  const sort: ClientTotalsSort = { field: q.sort, dir: q.dir };
  const rows = conferenciaRows(r.items, q.filter, sort, today);
  const summary = clientTotalsSummary(r.items, today);
  const filtered = q.filter !== 'all';
  const sum = (k: keyof ClientTotalsResponse['total']) => (filtered ? rows.reduce((a, i) => a + i[k], 0) : r.total[k]);
  const employeeTotal = filtered ? rows.reduce((a, i) => a + i.employeeCount, 0) : summary.employeeCount;
  const period = clientTotalsPeriodLabel(q.from, q.to);

  const pdf = await PDFDocument.create();
  pdf.setTitle(`Conferência - ${period}`);
  pdf.setProducer('Efficio');
  pdf.setCreator('Efficio');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  // Same guard as the boleto: a logo past the upload limits, or damaged, prints the name instead.
  if (d.logo && (await isSafeImage(d.logo.type, d.logo.bytes, LOGO_LIMITS))) {
    try {
      if (d.logo.type === 'image/png') logo = await pdf.embedPng(d.logo.bytes);
      else if (d.logo.type === 'image/jpeg') logo = await pdf.embedJpg(d.logo.bytes);
    } catch {
      logo = null;
    }
  }

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const text = (t: string, x: number, size: number, font = regular, color = INK) => page.drawText(safe(t), { x, y, size, font, color });
  const textRight = (t: string, right: number, size: number, font = regular, color = INK) => {
    const s = safe(t);
    page.drawText(s, { x: right - font.widthOfTextAtSize(s, size), y, size, font, color });
  };
  const line = (at: number, color: RGB, thickness: number) =>
    page.drawLine({ start: { x: MARGIN, y: at }, end: { x: RIGHT, y: at }, thickness, color });

  /** Money right-aligned in its column, shrunk a little when a large total would not fit. */
  const amount = (value: number, key: ColumnKey, font: PDFFont, base = BODY) => {
    const right = X[key] + COLUMNS[key].w;
    const t = money(value);
    let size = base;
    while (size > 6 && font.widthOfTextAtSize(safe(t), size) > COLUMNS[key].w - 8) size -= 0.25;
    textRight(t, right, size, font, value ? INK : MUTED);
  };

  const tableHeader = () => {
    y -= HEAD_H - 7;
    for (const [k, c] of Object.entries(COLUMNS) as [ColumnKey, Column][]) {
      if (c.align === 'right') textRight(c.label, X[k] + c.w, SMALL, regular, MUTED);
      else text(c.label, X[k], SMALL, regular, MUTED);
    }
    y -= 7;
    line(y, RULE, 0.8);
  };

  const newPage = (first: boolean) => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - MARGIN;
    if (first) return;
    // Continuation: who and what in one line, then the table header again.
    y -= 9;
    text(fit(d.officeName, regular, 8, WIDTH / 2), MARGIN, 8, regular, MUTED);
    textRight(`Conferência, ${period}`, RIGHT, 8, bold);
    y -= 8;
    tableHeader();
  };
  const room = (h: number) => {
    if (y - h < MARGIN + 14) newPage(false);
  };

  // --- Page 1: office, title, filters and the four numbers --------------------------------------------
  newPage(true);
  const top = y;
  const LOGO_H = 11 * MM;
  if (logo) {
    const w = Math.min((logo.width / logo.height) * LOGO_H, 60 * MM);
    const h = (w / logo.width) * logo.height;
    page.drawImage(logo, { x: MARGIN, y: top - h, width: w, height: h });
    y = top - LOGO_H;
  } else {
    y = top - 11;
    text(fit(d.officeName, bold, 11, WIDTH * 0.6), MARGIN, 11, bold);
  }
  const issued = `Emitido em ${formatStamp(d.issuedAt)}`;
  page.drawText(safe(issued), { x: RIGHT - regular.widthOfTextAtSize(safe(issued), 8), y: top - 8, size: 8, font: regular, color: MUTED });
  if (logo) {
    const name = fit(d.officeName, regular, 8, WIDTH * 0.35);
    page.drawText(name, { x: RIGHT - regular.widthOfTextAtSize(name, 8), y: top - 19, size: 8, font: regular, color: MUTED });
  }

  y -= 26;
  text('Conferência', MARGIN, 18, bold);
  y -= 18;
  // Filters as label/value pairs on one line.
  const filters: [string, string][] = [
    ['Período', period],
    ['Vencimento', q.dueDate ? formatDateBR(q.dueDate) : 'Todos os vencimentos'],
    ['Situação', CLIENT_TOTALS_FILTER_LABELS[q.filter]],
    ['Ordem', `${CLIENT_TOTALS_SORT_LABELS[sort.field]}, ${sort.dir === 'asc' ? 'crescente' : 'decrescente'}`],
  ];
  let fx = MARGIN;
  for (const [label, value] of filters) {
    text(label, fx, 8, regular, MUTED);
    fx += regular.widthOfTextAtSize(label, 8) + 5;
    text(value, fx, 9, bold);
    fx += bold.widthOfTextAtSize(safe(value), 9) + 22;
  }

  // The four numbers of the screen, in one ruled strip.
  y -= 16;
  const stripTop = y;
  const STRIP_H = 50;
  const oneMonth = q.from.slice(0, 7) === q.to.slice(0, 7);
  const clients = (n: number) => (n === 1 ? 'cliente' : 'clientes');
  const metrics: { label: string; value: number; footer: string }[] = [
    {
      label: q.dueDate ? `A receber em ${formatDateBR(q.dueDate)}` : oneMonth ? 'A receber no mês' : 'A receber no período',
      value: summary.total,
      footer: plural(summary.clients, 'cliente', 'clientes'),
    },
    { label: 'Recebido', value: summary.received, footer: `${summary.receivedClients} de ${summary.clients} ${clients(summary.clients)}` },
    { label: 'Em aberto', value: summary.open, footer: summary.openClients ? plural(summary.openClients, 'cliente', 'clientes') : 'nenhum' },
    {
      label: 'Vencido',
      value: summary.overdue,
      footer: summary.overdueSince
        ? `${plural(summary.overdueClients, 'cliente', 'clientes')} desde ${formatDateBR(summary.overdueSince)}`
        : 'nenhum',
    },
  ];
  const cellW = WIDTH / metrics.length;
  page.drawRectangle({ x: MARGIN, y: stripTop - STRIP_H, width: WIDTH, height: STRIP_H, borderColor: RULE, borderWidth: 0.8 });
  metrics.forEach((m, i) => {
    const x = MARGIN + i * cellW + 10;
    if (i > 0) page.drawLine({ start: { x: x - 10, y: stripTop }, end: { x: x - 10, y: stripTop - STRIP_H }, thickness: 0.8, color: RULE });
    page.drawText(fit(m.label, regular, 8, cellW - 20), { x, y: stripTop - 13, size: 8, font: regular, color: MUTED });
    page.drawText(safe(formatBRL(m.value)), { x, y: stripTop - 31, size: 14, font: bold, color: m.value || i === 0 ? INK : MUTED });
    page.drawText(fit(m.footer, regular, 7.5, cellW - 20), { x, y: stripTop - 43, size: 7.5, font: regular, color: MUTED });
  });
  y = stripTop - STRIP_H - 14;

  // --- Table ---------------------------------------------------------------------------------------------
  tableHeader();
  if (rows.length === 0) {
    y -= 18;
    text(filtered && q.filter === 'open' ? 'Nenhum cliente em aberto' : filtered ? 'Nenhum cliente recebido' : 'Nenhum lançamento de cliente no período', MARGIN, BODY, regular, MUTED);
  }
  for (const [n, i] of rows.entries()) {
    room(ROW_H);
    drawRow(i);
    if (n < rows.length - 1) line(y, HAIRLINE, 0.5);
  }
  if (rows.length) {
    room(ROW_H);
    line(y, INK, 0.9);
    const rowTop = y;
    y = rowTop - 15;
    text('Total', MARGIN, BODY, bold);
    for (const k of ['fees', 'others', 'total', 'received', 'open'] as const) amount(sum(k), k, bold);
    amount(sum('employees'), 'employees', bold);
    if (sum('employees') && employeeTotal) {
      y -= 9.5;
      textRight(plural(employeeTotal, 'empregado', 'empregados'), X.employees + COLUMNS.employees.w, SMALL, regular, MUTED);
    }
    y = rowTop - ROW_H;
  }

  function drawRow(i: ClientTotalsItem) {
    const rowTop = y;
    const first = rowTop - 11;
    const second = rowTop - 20.5;
    y = first;
    text(fit(i.client.name, regular, BODY, COLUMNS.name.w - 10), X.name, BODY);
    text(fit(dueDatesLabel(i.dues.map((x) => x.date)), regular, BODY, COLUMNS.due.w - 6), X.due, BODY);
    for (const k of ['fees', 'employees', 'others', 'received'] as const) amount(i[k], k, regular);
    amount(i.total, 'total', bold);
    amount(i.open, 'open', i.open ? bold : regular);
    const situation = clientSituation(i.dues, today);
    page.drawRectangle({ x: X.situation, y: first - 0.2, width: 6, height: 6, color: SITUATION_COLOR[situation.kind] });
    text(fit(situationLabel(situation), regular, BODY, SITUATION_W - 10), X.situation + 10, BODY);
    y = second;
    if (i.document) text(formatDocument(i.document), X.name, SMALL, regular, MUTED);
    if (i.employees && i.employeeCount) {
      textRight(plural(i.employeeCount, 'empregado', 'empregados'), X.employees + COLUMNS.employees.w, SMALL, regular, MUTED);
    }
    y = rowTop - ROW_H;
  }

  // --- Footer of every page ------------------------------------------------------------------------------
  pages.forEach((p, n) => {
    p.drawLine({ start: { x: MARGIN, y: FOOTER_Y + 10 }, end: { x: RIGHT, y: FOOTER_Y + 10 }, thickness: 0.5, color: RULE });
    p.drawText(fit(`Conferência, ${period}`, regular, 7.5, WIDTH / 2), { x: MARGIN, y: FOOTER_Y, size: 7.5, font: regular, color: MUTED });
    const label = `Página ${n + 1} de ${pages.length}`;
    p.drawText(label, { x: RIGHT - regular.widthOfTextAtSize(label, 7.5), y: FOOTER_Y, size: 7.5, font: regular, color: MUTED });
  });
  return pdf.save();
}

/** The Conferência of the workspace as a PDF: the report of the screen, then the office name and logo. */
export async function clientTotalsPdf(
  db: DbExecutor,
  workspaceId: string,
  q: ClientTotalsPdfQuery,
): Promise<{ fileName: string; pdf: Uint8Array }> {
  const report = await clientTotalsReport(db, workspaceId, { from: q.from, to: q.to, dueDate: q.dueDate });
  const [office] = await db
    .select({ tradeName: offices.tradeName, legalName: offices.legalName, logo: offices.logo, logoType: offices.logoType })
    .from(offices)
    .where(eq(offices.workspaceId, workspaceId));
  const officeName = office?.tradeName?.trim() || office?.legalName?.trim() || 'Efficio';
  const pdf = await buildClientTotalsPdf({
    officeName,
    logo: office?.logo && office.logoType ? { bytes: new Uint8Array(office.logo), type: office.logoType } : null,
    query: q,
    report,
    today: todayIn(TASK_TIME_ZONE),
    issuedAt: now(),
  });
  return { fileName: clientTotalsPdfFileName(q), pdf };
}
