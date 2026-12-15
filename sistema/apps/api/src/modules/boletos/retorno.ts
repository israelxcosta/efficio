// Boletos Bradesco em lote: importa o arquivo de retorno e dá a baixa. No Node-only imports: the browser
// demo runs this module.

import { and, eq, inArray, sql } from 'drizzle-orm';
import { earnsDiscount, type ImportRetornoInput, type ImportRetornoResponse } from '@effinance/shared';
import { billingSettings, boletoFiles, boletoItems, boletos, contacts, transactions } from '../../db/schema';
import { sha256Hex } from '../../lib/crypto/encoding';
import { ConflictError, ValidationError } from '../../lib/errors';
import { inChunks } from '../../lib/sql';
import { setPaid } from '../transactions/service';
import { parseRetorno, type RetornoItem } from './cnab400-bradesco';
import { nossoNumeroLabel, type BoletoCtx } from './service';

type BoletoRow = typeof boletos.$inferSelect;

const ACTIVE = ['sent', 'registered', 'cancel_requested'] as const;
const PAID_OCCURRENCES = new Set(['06', '15', '17', '66']);
const noLeadingZeros = (v: string) => v.replace(/^0+/, '');

/** The summary plus the id of the stored retorno file (the route audits it and answers without it). */
export async function importRetorno(ctx: BoletoCtx, input: ImportRetornoInput): Promise<ImportRetornoResponse & { fileId: string }> {
  // Locked until COMMIT: two imports of the same file never both settle the boletos.
  const [settings] = await ctx.db
    .select()
    .from(billingSettings)
    .where(eq(billingSettings.workspaceId, ctx.workspaceId))
    .limit(1)
    .for('update');
  if (!settings) throw new ValidationError('Configure a cobrança em Configurações › Cobrança');

  let retorno;
  try {
    retorno = parseRetorno(input.content);
  } catch {
    throw new ValidationError('Arquivo de retorno inválido: envie o arquivo .RET de cobrança CNAB 400 do Bradesco');
  }
  if (noLeadingZeros(retorno.companyCode) !== noLeadingZeros(settings.companyCode)) {
    throw new ValidationError('Este retorno é de outro convênio: o código da empresa do arquivo não é o da configuração de cobrança');
  }
  const sha256 = await sha256Hex(input.content);
  const [dup] = await ctx.db
    .select({ id: boletoFiles.id })
    .from(boletoFiles)
    .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), eq(boletoFiles.kind, 'retorno'), eq(boletoFiles.sha256, sha256)))
    .limit(1);
  if (dup) throw new ConflictError('Este arquivo de retorno já foi importado');

  const found = new Map<number, BoletoRow & { clientName: string }>();
  for (const chunk of inChunks([...new Set(retorno.items.map((i) => i.nossoNumero))])) {
    const rows = await ctx.db
      .select({ b: boletos, clientName: contacts.name })
      .from(boletos)
      .innerJoin(contacts, and(eq(contacts.workspaceId, boletos.workspaceId), eq(contacts.id, boletos.clientId)))
      .where(and(eq(boletos.workspaceId, ctx.workspaceId), inArray(boletos.nossoNumero, chunk)))
      .for('update', { of: boletos });
    for (const r of rows) found.set(r.b.nossoNumero, { ...r.b, clientName: r.clientName });
  }

  const out: ImportRetornoResponse = { registered: 0, rejected: [], paid: 0, divergent: 0, canceled: 0, cancelRejected: 0, unknown: 0 };
  const setStatus = async (b: BoletoRow, set: Partial<typeof boletos.$inferInsert>, deactivate = false) => {
    await ctx.db.update(boletos).set(set).where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, b.id)));
    if (deactivate) {
      await ctx.db
        .update(boletoItems)
        .set({ active: false })
        .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), eq(boletoItems.boletoId, b.id)));
    }
    b.status = (set.status ?? b.status) as BoletoRow['status'];
  };
  const isStatus = (b: BoletoRow, statuses: readonly string[]) => statuses.includes(b.status);

  for (const item of retorno.items) {
    const b = found.get(item.nossoNumero);
    if (!b) {
      out.unknown++;
      continue;
    }
    const occ = item.occurrence;
    if (occ === '02' && isStatus(b, ['registered'])) {
      // A repeated confirmation: nothing to do.
    } else if (occ === '02' && isStatus(b, ['sent'])) {
      await setStatus(b, { status: 'registered', reasons: null });
      out.registered++;
    } else if ((occ === '03' || occ === '24') && isStatus(b, ACTIVE)) {
      await setStatus(b, { status: 'rejected', reasons: item.reasons }, true);
      out.rejected.push({ nossoNumero: nossoNumeroLabel(settings.carteira, b.nossoNumero), client: b.clientName, reasons: item.reasons });
    } else if ((occ === '09' || occ === '10') && isStatus(b, ACTIVE)) {
      await setStatus(b, { status: 'canceled' }, true);
      out.canceled++;
    } else if (occ === '27' && isStatus(b, ['cancel_requested'])) {
      await setStatus(b, { status: 'registered', reasons: item.reasons });
      out.cancelRejected++;
    } else if (PAID_OCCURRENCES.has(occ) && (isStatus(b, ACTIVE) || isStatus(b, ['canceled']))) {
      // Paid at the counter after the baixa: money came in for a boleto that is no longer collectable.
      if (b.status !== 'canceled' && (await settle(ctx, settings.accountId, b, item))) out.paid++;
      else {
        if (b.status === 'canceled') await markDivergent(ctx, b, item);
        out.divergent++;
      }
    } else {
      out.unknown++;
    }
  }

  const [file] = await ctx.db
    .insert(boletoFiles)
    .values({
      workspaceId: ctx.workspaceId,
      kind: 'retorno',
      name: input.name,
      content: input.content,
      sha256,
      summary: {
        date: retorno.date,
        registered: out.registered,
        rejected: out.rejected.length,
        paid: out.paid,
        divergent: out.divergent,
        canceled: out.canceled,
        cancelRejected: out.cancelRejected,
        unknown: out.unknown,
      },
      createdBy: ctx.userId,
      createdByName: ctx.userName,
    })
    .returning({ id: boletoFiles.id });
  return { ...out, fileId: file!.id };
}

async function markDivergent(ctx: BoletoCtx, b: BoletoRow, item: RetornoItem, paidAt = item.occurrenceDate || ctx.today): Promise<void> {
  await ctx.db
    .update(boletos)
    .set({ status: 'paid_divergent', paidAt, paidAmount: item.paid })
    .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, b.id)));
  b.status = 'paid_divergent';
}

/**
 * Settles the boleto's receivables like the manual baixa; false = the payment does not match what setPaid can
 * book (paid less than due, or more than due on time, or a discount out of its window): nothing is paid.
 * The date is the payment date (occurrence date), not the credit date: a payment on time credited later keeps
 * its discount. The bank's discount and interest fields are authoritative.
 */
async function settle(ctx: BoletoCtx, accountId: string | null, b: BoletoRow, item: RetornoItem): Promise<boolean> {
  const paidAt = item.occurrenceDate || ctx.today;
  const discount = item.discount;
  const extra = item.paid - (b.amount - discount);
  const late = paidAt > b.dueDate;
  const bookable =
    extra >= 0 && (discount === 0 || earnsDiscount(b.dueDate, paidAt)) && (extra === 0 || (late && discount === 0));
  if (!bookable) {
    await markDivergent(ctx, b, item, paidAt);
    return false;
  }
  const interest = Math.min(item.interest, extra);
  const fine = extra - interest;

  const items = await ctx.db
    .select()
    .from(boletoItems)
    .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), eq(boletoItems.boletoId, b.id), eq(boletoItems.active, true)));
  const ids = items.flatMap((i) => (i.transactionId ? [i.transactionId] : []));
  const rows = new Map<string, { paid: boolean; feeKind: string | null }>();
  for (const chunk of inChunks(ids)) {
    const found = await ctx.db
      .select({ id: transactions.id, paid: transactions.paid, feeKind: transactions.feeKind })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, ctx.workspaceId), inArray(transactions.id, chunk)));
    for (const r of found) rows.set(r.id, r);
  }
  const payable = items.filter((i) => i.transactionId && rows.has(i.transactionId));
  // A receivable already paid (Pix, manual baixa) or gone: the boleto settles nothing and is not "paid".
  if (payable.length !== items.length || payable.some((i) => rows.get(i.transactionId!)!.paid)) {
    await markDivergent(ctx, b, item, paidAt);
    return false;
  }
  const biggest = payable.reduce<(typeof payable)[number] | undefined>((m, i) => (!m || i.amount > m.amount ? i : m), undefined);
  const fee = payable.find((i) => rows.get(i.transactionId!)!.feeKind === 'fee') ?? biggest;
  // The item carrying interest/fine goes first: a fee also pays its employee charge, which then is skipped.
  const rank = (i: (typeof payable)[number]) => (extra > 0 && i === biggest ? 0 : i === fee ? 1 : 2);
  for (const i of [...payable].sort((a, z) => rank(a) - rank(z))) {
    const id = i.transactionId!;
    const fresh = await ctx.db
      .select({ paid: transactions.paid })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, ctx.workspaceId), eq(transactions.id, id)));
    if (!fresh[0] || fresh[0].paid) continue;
    await setPaid(ctx.db, ctx.workspaceId, id, {
      paid: true,
      paidAt,
      accountId,
      paymentMethod: 'bank_slip',
      ...(i === biggest && extra > 0 ? { interest, fine } : {}),
      ...(i === fee && discount > 0 ? { discount: Math.min(discount, i.amount) } : {}),
    });
  }
  await ctx.db
    .update(boletos)
    .set({ status: 'paid', paidAt, paidAmount: item.paid })
    .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, b.id)));
  b.status = 'paid';
  return true;
}
