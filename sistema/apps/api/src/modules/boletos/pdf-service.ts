/**
 * Boletos em PDF (empresa emite): one boleto, or every open boleto of a remessa file, built from the
 * same data the remessa sent (billing settings, nosso número, due date, amount, discount, items) and
 * the payer's current registration.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { boletoFiles, boletoItems, boletos, billingSettings, offices, transactions } from '../../db/schema';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { buildBoletosPdf, type BoletoBrand, type BoletoPdfData } from './boleto-pdf';
import { loadPayers, type BoletoCtx } from './service';

const OPEN = ['sent', 'registered'] as const;
const referenceOf = (competence: string | null) => (competence ? `REF ${competence.slice(5, 7)}/${competence.slice(0, 4)}` : null);
/** Blue of the Efficio logo (owner, 15/12/2026). */
const BRAND_COLOR = '#004AAD';
const safeName = (v: string) => v.replace(/[^A-Za-z0-9._-]/g, '_');

export async function boletosPdf(ctx: BoletoCtx, target: { boletoId: string } | { fileId: string }): Promise<{ name: string; pdf: Uint8Array }> {
  let name: string;
  let rows: (typeof boletos.$inferSelect)[];
  if ('boletoId' in target) {
    rows = await ctx.db.select().from(boletos).where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, target.boletoId)));
    if (!rows[0]) throw new NotFoundError('Boleto não encontrado');
    if (!(OPEN as readonly string[]).includes(rows[0].status)) throw new ValidationError('Este boleto não está em aberto');
    name = `boleto-${rows[0].nossoNumero}.pdf`;
  } else {
    const [file] = await ctx.db
      .select({ name: boletoFiles.name, kind: boletoFiles.kind })
      .from(boletoFiles)
      .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), eq(boletoFiles.id, target.fileId)));
    if (!file || file.kind !== 'remessa') throw new NotFoundError('Arquivo de remessa não encontrado');
    rows = await ctx.db
      .select()
      .from(boletos)
      .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.remessaId, target.fileId), inArray(boletos.status, [...OPEN])))
      .orderBy(asc(boletos.nossoNumero));
    if (rows.length === 0) throw new ValidationError('Nenhum boleto em aberto neste arquivo');
    name = `boletos-${safeName(file.name.replace(/\.[^.]+$/, ''))}.pdf`;
  }

  const [settings] = await ctx.db.select().from(billingSettings).where(eq(billingSettings.workspaceId, ctx.workspaceId)).limit(1);
  if (!settings) throw new ValidationError('Configure a cobrança em Configurações › Cobrança');

  const ids = rows.map((b) => b.id);
  const items = await ctx.db
    .select({ boletoId: boletoItems.boletoId, description: boletoItems.description, amount: boletoItems.amount, competence: transactions.feeCompetence })
    .from(boletoItems)
    .leftJoin(transactions, and(eq(transactions.workspaceId, boletoItems.workspaceId), eq(transactions.id, boletoItems.transactionId)))
    .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), inArray(boletoItems.boletoId, ids), eq(boletoItems.active, true)))
    .orderBy(asc(boletoItems.description));
  const remessaIds = [...new Set(rows.map((b) => b.remessaId).filter((v): v is string => Boolean(v)))];
  const files = remessaIds.length
    ? await ctx.db
        .select({ id: boletoFiles.id, summary: boletoFiles.summary, createdAt: boletoFiles.createdAt })
        .from(boletoFiles)
        .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), inArray(boletoFiles.id, remessaIds)))
    : [];
  const issueOf = new Map(files.map((f) => [f.id, (typeof f.summary?.date === 'string' ? f.summary.date : f.createdAt.toISOString().slice(0, 10))]));
  const [office] = await ctx.db
    .select({
      legalName: offices.legalName,
      document: offices.document,
      logo: offices.logo,
      logoType: offices.logoType,
      phone: offices.phone,
      email: offices.email,
      instagram: offices.instagram,
    })
    .from(offices)
    .where(eq(offices.workspaceId, ctx.workspaceId));
  // The office invoice above the ficha (owner, 15/12/2026): logo and contacts from Parâmetros.
  const brand: BoletoBrand = {
    logo: office?.logo && office.logoType ? { bytes: new Uint8Array(office.logo), type: office.logoType } : null,
    color: BRAND_COLOR,
    phone: office?.phone ?? null,
    email: office?.email ?? null,
    instagram: office?.instagram ?? null,
  };
  const payers = await loadPayers(ctx, [...new Set(rows.map((b) => b.clientId))]);

  const data: BoletoPdfData[] = rows.map((b) => {
    const payer = payers.get(b.clientId);
    return {
      beneficiary: { name: office?.legalName?.trim() || ctx.workspaceName, document: office?.document ?? '' },
      agency: settings.agency,
      agencyDv: settings.agencyDv,
      account: settings.account,
      accountDv: settings.accountDv,
      carteira: settings.carteira,
      nossoNumero: b.nossoNumero,
      documentNumber: String(b.nossoNumero).slice(-10),
      issueDate: (b.remessaId && issueOf.get(b.remessaId)) || ctx.today,
      dueDate: b.dueDate,
      amount: b.amount,
      discount: b.discount > 0 ? { amount: b.discount, until: b.dueDate } : null,
      fineBps: settings.fineBps,
      interestMonthlyBps: settings.interestMonthlyBps,
      payer: { name: payer?.name ?? '', document: payer?.document ?? '', address: payer?.address ?? '', zipCode: payer?.zipCode ?? '' },
      items: items.filter((i) => i.boletoId === b.id).map((i) => ({ description: i.description, amount: i.amount })),
      // Competência of the fee in the boleto (as the remessa's "REF MM/AAAA").
      reference: referenceOf(items.find((i) => i.boletoId === b.id && i.competence)?.competence ?? null),
    };
  });
  return { name, pdf: await buildBoletosPdf(data, brand) };
}

