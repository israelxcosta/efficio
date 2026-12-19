import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  addDays,
  addMonths,
  buildOccurrenceDates,
  occurrenceDate,
  parseISODate,
  type Frequency,
  type ISODate,
  DISCOUNT_CATEGORY,
  earnsDiscount,
  LATE_FEE_CATEGORY,
  LATE_FEE_KIND_LABELS,
  LATE_FEE_KINDS,
  minISO,
  splitInstallments,
  type AnticipateInstallmentsInput,
  type LateFeeKind,
  type SeriesScope,
  type SetPaidInput,
  type Transaction,
  type TransactionInputParsed,
  type TransactionListResponse,
  type TransactionSortField,
  type transactionQuerySchema,
  type transactionUpdateSchema,
} from '@effinance/shared';
import type { PartialPaymentInput } from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import {
  accounts,
  categories,
  contacts,
  creditCards,
  recurrences,
  transactions,
  type CreditCardRow,
  type NewTransactionRow,
  type RecurrenceTemplate,
  type TransactionRow,
} from '../../db/schema';
import { today } from '../../lib/clock';
import { ValidationError } from '../../lib/errors';
import { countAll, foldedText, likePattern, sumOf } from '../../lib/sql';
import {
  getAccountOrThrow,
  getTransactionOrThrow,
  validateTransactionRefs,
} from '../common/ownership';
import { toTransactions } from './mapper';
import { encryptNotes } from './notes';
import {
  ensureMaterialized,
  invoiceMonthFor,
  seriesInvoiceMonthFor,
  materializationHorizon,
  materializeSeries,
  occurrenceRow,
} from './series';
import { assertNotInActiveBoleto } from '../boletos/service';
import { deleteTransfer } from '../transfers/service';
import { addTombstones } from '../imports/writer';
import { ensureCategoryPath } from '../categories/service';

type TransactionQuery = z.output<typeof transactionQuerySchema>;
type TransactionUpdate = z.output<typeof transactionUpdateSchema>;

/** Default payment date when marking as paid: the due date, or today if it is still in the future. */
export function defaultPaidAt(date: string): string {
  return minISO(date, today());
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * Unpaid and past due. Card purchases are judged by their invoice due date (not the purchase
 * date), mirroring `isOverdue` in the mapper.
 */
export function overdueCondition(now: string): SQL {
  const month = transactions.invoiceMonth;
  return sql`(not ${transactions.paid} and ${transactions.type} <> 'transfer' and (
    (${transactions.creditCardId} is null and ${transactions.date} < ${now})
    or (${month} is not null and exists (
      select 1 from ${creditCards} cc
      where cc.id = ${transactions.creditCardId}
        and make_date(
          split_part(${month}, '-', 1)::int,
          split_part(${month}, '-', 2)::int,
          least(cc.due_day, extract(day from (to_date(${month} || '-01', 'YYYY-MM-DD') + interval '1 month' - interval '1 day'))::int)
        ) < ${now}::date
    ))
  ))`;
}

function buildFilters(workspaceId: string, q: TransactionQuery): SQL[] {
  const now = today();
  const where: SQL[] = [eq(transactions.workspaceId, workspaceId)];
  if (q.type) where.push(eq(transactions.type, q.type));
  if (q.from) where.push(gte(transactions.date, q.from));
  if (q.to) where.push(lte(transactions.date, q.to));
  if (q.status === 'paid') where.push(eq(transactions.paid, true));
  if (q.status === 'pending') where.push(eq(transactions.paid, false));
  if (q.status === 'overdue') where.push(overdueCondition(now));
  if (q.accountId) {
    where.push(or(eq(transactions.accountId, q.accountId), eq(transactions.toAccountId, q.accountId))!);
  }
  if (q.creditCardId) where.push(eq(transactions.creditCardId, q.creditCardId));
  if (q.categoryId === 'none') where.push(isNull(transactions.categoryId));
  else if (q.categoryId) {
    where.push(or(eq(transactions.categoryId, q.categoryId), eq(transactions.subcategoryId, q.categoryId))!);
  }
  if (q.contactId) where.push(eq(transactions.contactId, q.contactId));
  if (q.recurrenceKind) where.push(eq(transactions.recurrenceKind, q.recurrenceKind));
  if (q.origin) where.push(eq(transactions.origin, q.origin));
  if (q.search) {
    const pattern = likePattern(q.search);
    // Notes are encrypted, so only the description is searchable.
    where.push(ilike(transactions.description, pattern));
  }
  return where;
}

/**
 * ORDER BY of the lists (`sort`). Texts compare without case or accents; category, contact and
 * account are looked up by id (names are not encrypted) and rows without one go last either way.
 * Ties go by date, then creation, so pages never shuffle.
 */
function transactionOrder(sort: TransactionQuery['sort']): SQL[] {
  const [field, dir] = sort.split('_') as [TransactionSortField, 'asc' | 'desc'];
  const by = (expr: SQL) => (dir === 'asc' ? sql`${expr} asc nulls last` : sql`${expr} desc nulls last`);
  const chronological = [asc(transactions.date), asc(transactions.createdAt)];
  switch (field) {
    case 'date':
      return dir === 'asc' ? chronological : [desc(transactions.date), desc(transactions.createdAt)];
    case 'amount':
      return [by(sql`${transactions.amount}`), ...chronological];
    case 'description':
      return [by(foldedText(transactions.description)), ...chronological];
    case 'category':
      return [
        by(foldedText(sql`(select c.name from ${categories} c where c.id = ${transactions.categoryId})`)),
        by(foldedText(sql`(select s.name from ${categories} s where s.id = ${transactions.subcategoryId})`)),
        ...chronological,
      ];
    case 'contact':
      return [by(foldedText(sql`(select ct.name from ${contacts} ct where ct.id = ${transactions.contactId})`)), ...chronological];
    case 'account':
      // As the list shows it: the card of a card purchase, else the account.
      return [
        by(
          foldedText(
            sql`coalesce((select cc.name from ${creditCards} cc where cc.id = ${transactions.creditCardId}), (select a.name from ${accounts} a where a.id = ${transactions.accountId}))`,
          ),
        ),
        ...chronological,
      ];
  }
}

export async function listTransactions(
  db: DbExecutor,
  workspaceId: string,
  q: TransactionQuery,
): Promise<TransactionListResponse> {
  await ensureMaterialized(db, workspaceId, q.to);
  const where = and(...buildFilters(workspaceId, q));
  const now = today();

  const order = transactionOrder(q.sort);

  const [rows, [summary]] = await Promise.all([
    db
      .select()
      .from(transactions)
      .where(where)
      .orderBy(...order)
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize),
    db
      .select({
        count: countAll(),
        total: sumOf(transactions.amount),
        paid: sumOf(sql`case when ${transactions.paid} then ${transactions.amount} else 0 end`),
        pending: sumOf(sql`case when not ${transactions.paid} then ${transactions.amount} else 0 end`),
        overdue: sumOf(sql`case when ${overdueCondition(now)} then ${transactions.amount} else 0 end`),
        overdueCount: sumOf(sql`case when ${overdueCondition(now)} then 1 else 0 end`),
        income: sumOf(sql`case when ${transactions.type} = 'income' then ${transactions.amount} else 0 end`),
        expense: sumOf(sql`case when ${transactions.type} = 'expense' then ${transactions.amount} else 0 end`),
      })
      .from(transactions)
      .where(where),
  ]);

  return {
    items: await toTransactions(db, rows),
    total: summary?.count ?? 0,
    page: q.page,
    pageSize: q.pageSize,
    summary: {
      count: summary?.count ?? 0,
      total: summary?.total ?? 0,
      paid: summary?.paid ?? 0,
      pending: summary?.pending ?? 0,
      overdue: summary?.overdue ?? 0,
      overdueCount: summary?.overdueCount ?? 0,
      income: summary?.income ?? 0,
      expense: summary?.expense ?? 0,
    },
  };
}

export async function getTransaction(db: DbExecutor, workspaceId: string, id: string): Promise<Transaction> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  const [dto] = await toTransactions(db, [row]);
  return dto!;
}

// ---------------------------------------------------------------------------
// Create (single, installments, recurring, fixed)
// ---------------------------------------------------------------------------

export async function createTransaction(
  db: DbExecutor,
  workspaceId: string,
  input: TransactionInputParsed,
): Promise<Transaction[]> {
  // A category split becomes one linked transaction (or series) per part.
  const parts = input.splits ?? [
    { categoryId: input.categoryId, subcategoryId: input.subcategoryId, amount: input.amount },
  ];
  let card: Awaited<ReturnType<typeof validateTransactionRefs>>['card'] = null;
  for (const part of parts) ({ card } = await validateTransactionRefs(db, workspaceId, { ...input, ...part }));
  const splitGroupId = input.splits ? globalThis.crypto.randomUUID() : null;
  input = { ...input, notes: await encryptNotes(workspaceId, input.notes) };

  const ids = await db.transaction(async (tx) => {
    const created: string[] = [];
    for (const part of parts) {
      created.push(...(await insertTransaction(tx, workspaceId, { ...input, ...part }, card, splitGroupId)));
    }
    return created;
  });

  const rows = await db
    .select()
    .from(transactions)
    .where(inArray(transactions.id, ids))
    .orderBy(asc(transactions.date), asc(transactions.createdAt));
  return toTransactions(db, rows);
}

/** Inserts a single transaction or a whole series (installments, recurring, fixed). Returns ids. */
async function insertTransaction(
  tx: DbExecutor,
  workspaceId: string,
  input: TransactionInputParsed,
  card: Awaited<ReturnType<typeof validateTransactionRefs>>['card'],
  splitGroupId: string | null,
): Promise<string[]> {
  const paymentMethod = input.paymentMethod ?? (card ? 'credit_card' : null);

  const template: RecurrenceTemplate = {
    type: input.type,
    description: input.description,
    amount: input.amount,
    accountId: input.accountId,
    creditCardId: input.creditCardId,
    categoryId: input.categoryId,
    subcategoryId: input.subcategoryId,
    contactId: input.contactId,
    paymentMethod,
    notes: input.notes,
    splitGroupId,
  };
  const paidFields = (date: string) =>
    input.paid ? { paid: true, paidAt: input.paidAt ?? date } : { paid: false, paidAt: null };

  if (input.recurrenceKind === 'single') {
    const [row] = await tx
      .insert(transactions)
      .values({
        workspaceId,
        ...template,
        date: input.date,
        invoiceMonth: invoiceMonthFor(card, input.date),
        recurrenceKind: 'single',
        ...paidFields(input.date),
      })
      .returning({ id: transactions.id });
    return [row!.id];
  }

  // 'fixed' = open-ended repetition in the chosen frequency (monthly by default).
  const frequency = input.frequency;
  const count =
    input.recurrenceKind === 'installment'
      ? input.installments!
      : input.recurrenceKind === 'recurring'
        ? (input.occurrences ?? null)
        : null;

  if (count !== null) {
    // Finite series: generate everything now.
    const amounts =
      input.recurrenceKind === 'installment' && input.installmentAmountMode === 'total'
        ? splitInstallments(input.amount, count)
        : Array.from({ length: count }, () => input.amount);
    const [series] = await tx
      .insert(recurrences)
      .values({
        workspaceId,
        kind: input.recurrenceKind,
        frequency,
        startDate: input.date,
        totalOccurrences: count,
        nextIndex: count,
        nextDate: null,
        template: { ...template, amount: amounts[amounts.length - 1]! },
      })
      .returning();
    const dates = buildOccurrenceDates(input.date, frequency, count);
    const rows: NewTransactionRow[] = dates.map((date, i) => ({
      ...occurrenceRow(workspaceId, series!, template, i, date, card),
      amount: amounts[i]!,
      ...(input.recurrenceKind === 'installment' ? { installmentNumber: i + 1, installmentTotal: count } : {}),
      ...(i === 0 ? paidFields(date) : {}),
    }));
    const inserted = await tx.insert(transactions).values(rows).returning({ id: transactions.id });
    return inserted.map((r) => r.id);
  }

  // Open-ended series (fixed monthly or recurring without end): materialize up to the horizon.
  const [series] = await tx
    .insert(recurrences)
    .values({
      workspaceId,
      kind: input.recurrenceKind,
      frequency,
      startDate: input.date,
      totalOccurrences: null,
      nextIndex: 0,
      nextDate: input.date,
      template,
    })
    .returning();
  await materializeSeries(tx, series!, materializationHorizon(), card);
  if (input.paid) {
    await tx
      .update(transactions)
      .set(paidFields(input.date))
      .where(and(eq(transactions.workspaceId, series!.workspaceId), eq(transactions.recurrenceId, series!.id), eq(transactions.occurrenceIndex, 0)));
  }
  const rows = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.recurrenceId, series!.id));
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Update / pay / delete
// ---------------------------------------------------------------------------

const SERIES_FIELDS = [
  'description',
  'amount',
  'accountId',
  'creditCardId',
  'categoryId',
  'subcategoryId',
  'contactId',
  'paymentMethod',
  'notes',
] as const satisfies readonly (keyof TransactionUpdate & keyof RecurrenceTemplate)[];

type SeriesPatch = Partial<Pick<RecurrenceTemplate, (typeof SERIES_FIELDS)[number]>>;

function pickSeriesPatch(input: TransactionUpdate): SeriesPatch {
  const patch: Record<string, unknown> = {};
  for (const key of SERIES_FIELDS) if (input[key] !== undefined) patch[key] = input[key];
  return patch as SeriesPatch;
}

/** A late fee is settled with its original; it is never reopened on its own. */
const LATE_FEE_REOPEN_MESSAGE =
  'Juros e multa acompanham o pagamento do lançamento original: reabra o original ou exclua este lançamento';
/** Same for the discount granted on a receivable received by its due date. */
const DISCOUNT_REOPEN_MESSAGE =
  'O desconto acompanha o recebimento do lançamento original: reabra o original ou exclua este lançamento';

function assertNotReopeningLinked(row: TransactionRow, paid: boolean) {
  if (paid) return;
  if (row.lateFeeOf) throw new ValidationError(LATE_FEE_REOPEN_MESSAGE);
  if (row.discountOf) throw new ValidationError(DISCOUNT_REOPEN_MESSAGE);
}

export async function updateTransaction(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: TransactionUpdate,
  scope: SeriesScope,
): Promise<Transaction> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  if (row.type === 'transfer') {
    throw new ValidationError('Use a tela de transferências para editar este lançamento');
  }

  const merged = {
    type: row.type as 'income' | 'expense',
    accountId: input.accountId !== undefined ? input.accountId : row.accountId,
    creditCardId: input.creditCardId !== undefined ? input.creditCardId : row.creditCardId,
    categoryId: input.categoryId !== undefined ? input.categoryId : row.categoryId,
    subcategoryId: input.subcategoryId !== undefined ? input.subcategoryId : row.subcategoryId,
    contactId: input.contactId !== undefined ? input.contactId : row.contactId,
  };
  // Changing the category without telling the subcategory drops a now-invalid subcategory.
  if (input.categoryId !== undefined && input.subcategoryId === undefined && input.categoryId !== row.categoryId) {
    merged.subcategoryId = null;
  }
  const { card } = await validateTransactionRefs(db, workspaceId, merged);
  // A boleto already at the bank charges the amount, due date and client that went to the remessa.
  const changesBilling =
    (input.amount !== undefined && input.amount !== row.amount) ||
    (input.date !== undefined && input.date !== row.date) ||
    (input.contactId !== undefined && input.contactId !== row.contactId);
  if (changesBilling) {
    const ids = [row.id];
    if (scope !== 'one' && row.recurrenceId) ids.push(...(await seriesIds(db, workspaceId, row, scope, false)));
    if (row.feeKind === 'fee') ids.push(...(await feeChargeIds(db, workspaceId, [row.id], true)));
    await assertNotInActiveBoleto(db, workspaceId, ids, 'edit');
  }
  // Encrypted once: the same ciphertext goes to this row, the series template and other occurrences.
  input = { ...input, notes: await encryptNotes(workspaceId, input.notes) };

  const date = input.date ?? row.date;
  const paid = input.paid ?? row.paid;
  assertNotReopeningLinked(row, paid);
  const ownPatch: Partial<NewTransactionRow> = {
    ...pickSeriesPatch(input),
    subcategoryId: merged.subcategoryId,
    date,
    paid,
    paidAt: paid ? (input.paidAt ?? row.paidAt ?? defaultPaidAt(date)) : null,
    invoiceMonth: invoiceMonthFor(card, date),
  };

  await db.transaction(async (tx) => {
    await tx.update(transactions).set(ownPatch).where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, row.id)));
    // Interest, fine and discount follow the payment: gone when reopened, no longer late (interest and
    // fine) or no longer on time (discount), else moved with it.
    if (row.paid) {
      const settled = { ...row, ...ownPatch, creditCardId: merged.creditCardId, contactId: merged.contactId };
      await syncLateFees(tx, workspaceId, settled);
      await syncDiscount(tx, workspaceId, settled);
    }
    // A generated fee's employee charge ("+ Empregados") keeps its due date and client while open.
    if (row.feeKind === 'fee' && (date !== row.date || merged.contactId !== row.contactId)) {
      await tx
        .update(transactions)
        .set({ date, contactId: merged.contactId })
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.feeOf, row.id), eq(transactions.paid, false)));
    }

    if (scope === 'one' || !row.recurrenceId) return;
    // A new due day with "esta e as próximas"/"todas": the series' anchor moves so this occurrence lands on
    // the new date; the pending ones after it (all of them with "todas") and the ones still to be
    // generated follow. Paid occurrences keep their dates.
    if (input.date !== undefined && input.date !== row.date && row.occurrenceIndex !== null) {
      await moveSeriesDay(tx, workspaceId, row, input.date, scope, card);
    }
    const seriesPatch: SeriesPatch = pickSeriesPatch(input);
    // The form always sends the amount: copy it to the others only when it changed (changing just the
    // category of every installment must not turn 33,34 + 33,33 + 33,33 into 3 × 33,34).
    if (seriesPatch.amount !== undefined && seriesPatch.amount === row.amount) delete seriesPatch.amount;
    if (merged.subcategoryId !== row.subcategoryId) seriesPatch.subcategoryId = merged.subcategoryId;
    if (Object.keys(seriesPatch).length === 0) return;

    const siblingsWhere = and(
      eq(transactions.workspaceId, workspaceId),
      eq(transactions.recurrenceId, row.recurrenceId),
      ne(transactions.id, row.id),
      eq(transactions.paid, false),
      scope === 'future' && row.occurrenceIndex !== null
        ? gt(transactions.occurrenceIndex, row.occurrenceIndex)
        : undefined,
    );

    if (seriesPatch.creditCardId !== undefined) {
      // The invoice depends on each occurrence's date.
      const siblings = await tx.select().from(transactions).where(siblingsWhere);
      const [seriesRow] = await tx.select().from(recurrences).where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, row.recurrenceId)));
      for (const s of siblings) {
        await tx
          .update(transactions)
          .set({
            ...seriesPatch,
            invoiceMonth: seriesRow && s.occurrenceIndex !== null ? seriesInvoiceMonthFor(card, seriesRow, s.occurrenceIndex, s.date) : invoiceMonthFor(card, s.date),
          })
          .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, s.id)));
      }
    } else {
      await tx.update(transactions).set(seriesPatch).where(siblingsWhere);
    }

    // Future materializations follow the new values.
    const [series] = await tx
      .select()
      .from(recurrences)
      .where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, row.recurrenceId)));
    if (series) {
      await tx
        .update(recurrences)
        .set({ template: { ...series.template, ...seriesPatch } })
        .where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, series.id)));
    }
  });

  return getTransaction(db, workspaceId, id);
}

/** The series' new start so that occurrence `index` falls on `date` (the anchor day is the new date's). */
function shiftedStart(frequency: Frequency, index: number, date: ISODate): ISODate {
  if (frequency === 'weekly') return addDays(date, -7 * index);
  const step = frequency === 'monthly' ? 1 : frequency === 'semiannual' ? 6 : 12;
  return addMonths(date, -index * step, parseISODate(date).day);
}

async function moveSeriesDay(
  tx: DbExecutor,
  workspaceId: string,
  row: TransactionRow,
  date: ISODate,
  scope: 'future' | 'all',
  card: CreditCardRow | null,
): Promise<void> {
  const [series] = await tx
    .select()
    .from(recurrences)
    .where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, row.recurrenceId!)));
  if (!series) return;
  const frequency = series.frequency as Frequency;
  const startDate = shiftedStart(frequency, row.occurrenceIndex!, date);
  const moved = { ...series, startDate };
  const siblings = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.recurrenceId, series.id),
        ne(transactions.id, row.id),
        eq(transactions.paid, false),
        sql`${transactions.occurrenceIndex} is not null`,
        scope === 'future' ? gt(transactions.occurrenceIndex, row.occurrenceIndex!) : undefined,
      ),
    );
  for (const s of siblings) {
    const next = occurrenceDate(startDate, frequency, s.occurrenceIndex!);
    if (next === s.date) continue;
    await tx
      .update(transactions)
      .set({ date: next, ...(s.creditCardId ? { invoiceMonth: seriesInvoiceMonthFor(card, moved, s.occurrenceIndex!, next) } : {}) })
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, s.id)));
  }
  await tx
    .update(recurrences)
    .set({ startDate, nextDate: series.nextDate === null ? null : occurrenceDate(startDate, frequency, series.nextIndex) })
    .where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, series.id)));
}

export async function setPaid(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: SetPaidInput,
): Promise<Transaction> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  if (row.transferKind === 'card_payment') {
    throw new ValidationError('Pagamentos de fatura são gerenciados pela fatura do cartão');
  }
  assertNotReopeningLinked(row, input.paid);
  const patch: Partial<NewTransactionRow> = input.paid
    ? { paid: true, paidAt: input.paidAt ?? defaultPaidAt(row.date) }
    : { paid: false, paidAt: null };

  if (input.accountId) {
    if (row.creditCardId) {
      throw new ValidationError('Compras no cartão são quitadas pelo pagamento da fatura');
    }
    await getAccountOrThrow(db, workspaceId, input.accountId);
    if (row.type !== 'transfer') patch.accountId = input.accountId;
  }

  // The method confirmed with the settlement (e.g. a fee generated as boleto but paid by Pix).
  if (input.paymentMethod && input.paid && row.type !== 'transfer') patch.paymentMethod = input.paymentMethod;

  const discount = discountAmountOf(row, patch, input);
  const fees = lateFeeAmounts(row, patch, input);

  await db.transaction(async (tx) => {
    await tx.update(transactions).set(patch).where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, row.id)));
    if (fees) {
      // Sent with the payment: they replace the previous ones.
      await tx.delete(transactions).where(lateFeesOf(workspaceId, row.id));
      if (fees.length) await tx.insert(transactions).values(await lateFeeRows(tx, row, patch, fees));
    } else if (row.paid) {
      // Not sent: reopening removes them; confirming again moves them to the new payment.
      await syncLateFees(tx, workspaceId, { ...row, ...patch });
    }
    if (discount !== undefined) {
      // Sent with the payment: it replaces the previous one (0 removes it).
      await tx.delete(transactions).where(discountOf(workspaceId, row.id));
      if (discount > 0) await tx.insert(transactions).values(await discountRow(tx, row, patch, discount));
    } else if (row.paid) {
      await syncDiscount(tx, workspaceId, { ...row, ...patch });
    }
    // A generated fee and its employee charge ("+ Empregados") are one charge to the client: paid and
    // reopened together (owner, 14/12/2026: the list shows them as one line, "Folha N empregados").
    if (row.feeKind === 'fee') {
      await tx
        .update(transactions)
        .set({ paid: patch.paid, paidAt: patch.paidAt, ...(patch.accountId ? { accountId: patch.accountId } : {}), ...(patch.paymentMethod ? { paymentMethod: patch.paymentMethod } : {}) })
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.feeOf, row.id), eq(transactions.paid, !input.paid)));
    }
  });
  return getTransaction(db, workspaceId, id);
}

/**
 * "Conferido com o extrato": marks paid rows (not card purchases) as checked against the bank statement,
 * or clears the mark. Ids of unpaid rows or of other workspaces are ignored. A database trigger clears
 * the mark when the payment changes afterwards (migration 0028).
 */
export async function reconcileTransactions(
  db: DbExecutor,
  workspaceId: string,
  userId: string,
  input: { ids: string[]; reconciled: boolean },
): Promise<{ updated: number }> {
  const ids = [...new Set(input.ids)];
  const rows = await db
    .update(transactions)
    .set(input.reconciled ? { reconciledAt: new Date(), reconciledBy: userId } : { reconciledAt: null, reconciledBy: null })
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        inArray(transactions.id, ids),
        eq(transactions.paid, true),
        sql`${transactions.creditCardId} is null`,
        input.reconciled ? sql`${transactions.reconciledAt} is null` : sql`${transactions.reconciledAt} is not null`,
      ),
    )
    .returning({ id: transactions.id });
  return { updated: rows.length };
}

/** The interest/fine rows charged on a transaction. */
function lateFeesOf(workspaceId: string, id: string): SQL {
  return and(eq(transactions.workspaceId, workspaceId), eq(transactions.lateFeeOf, id))!;
}

/**
 * Keeps the interest and fine of a transaction in step with its payment: removed when it is reopened,
 * paid on time or moved to a card; otherwise dated on the payment, in its account and contact. Their
 * category stays their own ("Juros e multas", `LATE_FEE_CATEGORY`), never the original's.
 */
async function syncLateFees(
  tx: DbExecutor,
  workspaceId: string,
  original: Pick<NewTransactionRow, 'id' | 'date' | 'paid' | 'paidAt' | 'accountId' | 'creditCardId' | 'contactId' | 'paymentMethod'>,
) {
  const where = lateFeesOf(workspaceId, original.id!);
  const { paid, paidAt, date } = original;
  if (!paid || !paidAt || paidAt <= date || original.creditCardId) {
    await tx.delete(transactions).where(where);
    return;
  }
  await tx
    .update(transactions)
    .set({
      date: paidAt,
      paidAt,
      accountId: original.accountId,
      contactId: original.contactId,
      // A later correction of how it was received carries the interest and fine with it.
      paymentMethod: original.paymentMethod,
    })
    .where(where);
}

/**
 * Interest and fine sent with a payment, validated: undefined when the request sends none, empty when
 * both are 0 (removes the previous ones).
 */
function lateFeeAmounts(
  row: TransactionRow,
  patch: Partial<NewTransactionRow>,
  input: SetPaidInput,
): { kind: LateFeeKind; amount: number; label?: string }[] | undefined {
  if (input.lateFee !== undefined && (input.interest !== undefined || input.fine !== undefined)) {
    throw new ValidationError('Informe o valor pago ou os juros e a multa, não os dois');
  }
  if (input.interest === undefined && input.fine === undefined && input.lateFee === undefined) return undefined;
  // "Valor pago" (owner, 19/12/2026): the difference is one "Juros e multa" row, kept as interest.
  const combined = input.lateFee !== undefined;
  const amounts = combined ? { interest: input.lateFee ?? 0, fine: 0 } : { interest: input.interest ?? 0, fine: input.fine ?? 0 };
  if (amounts.interest === 0 && amounts.fine === 0) return [];
  if (!input.paid) throw new ValidationError('Juros e multa só são lançados ao confirmar o pagamento');
  if (row.type === 'transfer' || row.creditCardId) {
    throw new ValidationError('Juros e multa valem só para contas a pagar e a receber');
  }
  if (row.lateFeeOf) throw new ValidationError('Este lançamento já é de juros ou multa');
  if (row.discountOf) throw new ValidationError('Este lançamento é de desconto concedido');
  if (patch.paidAt! <= row.date) throw new ValidationError('Juros e multa só valem para pagamento depois do vencimento');
  return LATE_FEE_KINDS.filter((kind) => amounts[kind] > 0).map((kind) => ({
    kind,
    amount: amounts[kind],
    ...(combined ? { label: 'Juros e multa' } : {}),
  }));
}

/**
 * Interest and fine of a late payment as their own paid rows, linked to the original (same type,
 * account and contact; dated on the payment), in the late-fee category of the type: "Receitas
 * financeiras › Juros e multas recebidos" or "Despesas financeiras › Juros e multas" (found by name,
 * created when renamed or removed). Interest on a fee thus never inflates the service revenue.
 */
async function lateFeeRows(
  tx: DbExecutor,
  row: TransactionRow,
  patch: Partial<NewTransactionRow>,
  fees: { kind: LateFeeKind; amount: number; label?: string }[],
): Promise<NewTransactionRow[]> {
  const type = row.type === 'income' ? 'income' : 'expense';
  const target = LATE_FEE_CATEGORY[type];
  const { categoryId, subcategories } = await ensureCategoryPath(tx, row.workspaceId, type, target.name, [target.lateFee]);
  const paidAt = patch.paidAt!;
  return fees.map(({ kind, amount, label }) => ({
    workspaceId: row.workspaceId,
    type: row.type,
    description: `${label ?? LATE_FEE_KIND_LABELS[kind]} — ${row.description}`,
    amount,
    date: paidAt,
    paid: true,
    paidAt,
    accountId: patch.accountId ?? row.accountId,
    categoryId,
    subcategoryId: subcategories[target.lateFee],
    contactId: row.contactId,
    paymentMethod: patch.paymentMethod ?? row.paymentMethod,
    lateFeeOf: row.id,
    lateFeeKind: kind,
  }));
}

/** The discount row granted on a receivable. */
function discountOf(workspaceId: string, id: string): SQL {
  return and(eq(transactions.workspaceId, workspaceId), eq(transactions.discountOf, id))!;
}

/**
 * Keeps the discount of a receivable in step with its payment: removed when it is reopened, received
 * after the due date or moved to a card; otherwise dated on the payment, in its account and contact,
 * and never above the receivable's amount.
 */
async function syncDiscount(
  tx: DbExecutor,
  workspaceId: string,
  original: Pick<NewTransactionRow, 'id' | 'amount' | 'date' | 'paid' | 'paidAt' | 'accountId' | 'creditCardId' | 'contactId' | 'paymentMethod'>,
) {
  const where = discountOf(workspaceId, original.id!);
  const { paid, paidAt, date } = original;
  if (!paid || !paidAt || !earnsDiscount(date, paidAt) || original.creditCardId) {
    await tx.delete(transactions).where(where);
    return;
  }
  await tx
    .update(transactions)
    .set({
      date: paidAt,
      paidAt,
      accountId: original.accountId,
      contactId: original.contactId,
      paymentMethod: original.paymentMethod,
      amount: sql`least(${transactions.amount}, ${original.amount})`,
    })
    .where(where);
}

/**
 * Discount sent with a payment (desconto por pontualidade), validated; undefined when not sent. Only
 * on receivables received by their due date, never together with interest or fine.
 */
function discountAmountOf(row: TransactionRow, patch: Partial<NewTransactionRow>, input: SetPaidInput): number | undefined {
  const amount = input.discount;
  if (amount === undefined || amount === 0) return amount;
  if (!input.paid) throw new ValidationError('O desconto só é lançado ao confirmar o recebimento');
  if (row.type !== 'income' || row.creditCardId || row.lateFeeOf) {
    throw new ValidationError('O desconto por pontualidade vale só para contas a receber');
  }
  if ((input.interest ?? 0) > 0 || (input.fine ?? 0) > 0 || (input.lateFee ?? 0) > 0) {
    throw new ValidationError('Desconto e juros/multa não podem ser lançados juntos');
  }
  if (!earnsDiscount(row.date, patch.paidAt!)) {
    throw new ValidationError('O desconto só vale para recebimento até o vencimento');
  }
  if (amount > row.amount) throw new ValidationError('O desconto não pode ser maior que o valor do lançamento');
  return amount;
}

/**
 * The discount granted as its own paid expense, linked to the receivable ("Despesas financeiras ›
 * Descontos concedidos", same account and contact, dated on the payment).
 */
async function discountRow(
  tx: DbExecutor,
  row: TransactionRow,
  patch: Partial<NewTransactionRow>,
  amount: number,
): Promise<NewTransactionRow> {
  const { categoryId, subcategories } = await ensureCategoryPath(tx, row.workspaceId, 'expense', DISCOUNT_CATEGORY.name, [
    DISCOUNT_CATEGORY.discount,
  ]);
  const paidAt = patch.paidAt!;
  return {
    workspaceId: row.workspaceId,
    type: 'expense',
    description: `Desconto — ${row.description}`,
    amount,
    date: paidAt,
    paid: true,
    paidAt,
    accountId: patch.accountId ?? row.accountId,
    categoryId,
    subcategoryId: subcategories[DISCOUNT_CATEGORY.discount],
    contactId: row.contactId,
    // The discount goes with the payment confirmed now (like interest and fine).
    paymentMethod: patch.paymentMethod ?? row.paymentMethod,
    discountOf: row.id,
  };
}

/** The other occurrences a series-wide edit (`unpaidOnly`) or delete would touch. */
async function seriesIds(
  db: DbExecutor,
  workspaceId: string,
  row: TransactionRow,
  scope: 'future' | 'all',
  forDelete: boolean,
): Promise<string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.recurrenceId, row.recurrenceId!),
        ne(transactions.id, row.id),
        // Edits only reach the unpaid ones; "todas" deletes paid history too, "futuras" only the unpaid ones.
        forDelete && scope === 'all' ? undefined : eq(transactions.paid, false),
        scope === 'future' && row.occurrenceIndex !== null ? gt(transactions.occurrenceIndex, row.occurrenceIndex) : undefined,
      ),
    );
  return rows.map((r) => r.id);
}

/** The employee charges ("+ Empregados") attached to these fees. */
async function feeChargeIds(db: DbExecutor, workspaceId: string, feeIds: string[], unpaidOnly: boolean): Promise<string[]> {
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        inArray(transactions.feeOf, feeIds),
        unpaidOnly ? eq(transactions.paid, false) : undefined,
      ),
    );
  return rows.map((r) => r.id);
}

export async function deleteTransaction(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  scope: SeriesScope,
): Promise<void> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  if (row.type === 'transfer') return deleteTransfer(db, workspaceId, id);

  const ids = [row.id];
  if (scope !== 'one' && row.recurrenceId) ids.push(...(await seriesIds(db, workspaceId, row, scope, true)));
  ids.push(...(await feeChargeIds(db, workspaceId, ids, false)));
  await assertNotInActiveBoleto(db, workspaceId, ids, 'delete');

  await db.transaction(async (tx) => {
    // A row synced from Open Finance must not come back with the next sync.
    await addTombstones(tx, workspaceId, [row]);
    if (scope === 'one' || !row.recurrenceId) {
      await tx.delete(transactions).where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, row.id)));
      if (row.recurrenceId) await cleanupSeries(tx, workspaceId, row.recurrenceId);
      return;
    }

    if (scope === 'all') {
      await tx
        .delete(transactions)
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.recurrenceId, row.recurrenceId)));
      await tx.delete(recurrences).where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, row.recurrenceId)));
      return;
    }

    // 'future': this occurrence and the unpaid ones after it; the series stops generating.
    const index = row.occurrenceIndex ?? 0;
    await tx
      .delete(transactions)
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          eq(transactions.recurrenceId, row.recurrenceId),
          or(
            eq(transactions.id, row.id),
            and(gt(transactions.occurrenceIndex, index), eq(transactions.paid, false)),
          ),
        ),
      );
    await tx
      .update(recurrences)
      .set({ nextDate: null })
      .where(and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, row.recurrenceId)));
    await cleanupSeries(tx, workspaceId, row.recurrenceId);
  });
}

/**
 * Anticipates installments: the last `count` unpaid installments after this one (all by default)
 * are moved to `date` (default today). On a card they are re-assigned to the invoice that receives
 * purchases made on that date, i.e. charged in the current open invoice.
 */
export async function anticipateInstallments(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: AnticipateInstallmentsInput,
): Promise<Transaction[]> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  if (row.recurrenceKind !== 'installment' || !row.recurrenceId || row.installmentNumber === null) {
    throw new ValidationError('Só é possível antecipar parcelas de uma compra parcelada');
  }
  const date = input.date ?? today();
  let card = null;
  if (row.creditCardId) {
    [card] = await db
      .select()
      .from(creditCards)
      .where(and(eq(creditCards.id, row.creditCardId), eq(creditCards.workspaceId, workspaceId)));
  }

  const pending = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.recurrenceId, row.recurrenceId),
        eq(transactions.paid, false),
        gt(transactions.installmentNumber, row.installmentNumber),
        gt(transactions.date, date),
      ),
    )
    .orderBy(desc(transactions.installmentNumber));
  if (pending.length === 0) throw new ValidationError('Não há parcelas futuras a antecipar');

  const chosen = pending.slice(0, input.count ?? pending.length);
  await assertNotInActiveBoleto(db, workspaceId, chosen.map((t) => t.id), 'edit');
  const invoiceMonth = invoiceMonthFor(card, date);
  await db
    .update(transactions)
    .set({ date, invoiceMonth, updatedAt: new Date() })
    .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, chosen.map((t) => t.id))));

  const moved = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, chosen.map((t) => t.id))))
    .orderBy(asc(transactions.installmentNumber));
  return toTransactions(db, moved);
}

/** Removes a series that no longer has occurrences nor anything left to generate. */
async function cleanupSeries(db: DbExecutor, workspaceId: string, recurrenceId: string) {
  const ofSeries = and(eq(recurrences.workspaceId, workspaceId), eq(recurrences.id, recurrenceId));
  const [series] = await db.select().from(recurrences).where(ofSeries);
  if (!series || series.nextDate) return;
  const [left] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.recurrenceId, recurrenceId)))
    .limit(1);
  if (!left) await db.delete(recurrences).where(ofSeries);
}


/**
 * "Antecipar pagamento" (owner, 14/12/2026): `input.amount` of a pending receivable/payable is settled on
 * `input.paidAt`. The part becomes its own paid transaction (same due date, contact, category, account,
 * "(antecipação)" in the description; never a generated fee) and the original keeps the rest, still open.
 */
export async function partialPayment(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: PartialPaymentInput,
): Promise<{ paid: Transaction; remaining: Transaction }> {
  const row = await getTransactionOrThrow(db, workspaceId, id);
  if (row.paid) throw new ValidationError('Este lançamento já foi quitado');
  if (row.type === 'transfer' || row.creditCardId || row.lateFeeOf || row.discountOf || row.splitGroupId) {
    throw new ValidationError('A antecipação vale para contas a receber ou a pagar simples');
  }
  if (input.amount >= row.amount) {
    throw new ValidationError(row.type === 'income' ? 'Para receber tudo, use "Marcar como recebido"' : 'Para pagar tudo, use "Marcar como pago"');
  }
  // The remainder lowers the amount a boleto at the bank is charging.
  await assertNotInActiveBoleto(db, workspaceId, [row.id], 'edit');
  const accountId = input.accountId ?? row.accountId;
  if (accountId) await getAccountOrThrow(db, workspaceId, accountId);
  await db
    .update(transactions)
    .set({ amount: row.amount - input.amount })
    .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, id)));
  const [part] = await db
    .insert(transactions)
    .values({
      workspaceId,
      type: row.type,
      description: `${row.description} (antecipação)`.slice(0, 200),
      notes: row.notes,
      amount: input.amount,
      date: row.date,
      paid: true,
      paidAt: input.paidAt,
      accountId: accountId ?? null,
      contactId: row.contactId,
      categoryId: row.categoryId,
      subcategoryId: row.subcategoryId,
      paymentMethod: input.paymentMethod ?? row.paymentMethod,
    })
    .returning({ id: transactions.id });
  return { paid: await getTransaction(db, workspaceId, part!.id), remaining: await getTransaction(db, workspaceId, id) };
}
