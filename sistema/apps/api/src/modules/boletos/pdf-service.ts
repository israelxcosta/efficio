/**
 * Boletos em PDF (empresa emite): one boleto, or every open boleto of a remessa file.
 *
 * A boleto that went in a remessa is printed from that remessa's own record (agency, account, carteira, amount,
 * due date, discount, fine, payer — audit 15/12/2026, M5/PT-03): the PDF always matches what the bank
 * registered, even after the collection settings changed. Office logo and contacts come from Parâmetros.
 * Files saved in clear before the cipher that do not carry the record fall back to the current settings.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { boletoPdfFileName, MAX_BOLETOS_PER_PDF } from '@effinance/shared';
import { buildZip, uniqueZipNames, type ZipEntry } from '../../lib/zip';
import { boletoFiles, boletoItems, boletos, offices, transactions } from '../../db/schema';
import { isEncrypted } from '../../lib/crypto/field-cipher';
import { executeRows } from '../../lib/sql';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { buildBoletosPdf, type BoletoBrand, type BoletoPdfData } from './boleto-pdf';
import { dailyInterest } from './cnab400-bradesco';
import { parseRemessaRecords, type RemessaRecord } from './remessa-leitura';
import { loadPayers, openFileContent, type BoletoCtx } from './service';
import { loadBillingRow } from './settings';

const OPEN = ['sent', 'registered'] as const;
const referenceOf = (competence: string | null) => (competence ? `REF ${competence.slice(5, 7)}/${competence.slice(0, 4)}` : null);
/** Blue of the Efficio logo (owner, 15/12/2026). */
const BRAND_COLOR = '#004AAD';
const safeName = (v: string) => v.replace(/[^A-Za-z0-9._-]/g, '_');

/** The monthly rate whose daily interest is the one the remessa sent (the current one first). */
function monthlyRateOf(amount: number, perDay: number, current: number): number {
  if (dailyInterest(amount, current) === perDay) return current;
  for (let bps = 0; bps <= 1000; bps++) if (dailyInterest(amount, bps) === perDay) return bps;
  return current;
}

/**
 * "Boletos em aberto" on the invoice (owner, 18/12/2026): the client's receivables past due and unpaid on
 * the day the PDF is made, outside the boleto being printed, summed by competence (the fee's, else the
 * month of the due date).
 */
async function overdueByClient(ctx: BoletoCtx, rows: { id: string; clientId: string }[]) {
  const boletoIds = sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `);
  const clientIds = sql.join([...new Set(rows.map((b) => b.clientId))].map((id) => sql`${id}::uuid`), sql`, `);
  const found = await executeRows<{ client_id: string; boleto_id: string; competence: string; amount: string }>(
    ctx.db,
    sql`select t.contact_id as client_id, b.id as boleto_id,
               coalesce(t.fee_competence, to_char(t.date, 'YYYY-MM')) as competence, sum(t.amount)::text as amount
          from transactions t
          join boletos b on b.workspace_id = t.workspace_id and b.client_id = t.contact_id
         where t.workspace_id = ${ctx.workspaceId} and t.type = 'income' and t.paid = false
           and b.id in (${boletoIds}) and t.contact_id in (${clientIds})
           and t.date < ${ctx.today}::date
           and not exists (select 1 from boleto_items bi
                            where bi.workspace_id = t.workspace_id and bi.transaction_id = t.id and bi.boleto_id = b.id and bi.active)
         group by 1, 2, 3
         order by 3`,
  );
  const byBoleto = new Map<string, { competence: string; amount: number }[]>();
  for (const r of found) {
    const [y, m] = r.competence.split('-');
    const list = byBoleto.get(r.boleto_id) ?? [];
    list.push({ competence: `${m}/${y}`, amount: Number(r.amount) });
    byBoleto.set(r.boleto_id, list);
  }
  return (b: { id: string }) => byBoleto.get(b.id) ?? null;
}

export interface BoletoDownload {
  name: string;
  contentType: 'application/pdf' | 'application/zip';
  content: Uint8Array;
}

/**
 * One boleto: its PDF. A remessa (owner, 18/12/2026): a ZIP with one PDF per open boleto, each named
 * RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf like the single download.
 */
export async function boletosPdf(ctx: BoletoCtx, target: { boletoId: string } | { fileId: string }): Promise<BoletoDownload> {
  let name: string | null = null;
  let rows: (typeof boletos.$inferSelect)[];
  if ('boletoId' in target) {
    rows = await ctx.db.select().from(boletos).where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, target.boletoId)));
    if (!rows[0]) throw new NotFoundError('Boleto não encontrado');
    if (!(OPEN as readonly string[]).includes(rows[0].status)) throw new ValidationError('Este boleto não está em aberto');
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
      .orderBy(asc(boletos.nossoNumero))
      .limit(MAX_BOLETOS_PER_PDF + 1);
    if (rows.length === 0) throw new ValidationError('Nenhum boleto em aberto neste arquivo');
    // One PDF is built on the event loop: bounded (audit 15/12, M4/API-4).
    if (rows.length > MAX_BOLETOS_PER_PDF) {
      throw new ValidationError(
        `Esta remessa tem mais de ${MAX_BOLETOS_PER_PDF} boletos em aberto: o PDF reúne no máximo ${MAX_BOLETOS_PER_PDF}. Baixe os boletos um a um na aba Boletos.`,
      );
    }
    name = `boletos-${safeName(file.name.replace(/\.[^.]+$/, ''))}.zip`;
  }

  const settings = await loadBillingRow(ctx.db, ctx.cipher, ctx.workspaceId);
  if (!settings) throw new ValidationError('Configure a cobrança em Configurações › Cobrança');

  const ids = rows.map((b) => b.id);
  const items = await ctx.db
    .select({ boletoId: boletoItems.boletoId, description: boletoItems.description, amount: boletoItems.amount, competence: transactions.feeCompetence })
    .from(boletoItems)
    .leftJoin(transactions, and(eq(transactions.workspaceId, boletoItems.workspaceId), eq(transactions.id, boletoItems.transactionId)))
    .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), inArray(boletoItems.boletoId, ids), eq(boletoItems.active, true)))
    .orderBy(asc(boletoItems.description));

  // The remessa records of these boletos (decrypted once per file).
  const remessaIds = [...new Set(rows.map((b) => b.remessaId).filter((v): v is string => Boolean(v)))];
  const files = remessaIds.length
    ? await ctx.db
        .select({ id: boletoFiles.id, content: boletoFiles.content, summary: boletoFiles.summary, createdAt: boletoFiles.createdAt })
        .from(boletoFiles)
        .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), inArray(boletoFiles.id, remessaIds)))
    : [];
  const recordsOf = new Map<string, { sealed: boolean; records: Map<number, RemessaRecord> }>();
  for (const f of files) {
    recordsOf.set(f.id, { sealed: isEncrypted(f.content), records: parseRemessaRecords(await openFileContent(ctx.cipher, f.content)) });
  }
  const issueOf = new Map(files.map((f) => [f.id, typeof f.summary?.date === 'string' ? f.summary.date : f.createdAt.toISOString().slice(0, 10)]));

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
  const pendingOf = await overdueByClient(ctx, rows);
  const beneficiary = { name: office?.legalName?.trim() || ctx.workspaceName, document: office?.document ?? '' };

  const data: BoletoPdfData[] = rows.map((b) => {
    const lines = items.filter((i) => i.boletoId === b.id);
    const common = {
      beneficiary,
      nossoNumero: b.nossoNumero,
      documentNumber: String(b.nossoNumero).slice(-10),
      items: lines.map((i) => ({ description: i.description, amount: i.amount })),
      // Competência of the fee in the boleto (as the remessa's "REF MM/AAAA").
      reference: referenceOf(lines.find((i) => i.competence)?.competence ?? null),
      pending: pendingOf(b),
    };
    const file = b.remessaId ? recordsOf.get(b.remessaId) : undefined;
    const rec = file?.records.get(b.nossoNumero);
    if (rec) {
      return {
        ...common,
        agency: rec.agency,
        // The agency DV is not in the remessa: the saved one only while the agency is the same.
        agencyDv: settings.agency === rec.agency ? settings.agencyDv : null,
        account: rec.account,
        accountDv: rec.accountDv,
        carteira: rec.carteira,
        issueDate: rec.issueDate,
        dueDate: rec.dueDate,
        amount: rec.amount,
        discount: rec.discount > 0 ? { amount: rec.discount, until: rec.dueDate } : null,
        fineBps: rec.fineBps,
        interestMonthlyBps: monthlyRateOf(rec.amount, rec.interestPerDay, settings.interestMonthlyBps),
        payer: rec.payer,
      };
    }
    // A sealed remessa always carries its boletos: a missing record means the file was changed.
    if (file?.sealed) throw new ConflictError('O boleto não confere com o arquivo de remessa guardado: não foi impresso.');
    const payer = payers.get(b.clientId);
    return {
      ...common,
      agency: settings.agency,
      agencyDv: settings.agencyDv,
      account: settings.account,
      accountDv: settings.accountDv,
      carteira: settings.carteira,
      issueDate: (b.remessaId && issueOf.get(b.remessaId)) || ctx.today,
      dueDate: b.dueDate,
      amount: b.amount,
      discount: b.discount > 0 ? { amount: b.discount, until: b.dueDate } : null,
      fineBps: settings.fineBps,
      interestMonthlyBps: settings.interestMonthlyBps,
      payer: { name: payer?.name ?? '', document: payer?.document ?? '', address: payer?.address ?? '', zipCode: payer?.zipCode ?? '' },
    };
  });

  // RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf (owner, 18/12/2026).
  const fileNameOf = (i: number) =>
    boletoPdfFileName({
      payerName: payers.get(rows[i]!.clientId)?.name ?? data[i]!.payer.name,
      competence: items.find((it) => it.boletoId === rows[i]!.id && it.competence)?.competence ?? null,
      amount: data[i]!.amount,
      dueDate: data[i]!.dueDate,
    });
  if (name === null) return { name: fileNameOf(0), contentType: 'application/pdf', content: await buildBoletosPdf(data, brand) };
  const names = uniqueZipNames(data.map((_, i) => fileNameOf(i)));
  const entries: ZipEntry[] = [];
  for (const [i, d] of data.entries()) entries.push({ name: names[i]!, data: await buildBoletosPdf([d], brand) });
  return { name, contentType: 'application/zip', content: buildZip(entries) };
}
