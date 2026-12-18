// Boletos Bradesco em lote: the preview (open receivables by client and due date) and the remessa file.
// No Node-only imports: the browser demo runs this module.

import { and, asc, between, desc, eq, gte, inArray, isNull, lte, notExists, sql } from 'drizzle-orm';
import {
  addDays,
  boletoListQuerySchema,
  boletoPreviewQuerySchema,
  generateRemessaSchema,
  type Boleto,
  type BoletoFile,
  type BoletoListResponse,
  type BoletoPreview,
  type BoletoPreviewResponse,
  type BoletoProblem,
  type GenerateRemessaResponse,
  MAX_BOLETO_AMOUNT,
} from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { boletoFiles, boletoItems, boletos, billingSettings, contacts, offices, transactions } from '../../db/schema';
import { groupBy } from '../../lib/collections';
import { sha256Hex } from '../../lib/crypto/encoding';
import { isEncrypted, type FieldCipher } from '../../lib/crypto/field-cipher';
import { AppError, ValidationError, NotFoundError } from '../../lib/errors';
import type { ScopedContext } from '../../lib/scoped-context';
import { executeRows, inChunks } from '../../lib/sql';
import { boletoMessages, bradescoNossoNumeroDv, buildRemessa, remessaFileName, type RemessaBoleto } from './cnab400-bradesco';
import { loadBillingRow, sealBankFields } from './settings';

export type BoletoCtx = Pick<ScopedContext, 'db' | 'workspaceId' | 'cipher' | 'today' | 'userId' | 'userName'> & { workspaceName: string };

type PreviewQuery = z.output<typeof boletoPreviewQuerySchema>;
type ListQuery = z.output<typeof boletoListQuerySchema>;
type RemessaInput = z.output<typeof generateRemessaSchema>;

const PAYER_FIELDS = ['document', 'zipCode', 'street', 'number', 'complement', 'district'] as const;
const NOT_CONFIGURED = 'Configure a cobrança em Configurações › Cobrança';
const NOTHING_TO_SEND = 'Nenhum boleto novo para gerar: confira a seleção e os pendentes de cada cliente';
const MAX_NOSSO_NUMERO = 99_999_999_999;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Conteúdo dos arquivos (remessa/retorno): CPF/CNPJ e endereço dos pagadores, cifrados com a chave do escritório
// (audit 15/12/2026, H3/DADOS15-1). Rows written before this change hold clear text and are still read.
// ---------------------------------------------------------------------------

const FILE_TABLE = 'boleto_files';
const FILE_COLUMN = 'content';

/** A stored file that does not decrypt (changed outside the system). */
export class BoletoFileUnreadableError extends AppError {
  constructor() {
    super(409, 'boleto_file_unreadable', 'O arquivo guardado não pôde ser conferido (foi alterado fora do sistema).');
  }
}

export async function sealFileContent(cipher: Pick<FieldCipher, 'encrypt'>, content: string): Promise<string> {
  return (await cipher.encrypt(FILE_TABLE, FILE_COLUMN, content))!;
}

/** The file content in clear; a legacy row (clear text, starts with the CNAB header "0") is returned as is. */
export async function openFileContent(cipher: Pick<FieldCipher, 'decrypt'>, content: string): Promise<string> {
  if (!isEncrypted(content)) return content;
  try {
    return (await cipher.decrypt(FILE_TABLE, FILE_COLUMN, content))!;
  } catch {
    throw new BoletoFileUnreadableError();
  }
}

/** Seals a few files written in clear before the cipher (called by the writes that already hold the settings lock). */
export async function sealLegacyFiles(ctx: Pick<BoletoCtx, 'db' | 'workspaceId' | 'cipher'>, limit = 50): Promise<void> {
  const legacy = await ctx.db
    .select({ id: boletoFiles.id, content: boletoFiles.content })
    .from(boletoFiles)
    .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), sql`${boletoFiles.content} not like 'v1.%'`))
    .limit(limit);
  for (const f of legacy) {
    await ctx.db
      .update(boletoFiles)
      .set({ content: await sealFileContent(ctx.cipher, f.content) })
      .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), eq(boletoFiles.id, f.id)));
  }
}

type Payer = { name: string; document: string; zipCode: string; address: string };

const monthLabel = (competence: string | null) => (competence ? `${competence.slice(5, 7)}/${competence.slice(0, 4)}` : '');
const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');

function addressOf(c: { street: string | null; number: string | null; complement: string | null; district: string | null }): string {
  const street = (c.street ?? '').trim();
  if (!street) return '';
  const number = (c.number ?? '').trim();
  const complement = (c.complement ?? '').trim();
  const district = (c.district ?? '').trim();
  let out = street;
  if (number) out += `, ${number}`;
  if (complement) out += ` ${complement}`;
  if (district) out += ` - ${district}`;
  return out.slice(0, 40);
}

function problemsOf(payer: Payer): BoletoProblem[] {
  const out: BoletoProblem[] = [];
  const doc = digits(payer.document).length;
  if (doc !== 11 && doc !== 14) out.push('no_document');
  if (digits(payer.zipCode).length !== 8) out.push('no_zip');
  if (!payer.address) out.push('no_address');
  return out;
}

/** The payers (clients of this office only) with their contact data decrypted like clients/service › toClient. */
export async function loadPayers(ctx: BoletoCtx, clientIds: string[]): Promise<Map<string, Payer>> {
  const out = new Map<string, Payer>();
  for (const chunk of inChunks(clientIds)) {
    const rows = await ctx.db
      .select({
        id: contacts.id,
        name: contacts.name,
        document: contacts.document,
        zipCode: contacts.zipCode,
        street: contacts.street,
        number: contacts.number,
        complement: contacts.complement,
        district: contacts.district,
      })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, ctx.workspaceId), eq(contacts.kind, 'client'), inArray(contacts.id, chunk)));
    for (const row of rows) {
      const plain = await ctx.cipher.decryptFields('contacts', row, PAYER_FIELDS);
      out.set(row.id, {
        name: plain.name,
        document: digits(plain.document),
        zipCode: digits(plain.zipCode),
        address: addressOf(plain),
      });
    }
  }
  return out;
}

/** What a boleto is made of, plus the competence that goes in the first message. */
type Group = BoletoPreview & { reference: string };

async function buildPreview(ctx: BoletoCtx, query: PreviewQuery): Promise<Group[]> {
  const where = [
    eq(transactions.workspaceId, ctx.workspaceId),
    eq(transactions.type, 'income'),
    eq(transactions.paid, false),
    isNull(transactions.lateFeeOf),
    isNull(transactions.creditCardId),
    between(transactions.date, query.from, query.to),
    // A receivable already in an active boleto never enters again.
    notExists(
      ctx.db
        .select({ one: sql`1` })
        .from(boletoItems)
        .where(
          and(
            eq(boletoItems.workspaceId, transactions.workspaceId),
            eq(boletoItems.transactionId, transactions.id),
            eq(boletoItems.active, true),
          ),
        ),
    ),
  ];
  const clientIds = query.clientIds;
  if (clientIds && clientIds.length === 0) return [];
  if (clientIds) where.push(inArray(transactions.contactId, clientIds));
  const rows = await ctx.db
    .select({
      id: transactions.id,
      contactId: transactions.contactId,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      feeKind: transactions.feeKind,
      feeCompetence: transactions.feeCompetence,
      employees: transactions.employees,
      feeDiscountBps: transactions.feeDiscountBps,
    })
    .from(transactions)
    .innerJoin(
      contacts,
      and(eq(contacts.workspaceId, transactions.workspaceId), eq(contacts.id, transactions.contactId), eq(contacts.kind, 'client')),
    )
    .where(and(...where))
    .orderBy(asc(transactions.date), asc(transactions.description), asc(transactions.id));
  const payers = await loadPayers(ctx, [...new Set(rows.map((r) => r.contactId!))]);

  const rank = (kind: string | null) => (kind === 'fee' ? 0 : kind === 'employees' ? 1 : 2);
  const groups: Group[] = [];
  for (const list of groupBy(rows, (r) => `${r.contactId}:${r.date}`).values()) {
    const first = list[0]!;
    const payer = payers.get(first.contactId!);
    if (!payer) continue;
    const sorted = [...list].sort((a, b) => rank(a.feeKind) - rank(b.feeKind));
    const lines = sorted.map((r) => ({
      transactionId: r.id,
      amount: r.amount,
      description:
        r.feeKind === 'fee'
          ? `Honorário ${monthLabel(r.feeCompetence)}`
          : r.feeKind === 'employees'
            ? `Empregados (${r.employees ?? 0}) ${monthLabel(r.feeCompetence)}`
            : r.description,
    }));
    const fee = sorted.find((r) => r.feeKind === 'fee');
    const amount = lines.reduce((sum, l) => sum + l.amount, 0);
    const discount = sorted.reduce(
      (sum, r) => sum + (r.feeKind === 'fee' && r.feeDiscountBps ? Math.round((r.amount * r.feeDiscountBps) / 10000) : 0),
      0,
    );
    groups.push({
      key: `${first.contactId}:${first.date}`,
      client: { id: first.contactId!, name: payer.name },
      dueDate: first.date,
      amount,
      discount,
      lines,
      problems: [
        ...problemsOf(payer),
        ...(first.date < ctx.today ? (['past_due'] as const) : []),
        // The barcode carries 10 digits: a bigger boleto is never sent (nor truncated) — audit 15/12, API-7.
        ...(amount > MAX_BOLETO_AMOUNT ? (['amount_too_high'] as const) : []),
      ],
      reference: fee ? `REF ${monthLabel(fee.feeCompetence)}` : '',
    });
  }
  return groups.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.client.name.localeCompare(b.client.name, 'pt-BR') || a.key.localeCompare(b.key));
}

export async function previewBoletos(ctx: BoletoCtx, query: PreviewQuery): Promise<BoletoPreviewResponse> {
  const items = (await buildPreview(ctx, query)).map(({ reference: _reference, ...item }) => item);
  return { items, total: items.reduce((sum, i) => sum + i.amount, 0) };
}

/** Boletos whose baixa was requested and that no remessa carries yet (`cancel_sent_file_id` is set when one does). */
async function pendingCancellations(ctx: BoletoCtx) {
  return executeRows<{ id: string; client_id: string; nosso_numero: string; due_date: string; amount: string }>(
    ctx.db,
    sql`select b.id, b.client_id, b.nosso_numero, b.due_date::text as due_date, b.amount
        from boletos b
        where b.workspace_id = ${ctx.workspaceId} and b.status = 'cancel_requested'
          and b.cancel_sent_file_id is null
        order by b.nosso_numero`,
  );
}

export async function officeCompanyName(ctx: BoletoCtx): Promise<string> {
  const [row] = await ctx.db.select({ legalName: offices.legalName }).from(offices).where(eq(offices.workspaceId, ctx.workspaceId));
  return row?.legalName?.trim() || ctx.workspaceName;
}

const TEST_PAYERS = 10;

/** A CPF with valid check digits from nine digits (fictitious payers of the homologation file). */
function fakeCpf(base: string): string {
  const check = (digits: string) => {
    const weight = digits.length + 1;
    const sum = [...digits].reduce((acc, d, i) => acc + Number(d) * (weight - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const d1 = check(base);
  return `${base}${d1}${check(base + d1)}`;
}

/**
 * The ".TST" file for the bank's "Cobrança Teste" homologation: up to 10 fictitious payers built from the
 * saved settings. Nothing is written and no counter moves (nosso números 1..10 never leave this file).
 */
/** The fictitious payers of the homologation file (also printed by the test PDF): nosso número 1..10, due today + 10. */
export function testBoletos(today: string): RemessaBoleto[] {
  const dueDate = addDays(today, 10);
  return Array.from({ length: TEST_PAYERS }, (_, i) => {
    const n = i + 1;
    const amount = 10000 + n * 1500;
    const msg = boletoMessages([{ description: 'Honorários teste', amount }]);
    return {
      occurrence: '01',
      nossoNumero: n,
      documentNumber: String(n),
      dueDate,
      issueDate: today,
      amount,
      discount: 0,
      payer: {
        document: fakeCpf(String(111_444_770 + n).padStart(9, '0')),
        name: `PAGADOR TESTE ${n}`,
        address: 'RUA TESTE, 100 - CENTRO',
        zipCode: '01310100',
      },
      firstMessage: 'TESTE',
      summary: msg.summary,
      messages: msg.lines,
    };
  });
}

export async function buildTestFile(ctx: BoletoCtx): Promise<{ name: string; content: string }> {
  const settings = await loadBillingRow(ctx.db, ctx.cipher, ctx.workspaceId);
  if (!settings) throw new ValidationError(NOT_CONFIGURED);
  const boletosOut = testBoletos(ctx.today);
  const content = buildRemessa({
    company: { code: settings.companyCode, name: await officeCompanyName(ctx) },
    account: { agency: settings.agency, account: settings.account, accountDv: settings.accountDv, carteira: settings.carteira },
    issuer: settings.issuer,
    sequence: settings.nextRemessaSeq,
    date: ctx.today,
    fineBps: settings.fineBps,
    interestMonthlyBps: settings.interestMonthlyBps,
    test: true,
    boletos: boletosOut,
  });
  return { name: remessaFileName(ctx.today, 1, true), content };
}

export async function generateRemessa(ctx: BoletoCtx, input: RemessaInput): Promise<GenerateRemessaResponse> {
  // The settings row is locked until COMMIT: two generations never reuse a nosso número or a sequence.
  const settings = await loadBillingRow(ctx.db, ctx.cipher, ctx.workspaceId, true);
  if (!settings) throw new ValidationError(NOT_CONFIGURED);

  // The candidate receivables are locked before they are read (audit 15/12, M3/API-1): an edit that started
  // first is waited for (and its new value is read); one that comes later waits and then sees the boleto
  // (assertNotInActiveBoleto locks the same rows). Ordered by id: no deadlock between two lockers.
  const clientIds = [...new Set(input.keys.map((k) => k.split(':')[0] ?? ''))].filter((id) => UUID.test(id));
  if (clientIds.length > 0) {
    await ctx.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.workspaceId, ctx.workspaceId),
          eq(transactions.type, 'income'),
          eq(transactions.paid, false),
          between(transactions.date, input.from, input.to),
          inArray(transactions.contactId, clientIds),
        ),
      )
      .orderBy(asc(transactions.id))
      .for('update');
  }

  // What changed since the preview counts: the groups are read again under the lock.
  const wanted = new Set(input.keys);
  const groups = (await buildPreview(ctx, input)).filter((g) => wanted.has(g.key) && g.problems.length === 0);
  const cancellations = await pendingCancellations(ctx);
  if (groups.length === 0 && cancellations.length === 0) throw new ValidationError(NOTHING_TO_SEND);

  if (settings.nextNossoNumero + groups.length - 1 > MAX_NOSSO_NUMERO) {
    throw new ValidationError('Os nosso números do convênio acabaram: ajuste o próximo número em Configurações › Cobrança');
  }
  const [{ done = 0 } = {}] = await executeRows<{ done: number }>(
    ctx.db,
    sql`select count(*)::int as done from boleto_files
        where workspace_id = ${ctx.workspaceId} and kind = 'remessa' and summary->>'date' = ${ctx.today}`,
  );
  if (done + 1 >= 100) throw new ValidationError('Limite de 99 arquivos de remessa por dia atingido: tente amanhã');
  const name = remessaFileName(ctx.today, done + 1);

  const firstNosso = settings.nextNossoNumero;
  const payers = await loadPayers(ctx, [...new Set([...groups.map((g) => g.client.id), ...cancellations.map((c) => c.client_id)])]);
  const toPayer = (clientId: string) => {
    const p = payers.get(clientId);
    return { document: p?.document ?? '', name: p?.name ?? '', address: p?.address ?? '', zipCode: p?.zipCode ?? '' };
  };

  const boletosOut: RemessaBoleto[] = groups.map((g, i) => {
    const nossoNumero = Number(firstNosso) + i;
    const msg = boletoMessages(g.lines.map((l) => ({ description: l.description, amount: l.amount })));
    return {
      occurrence: '01',
      nossoNumero,
      documentNumber: String(nossoNumero).slice(-10),
      dueDate: g.dueDate,
      issueDate: ctx.today,
      amount: g.amount,
      discount: g.discount,
      payer: toPayer(g.client.id),
      firstMessage: g.reference,
      summary: msg.summary,
      messages: msg.lines,
    };
  });
  for (const c of cancellations) {
    boletosOut.push({
      occurrence: '02',
      nossoNumero: Number(c.nosso_numero),
      documentNumber: String(c.nosso_numero).slice(-10),
      dueDate: c.due_date,
      issueDate: ctx.today,
      amount: Number(c.amount),
      discount: 0,
      payer: toPayer(c.client_id),
      firstMessage: '',
      summary: '',
      messages: ['', '', '', ''],
    });
  }

  const content = buildRemessa({
    company: { code: settings.companyCode, name: await officeCompanyName(ctx) },
    account: { agency: settings.agency, account: settings.account, accountDv: settings.accountDv, carteira: settings.carteira },
    issuer: settings.issuer,
    sequence: settings.nextRemessaSeq,
    date: ctx.today,
    fineBps: settings.fineBps,
    interestMonthlyBps: settings.interestMonthlyBps,
    boletos: boletosOut,
  });
  const total = groups.reduce((sum, g) => sum + g.amount, 0);

  await ctx.db
    .update(billingSettings)
    .set({
      // A row saved before the cipher (0048) is sealed here: its next write must carry the encrypted values.
      ...(await sealBankFields(ctx.cipher, settings)),
      nextNossoNumero: Number(firstNosso) + groups.length,
      nextRemessaSeq: settings.nextRemessaSeq + 1,
      updatedAt: new Date(),
    })
    .where(eq(billingSettings.workspaceId, ctx.workspaceId));

  const [file] = await ctx.db
    .insert(boletoFiles)
    .values({
      workspaceId: ctx.workspaceId,
      kind: 'remessa',
      name,
      sequence: settings.nextRemessaSeq,
      content: await sealFileContent(ctx.cipher, content),
      sha256: await sha256Hex(content),
      summary: { date: ctx.today, boletos: groups.length, total, cancelled: cancellations.length, from: input.from, to: input.to },
      createdBy: ctx.userId,
      createdByName: ctx.userName,
    })
    .returning({ id: boletoFiles.id });

  for (const chunk of inChunks(cancellations.map((c) => c.id))) {
    await ctx.db
      .update(boletos)
      .set({ cancelSentFileId: file!.id })
      .where(and(eq(boletos.workspaceId, ctx.workspaceId), inArray(boletos.id, chunk)));
  }
  for (const [i, g] of groups.entries()) {
    const [boleto] = await ctx.db
      .insert(boletos)
      .values({
        workspaceId: ctx.workspaceId,
        clientId: g.client.id,
        nossoNumero: Number(firstNosso) + i,
        dueDate: g.dueDate,
        amount: g.amount,
        discount: g.discount,
        status: 'sent',
        remessaId: file!.id,
      })
      .returning({ id: boletos.id });
    await ctx.db.insert(boletoItems).values(
      g.lines.map((l) => ({
        workspaceId: ctx.workspaceId,
        boletoId: boleto!.id,
        transactionId: l.transactionId,
        amount: l.amount,
        description: l.description,
        active: true,
      })),
    );
  }
  await sealLegacyFiles(ctx);
  return { fileId: file!.id, name, boletos: groups.length, total };
}

/** The remessa and retorno files, newest first. Never selects `content` (it is only served by the download). */
export async function listBoletoFiles(ctx: Pick<BoletoCtx, 'db' | 'workspaceId'>): Promise<{ items: BoletoFile[] }> {
  const rows = await ctx.db
    .select({
      id: boletoFiles.id,
      kind: boletoFiles.kind,
      name: boletoFiles.name,
      sequence: boletoFiles.sequence,
      summary: boletoFiles.summary,
      createdByName: boletoFiles.createdByName,
      createdAt: boletoFiles.createdAt,
    })
    .from(boletoFiles)
    .where(eq(boletoFiles.workspaceId, ctx.workspaceId))
    .orderBy(desc(boletoFiles.createdAt), desc(boletoFiles.id))
    .limit(200);
  return { items: rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })) };
}

export async function getBoletoFile(ctx: Pick<BoletoCtx, 'db' | 'workspaceId' | 'cipher'>, id: string): Promise<{ name: string; content: string }> {
  const [row] = await ctx.db
    .select({ name: boletoFiles.name, kind: boletoFiles.kind, content: boletoFiles.content })
    .from(boletoFiles)
    .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), eq(boletoFiles.id, id)));
  if (!row) throw new NotFoundError('Arquivo não encontrado');
  let content = await openFileContent(ctx.cipher, row.content);
  // Remessas generated before 18/12/2026 end with a 0x1A after the trailer, which the Net Empresa refuses
  // ("tamanho do registro inválido"): they are served without it, so the file can be downloaded and sent again.
  if (row.kind === 'remessa' && content.endsWith('\r\n\x1A')) content = content.slice(0, -1);
  return { name: row.name, content };
}

// ---------------------------------------------------------------------------
// Lista, pedido de baixa e trava dos lançamentos
// ---------------------------------------------------------------------------

const ACTIVE_STATUSES = ['sent', 'registered', 'cancel_requested'] as const;
const PAGE_SIZE = 50;

export const nossoNumeroLabel = (carteira: string, n: number) => `${String(n).padStart(11, '0')}-${bradescoNossoNumeroDv(carteira, n)}`;

async function carteiraOf(db: DbExecutor, workspaceId: string): Promise<string> {
  const [row] = await db.select({ carteira: billingSettings.carteira }).from(billingSettings).where(eq(billingSettings.workspaceId, workspaceId));
  return row?.carteira ?? '09';
}

export async function listBoletos(ctx: Pick<BoletoCtx, 'db' | 'workspaceId'>, query: ListQuery): Promise<BoletoListResponse> {
  const where = and(
    eq(boletos.workspaceId, ctx.workspaceId),
    query.status ? eq(boletos.status, query.status) : undefined,
    query.from ? gte(boletos.dueDate, query.from) : undefined,
    query.to ? lte(boletos.dueDate, query.to) : undefined,
    query.clientId ? eq(boletos.clientId, query.clientId) : undefined,
  );
  const [{ total = 0 } = {}] = await ctx.db.select({ total: sql<number>`count(*)::int` }).from(boletos).where(where);
  const rows = await ctx.db
    .select({ b: boletos, clientName: contacts.name })
    .from(boletos)
    .innerJoin(contacts, and(eq(contacts.workspaceId, boletos.workspaceId), eq(contacts.id, boletos.clientId)))
    .where(where)
    .orderBy(desc(boletos.nossoNumero))
    .limit(PAGE_SIZE)
    .offset((query.page - 1) * PAGE_SIZE);
  if (rows.length === 0) return { items: [], total };
  const items = await ctx.db
    .select({
      boletoId: boletoItems.boletoId,
      transactionId: boletoItems.transactionId,
      description: boletoItems.description,
      amount: boletoItems.amount,
      competence: transactions.feeCompetence,
    })
    .from(boletoItems)
    .leftJoin(transactions, and(eq(transactions.workspaceId, boletoItems.workspaceId), eq(transactions.id, boletoItems.transactionId)))
    .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), inArray(boletoItems.boletoId, rows.map((r) => r.b.id))))
    .orderBy(asc(boletoItems.description));
  const linesOf = groupBy(items, (i) => i.boletoId);
  const carteira = await carteiraOf(ctx.db, ctx.workspaceId);
  return {
    items: rows.map(
      ({ b, clientName }): Boleto => ({
        id: b.id,
        nossoNumero: nossoNumeroLabel(carteira, b.nossoNumero),
        client: { id: b.clientId, name: clientName },
        dueDate: b.dueDate,
        amount: b.amount,
        discount: b.discount,
        status: b.status,
        reasons: b.reasons ?? [],
        paidAt: b.paidAt,
        paidAmount: b.paidAmount,
        competence: (linesOf.get(b.id) ?? []).find((i) => i.competence)?.competence ?? null,
        lines: (linesOf.get(b.id) ?? []).map((i) => ({ transactionId: i.transactionId, description: i.description, amount: i.amount })),
      }),
    ),
    total,
  };
}

/**
 * A remessa the bank refused as a whole (no retorno ever comes): the boletos of that file still `sent`
 * become `rejected` and their receivables are freed. Registered/paid ones are untouched.
 */
export async function rejectRemessa(ctx: Pick<BoletoCtx, 'db' | 'workspaceId'>, fileId: string): Promise<{ rejected: number; name: string }> {
  const [file] = await ctx.db
    .select({ kind: boletoFiles.kind, name: boletoFiles.name })
    .from(boletoFiles)
    .where(and(eq(boletoFiles.workspaceId, ctx.workspaceId), eq(boletoFiles.id, fileId)))
    .limit(1);
  if (!file) throw new NotFoundError('Arquivo não encontrado');
  if (file.kind !== 'remessa') throw new ValidationError('Só um arquivo de remessa pode ser marcado como recusado');
  const sent = await ctx.db
    .select({ id: boletos.id })
    .from(boletos)
    .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.remessaId, fileId), eq(boletos.status, 'sent')))
    .for('update');
  const ids = sent.map((b) => b.id);
  for (const chunk of inChunks(ids)) {
    await ctx.db
      .update(boletos)
      .set({ status: 'rejected' })
      .where(and(eq(boletos.workspaceId, ctx.workspaceId), inArray(boletos.id, chunk), eq(boletos.status, 'sent')));
    await ctx.db
      .update(boletoItems)
      .set({ active: false })
      .where(and(eq(boletoItems.workspaceId, ctx.workspaceId), inArray(boletoItems.boletoId, chunk)));
  }
  return { rejected: ids.length, name: file.name };
}

/**
 * Pede a baixa de um boleto: a próxima remessa leva a ocorrência 02. Vale para o que o banco já tem
 * (enviado, registrado) e de novo para uma baixa que o banco recusou (volta a registrado).
 */
export async function requestCancel(ctx: Pick<BoletoCtx, 'db' | 'workspaceId'>, id: string): Promise<{ id: string; status: 'cancel_requested' }> {
  const [row] = await ctx.db
    .select({ status: boletos.status })
    .from(boletos)
    .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, id)))
    .limit(1)
    .for('update');
  if (!row) throw new NotFoundError('Boleto não encontrado');
  if (!(ACTIVE_STATUSES as readonly string[]).includes(row.status)) {
    throw new ValidationError('Só dá para pedir a baixa de um boleto enviado, registrado ou com baixa pedida');
  }
  await ctx.db
    .update(boletos)
    .set({ status: 'cancel_requested', cancelRequestedAt: new Date(), cancelSentFileId: null })
    .where(and(eq(boletos.workspaceId, ctx.workspaceId), eq(boletos.id, id)));
  return { id, status: 'cancel_requested' };
}

/**
 * Barra editar valor, vencimento ou cliente (`edit`) e excluir (`delete`) um lançamento que está num
 * boleto ativo (enviado, registrado ou com baixa pedida): o banco cobra o valor que foi para a remessa.
 * Peça a baixa e espere o retorno 09 para liberar. Marcar como pago não passa por aqui.
 */
export async function assertNotInActiveBoleto(
  db: DbExecutor,
  workspaceId: string,
  transactionIds: string[],
  change: 'edit' | 'delete',
): Promise<void> {
  if (transactionIds.length === 0) return;
  // The receivables are locked first (audit 15/12, M3/API-1): a remessa being generated holds them until
  // COMMIT, so this check waits and then sees its boleto instead of letting the value change under it.
  for (const chunk of inChunks([...new Set(transactionIds)].sort())) {
    await executeRows(
      db,
      sql`select id from transactions
          where workspace_id = ${workspaceId} and id in (${sql.join(chunk.map((t) => sql`${t}`), sql`, `)})
          order by id for update`,
    );
  }
  const hits: { nosso_numero: string }[] = [];
  for (const chunk of inChunks(transactionIds)) {
    hits.push(
      ...(await executeRows<{ nosso_numero: string }>(
        db,
        sql`select b.nosso_numero from boleto_items i
            join boletos b on b.workspace_id = i.workspace_id and b.id = i.boleto_id
            where i.workspace_id = ${workspaceId} and i.active
              and i.transaction_id in (${sql.join(chunk.map((t) => sql`${t}`), sql`, `)})
              and b.status in ('sent', 'registered', 'cancel_requested')
            order by b.nosso_numero limit 1`,
      )),
    );
  }
  const first = hits[0];
  if (!first) return;
  const label = nossoNumeroLabel(await carteiraOf(db, workspaceId), Number(first.nosso_numero));
  const what = change === 'edit' ? 'alterar o valor, o vencimento ou o cliente' : 'excluir';
  throw new ValidationError(
    `Este lançamento está no boleto ${label}: peça a baixa do boleto e espere o retorno do banco antes de ${what}`,
  );
}
