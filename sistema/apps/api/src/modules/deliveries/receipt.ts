// Delivery receipt (comprovante) in PDF, for the office: who sent which files to whom, when, until when
// the link worked, and the protocol (every opening and download with date, device and truncated IP).
// pdf-lib is pure JS (no Node-only imports): the demo can run this module in the browser.

import { and, asc, eq } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  DELIVERY_CHANNEL_LABELS,
  DELIVERY_RECIPIENT_LABELS,
  TASK_TIME_ZONE,
  type DeliveryChannel,
  type DeliveryRecipient,
} from '@effinance/shared';
import { taskAttachments, taskDeliveries, taskDeliveryEvents } from '../../db/schema';
import { NotFoundError } from '../../lib/errors';
import { getClientOrThrow } from '../common/ownership';
import { getBranding } from '../office/service';
import { fileNames, taskRow, competenceOf, deliveryStatus } from './service';
import { summarizeDevice } from './receipt-text';
import type { TaskContext } from '../tasks/access';

type Ctx = TaskContext;

export interface ReceiptData {
  officeName: string;
  clientName: string;
  title: string;
  competence: string | null;
  sentAt: Date;
  sentByName: string;
  channel: DeliveryChannel;
  recipient: DeliveryRecipient;
  recipientName: string | null;
  to: string;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedByName: string | null;
  files: { name: string; sizeBytes: number | null }[];
  events: { at: Date; what: string; device: string }[];
  issuedAt: Date;
}

const MM = 72 / 25.4;
const PAGE_W = 210 * MM;
const PAGE_H = 297 * MM;
const MARGIN = 18 * MM;
const WIDTH = PAGE_W - 2 * MARGIN;
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.4, 0.4);
const LINE = rgb(0.8, 0.8, 0.8);

/** Only what the standard PDF fonts (WinAnsi) can draw (the same rule as boleto-pdf.ts). */
export function safe(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF–—‘’“”•€]/g, '');
}

const dateTimeFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TASK_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
/** "17/12/2026 14:03:09" in São Paulo time. */
export function formatStamp(d: Date): string {
  const p = Object.fromEntries(dateTimeFormat.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}`;
}

/** AAAA-MM-DD of an instant in São Paulo time (the file name). */
export function stampDay(d: Date): string {
  const [dd, mm, yyyy] = formatStamp(d).slice(0, 10).split('/');
  return `${yyyy}-${mm}-${dd}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of safe(text).split(' ')) {
    // A word wider than the line is cut.
    while (font.widthOfTextAtSize(word, size) > max && word.length > 1) {
      let n = word.length - 1;
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > max) n--;
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (!line || font.widthOfTextAtSize(next, size) <= max) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

export async function receiptPdf(d: ReceiptData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle('Comprovante de entrega');
  pdf.setProducer('Efficio');
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - MARGIN;
  };
  const room = (h: number) => {
    if (y - h < MARGIN + 20) newPage();
  };
  const text = (t: string, x: number, size: number, font = regular, color = INK) =>
    page.drawText(safe(t), { x, y, size, font, color });
  const paragraph = (
    t: string,
    x: number,
    max: number,
    size: number,
    font = regular,
    color = INK,
  ) => {
    for (const line of wrap(t, font, size, max)) {
      room(size + 4);
      y -= size + 3;
      text(line, x, size, font, color);
    }
  };
  const heading = (t: string) => {
    room(40);
    y -= 12;
    y -= 11;
    text(t, MARGIN, 11, bold);
    y -= 4;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + WIDTH, y },
      thickness: 0.6,
      color: LINE,
    });
  };
  const field = (label: string, value: string) => {
    const LABEL_W = 36 * MM;
    const lines = wrap(value || '-', regular, 9.5, WIDTH - LABEL_W);
    room(lines.length * 12.5 + 4);
    for (const [i, line] of lines.entries()) {
      y -= 12.5;
      if (i === 0) text(label, MARGIN, 9, regular, MUTED);
      text(line, MARGIN + LABEL_W, 9.5);
    }
  };

  newPage();
  y -= 14;
  text(d.officeName, MARGIN, 9.5, regular, MUTED);
  y -= 22;
  text('Comprovante de entrega', MARGIN, 18, bold);

  heading('Envio');
  field('Cliente', d.clientName);
  field('Tarefa', d.title);
  if (d.competence) field('Competência', d.competence);
  field('Enviado em', formatStamp(d.sentAt));
  field('Enviado por', d.sentByName);
  field('Canal', DELIVERY_CHANNEL_LABELS[d.channel]);
  field(
    'Destinatário',
    `${d.recipientName ? `${d.recipientName} · ` : ''}${d.recipient === 'group' ? DELIVERY_RECIPIENT_LABELS.group : d.to}`,
  );
  field('Válido até', formatStamp(d.expiresAt));
  if (d.revokedAt)
    field(
      'Revogado',
      `${formatStamp(d.revokedAt)}${d.revokedByName ? ` por ${d.revokedByName}` : ''}`,
    );

  heading(`Arquivos (${d.files.length})`);
  for (const f of d.files) {
    const size = f.sizeBytes == null ? '' : formatSize(f.sizeBytes);
    const sizeW = size ? regular.widthOfTextAtSize(size, 9.5) + 10 : 0;
    const lines = wrap(`• ${f.name}`, regular, 9.5, WIDTH - sizeW);
    room(lines.length * 12.5 + 2);
    for (const [i, line] of lines.entries()) {
      y -= 12.5;
      text(line, MARGIN, 9.5);
      if (i === 0 && size)
        page.drawText(size, {
          x: MARGIN + WIDTH - regular.widthOfTextAtSize(size, 9.5),
          y,
          size: 9.5,
          font: regular,
          color: MUTED,
        });
    }
  }

  heading('Protocolo de acessos');
  if (d.events.length === 0)
    paragraph('Nenhum acesso registrado.', MARGIN, WIDTH, 9.5, regular, MUTED);
  const STAMP_W = 33 * MM;
  for (const e of d.events) {
    const lines = wrap(e.what, regular, 9, WIDTH - STAMP_W);
    const extra = e.device ? wrap(e.device, regular, 8, WIDTH - STAMP_W) : [];
    room((lines.length + extra.length) * 11.5 + 4);
    y -= 11.5;
    text(formatStamp(e.at), MARGIN, 9, regular, MUTED);
    text(lines[0]!, MARGIN + STAMP_W, 9);
    for (const line of lines.slice(1)) {
      y -= 11.5;
      text(line, MARGIN + STAMP_W, 9);
    }
    for (const line of extra) {
      y -= 11;
      text(line, MARGIN + STAMP_W, 8, regular, MUTED);
    }
    y -= 3;
  }

  const issued = `Emitido em ${formatStamp(d.issuedAt)} (horário de Brasília)`;
  pages.forEach((p, i) => {
    p.drawLine({
      start: { x: MARGIN, y: MARGIN },
      end: { x: MARGIN + WIDTH, y: MARGIN },
      thickness: 0.6,
      color: LINE,
    });
    p.drawText(issued, { x: MARGIN, y: MARGIN - 12, size: 8, font: regular, color: MUTED });
    const label = `Página ${i + 1} de ${pages.length}`;
    p.drawText(label, {
      x: MARGIN + WIDTH - regular.widthOfTextAtSize(label, 8),
      y: MARGIN - 12,
      size: 8,
      font: regular,
      color: MUTED,
    });
  });
  return pdf.save();
}

/** The receipt of one delivery of the task (same scope as the history: runTasks + task guards). */
export async function deliveryReceipt(
  ctx: Ctx,
  taskId: string,
  deliveryId: string,
): Promise<{ fileName: string; pdf: Uint8Array }> {
  const task = await taskRow(ctx, taskId);
  const [row] = await ctx.db
    .select()
    .from(taskDeliveries)
    .where(
      and(
        eq(taskDeliveries.workspaceId, ctx.workspaceId),
        eq(taskDeliveries.taskId, taskId),
        eq(taskDeliveries.id, deliveryId),
      ),
    );
  if (!row) throw new NotFoundError('Envio não encontrado');
  const client = await getClientOrThrow(ctx.db, ctx.workspaceId, row.clientId);
  const clientName = client.tradeName?.trim() ? client.tradeName : client.name;
  const [names, branding, sizes, events] = await Promise.all([
    fileNames(ctx, taskId),
    getBranding(ctx),
    ctx.db
      .select({ id: taskAttachments.id, sizeBytes: taskAttachments.sizeBytes })
      .from(taskAttachments)
      .where(
        and(eq(taskAttachments.workspaceId, ctx.workspaceId), eq(taskAttachments.taskId, taskId)),
      ),
    ctx.db
      .select()
      .from(taskDeliveryEvents)
      .where(
        and(
          eq(taskDeliveryEvents.workspaceId, ctx.workspaceId),
          eq(taskDeliveryEvents.deliveryId, deliveryId),
        ),
      )
      .orderBy(asc(taskDeliveryEvents.at)),
  ]);
  const size = new Map(sizes.map((s) => [s.id, s.sizeBytes]));
  const issuedAt = new Date();
  const status = deliveryStatus(row, issuedAt);
  const data: ReceiptData = {
    officeName: branding.name?.trim() ? branding.name : 'Efficio Contabilidade',
    clientName,
    title: task.title,
    competence: competenceOf(task),
    sentAt: row.createdAt,
    sentByName: row.createdByName,
    channel: row.channel,
    recipient: row.recipient,
    recipientName: await ctx.cipher.decrypt('task_deliveries', 'recipientName', row.recipientName),
    to: (await ctx.cipher.decrypt('task_deliveries', 'recipientTo', row.recipientTo)) ?? '',
    expiresAt: row.expiresAt,
    revokedAt: status === 'revoked' ? row.revokedAt : null,
    revokedByName: row.revokedByName,
    files: row.attachmentIds.map((id) => ({
      name: names.get(id) ?? 'arquivo removido',
      sizeBytes: size.get(id) ?? null,
    })),
    events: events.map((e) => ({
      at: e.at,
      what:
        e.kind === 'opened'
          ? 'Abriu o link'
          : `Baixou ${e.attachmentId ? (names.get(e.attachmentId) ?? 'arquivo removido') : 'um arquivo'}`,
      device: summarizeDevice(e),
    })),
    issuedAt,
  };
  return {
    fileName: `Comprovante-${receiptNamePart(clientName)}-${stampDay(row.createdAt)}.pdf`,
    pdf: await receiptPdf(data),
  };
}

/** The client's name as part of a file name. */
export function receiptNamePart(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || 'cliente';
}
