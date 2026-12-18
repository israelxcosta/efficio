// Clients (empresas atendidas): company data, contract, inactivation and the yearly fee periods
// (honorários). Stored in `contacts` with kind = 'client', so receivables link to a client like to
// any contact. A client with linked transactions cannot be deleted, only inactivated.

import { and, asc, desc, eq, ilike, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import {
  addDays,
  feeCovering,
  feePeriod,
  MAX_YEAR,
  nextFeePeriod,
  twelveMonthsFrom,
  formatDateBR,
  onlyDigits,
  TASK_TIME_ZONE,
  TAX_REGIMES,
  type Client,
  type ISODate,
  type ClientDocument,
  type ClientFee,
  type ClientFeesResponse,
  type ClientListResponse,
  type clientFeeInputSchema,
  type clientInactivationSchema,
  type clientInputSchema,
  type clientQuerySchema,
  type clientRegistrationInputSchema,
  type ClientUnionRef,
  type TaxRegime,
  joinExtraEmails,
  splitExtraEmails,
} from '@effinance/shared';
import type { z } from 'zod';
import { groupBy } from '../../lib/collections';
import type { DbExecutor } from '../../db/client';
import { boletos, clientFees, contacts, recurrences, tasks, transactions, type ClientFeeRow, type ContactRow } from '../../db/schema';
import { today, todayIn } from '../../lib/clock';
import { getCipher } from '../../lib/crypto/keyring';
import type { FieldCipher } from '../../lib/crypto/field-cipher';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { countAll, inChunks, likePattern } from '../../lib/sql';
import { getClientOrThrow } from '../common/ownership';
import { CONTACT_ALL_ENCRYPTED_FIELDS, CONTACT_ENCRYPTED_FIELDS, documentIndex, responsibleNameIndex } from '../contacts/service';
import {
  credentialFlags,
  fiscalColumns,
  loadClientUnions,
  loadDocuments,
  replaceDocuments,
  SYSTEM_ACTOR,
  type Actor,
} from './fiscal';

type ClientInput = z.output<typeof clientInputSchema>;
type ClientQuery = z.output<typeof clientQuerySchema>;
type InactivationInput = z.output<typeof clientInactivationSchema>;
type FeeInput = z.output<typeof clientFeeInputSchema>;
type RegistrationInput = z.output<typeof clientRegistrationInputSchema>;

const TABLE = 'contacts';

/**
 * What the requesting member may see of the clients. Fee periods (honorários), fee totals, the fee
 * due day and the notes (observações) are for members with access to the finances only
 * (lib/finance-access.ts).
 */
export interface ClientView {
  fees: boolean;
}

/** Inside the service (writes, then re-read): the route decides what leaves (`withoutFees`). */
const FULL_VIEW: ClientView = { fees: true };

/**
 * A client as seen by a member without access to the finances: no fees, fee due day, notes or the
 * responsible's CPF (personal data shown only in the finance area, spec §13.8.1).
 */
export function withoutFees(client: Client): Client {
  return { ...client, currentFee: null, latestFee: null, feeDueDay: null, notes: null, responsibleDocument: null };
}

/** Due day of a client saved before migration 0010 set one (the column is filled for them). */
const DEFAULT_FEE_DUE_DAY = 10;

/** Personal data written by the client form, encrypted with the workspace key. */
const CLIENT_INPUT_ENCRYPTED_FIELDS = [
  ...CONTACT_ENCRYPTED_FIELDS,
  'responsibleName',
  'responsibleEmail',
  'responsiblePhone',
  'whatsappGroup',
  'extraEmails',
] as const satisfies readonly (keyof ClientInput)[];

/** `extraEmails` of an input in its stored form: absent stays absent (keep). */
function storedExtraEmails<T extends { extraEmails?: string[] | undefined }>(input: T): Omit<T, 'extraEmails'> & { extraEmails?: string | null } {
  const { extraEmails, ...rest } = input;
  return extraEmails === undefined ? rest : { ...rest, extraEmails: joinExtraEmails(extraEmails) };
}

function toFee(row: ClientFeeRow): ClientFee {
  return {
    id: row.id,
    clientId: row.clientId,
    index: row.periodIndex,
    startDate: row.startDate,
    endDate: row.endDate,
    dueDay: row.dueDay,
    amount: row.amount,
    employeeFee: row.employeeFee,
    feeExempt: row.feeExempt,
    employeeFeeExempt: row.employeeFeeExempt,
    discountBps: row.discountBps,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The period containing `on` and the most recent registered one. Nothing is in force after the
 * client was inactivated.
 */
function pickFees(fees: ClientFee[], client: Pick<ContactRow, 'contractStartDate' | 'inactivatedAt'>, on: string) {
  let latest: ClientFee | null = null;
  for (const fee of fees) if (!latest || fee.index > latest.index) latest = fee;
  if (client.inactivatedAt && client.inactivatedAt < on) return { current: null, latest };
  return { current: feeCovering(fees, on) ?? null, latest };
}

async function toClient(
  cipher: FieldCipher,
  row: ContactRow,
  feeRows: ClientFeeRow[],
  transactionCount: number,
  view: ClientView,
  extra: { documents: ClientDocument[]; unions: ClientUnionRef[] } = { documents: [], unions: [] },
): Promise<Client> {
  // The accesses are never decrypted here (only their presence leaves): see fiscal.ts.
  const plain = await cipher.decryptFields(TABLE, row, CONTACT_ALL_ENCRYPTED_FIELDS);
  const contractStart = plain.contractStartDate!;
  const fees = view.fees ? feeRows.map((f) => toFee(f)) : [];
  const { current, latest } = view.fees ? pickFees(fees, plain, today()) : { current: null, latest: null };
  const client: Client = {
    id: plain.id,
    name: plain.name,
    tradeName: plain.tradeName,
    document: plain.document ?? '',
    openedAt: plain.openedAt,
    mainActivity: plain.mainActivity,
    email: plain.email,
    phone: plain.phone,
    responsibleName: plain.responsibleName,
    responsibleEmail: plain.responsibleEmail,
    responsiblePhone: plain.responsiblePhone,
    whatsappGroup: plain.whatsappGroup,
    extraEmails: splitExtraEmails(plain.extraEmails),
    taxRegime: plain.taxRegime!,
    simplesAnnex: plain.simplesAnnex,
    contractStartDate: contractStart,
    feeDueDay: plain.feeDueDay ?? DEFAULT_FEE_DUE_DAY,
    zipCode: plain.zipCode,
    street: plain.street,
    number: plain.number,
    complement: plain.complement,
    district: plain.district,
    city: plain.city,
    state: plain.state,
    notes: plain.notes,
    status: plain.status,
    inactivation:
      plain.status === 'inactive' && plain.inactivatedAt && plain.inactivationReason
        ? { date: plain.inactivatedAt, reason: plain.inactivationReason, notes: plain.inactivationNotes }
        : null,
    currentFee: current,
    latestFee: latest,
    transactionCount,
    stateRegistration: plain.stateRegistration,
    stateRegistrationExempt: plain.stateRegistrationExempt,
    municipalRegistration: plain.municipalRegistration,
    responsibleDocument: view.fees ? await cipher.decrypt(TABLE, 'responsibleDocument', row.responsibleDocument) : null,
    credentials: credentialFlags(row),
    documents: extra.documents,
    unions: extra.unions,
    createdAt: plain.createdAt.toISOString(),
  };
  return view.fees ? client : withoutFees(client);
}

/** Fees (when visible) and transaction counts of a set of clients, then the API shape. */
async function hydrate(db: DbExecutor, workspaceId: string, rows: ContactRow[], view: ClientView): Promise<Client[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [fees, counts] = await Promise.all([
    view.fees
      ? db
          .select()
          .from(clientFees)
          .where(and(eq(clientFees.workspaceId, workspaceId), inArray(clientFees.clientId, ids)))
      : Promise.resolve([] as ClientFeeRow[]),
    db
      .select({ contactId: transactions.contactId, total: countAll() })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.contactId, ids)))
      .groupBy(transactions.contactId),
  ]);
  const cipher = await getCipher(workspaceId);
  const day = todayIn(TASK_TIME_ZONE);
  const [documents, unionRefs] = await Promise.all([
    loadDocuments(db, cipher, workspaceId, ids, day),
    loadClientUnions(db, workspaceId, ids, day),
  ]);
  return Promise.all(
    rows.map((row) =>
      toClient(
        cipher,
        row,
        fees.filter((f) => f.clientId === row.id),
        counts.find((c) => c.contactId === row.id)?.total ?? 0,
        view,
        { documents: documents.get(row.id) ?? [], unions: unionRefs.get(row.id) ?? [] },
      ),
    ),
  );
}

/** What a report needs of a client: names, document, phones and status (no fees or counts). */
export type ClientContact = Pick<
  Client,
  'id' | 'name' | 'tradeName' | 'document' | 'phone' | 'responsibleName' | 'responsiblePhone' | 'status'
>;

/**
 * Clients by id with their contact data decrypted. Ids outside the workspace or not clients are
 * ignored; the list goes in chunks (it grows with the office's client base).
 */
export async function getClientContacts(db: DbExecutor, workspaceId: string, ids: string[]): Promise<ClientContact[]> {
  if (ids.length === 0) return [];
  const columns = {
    id: contacts.id,
    name: contacts.name,
    tradeName: contacts.tradeName,
    document: contacts.document,
    phone: contacts.phone,
    responsibleName: contacts.responsibleName,
    responsiblePhone: contacts.responsiblePhone,
    status: contacts.status,
  };
  const parts = await Promise.all(
    inChunks(ids).map((chunk) =>
      db
        .select(columns)
        .from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.kind, 'client'), inArray(contacts.id, chunk))),
    ),
  );
  const cipher = await getCipher(workspaceId);
  return Promise.all(
    parts.flat().map(async (row) => {
      const plain = await cipher.decryptFields(TABLE, row, ['document', 'phone', 'responsibleName', 'responsiblePhone']);
      return { ...plain, document: plain.document ?? '' };
    }),
  );
}

async function encryptClientInput(cipher: FieldCipher, input: ClientInput) {
  // Phase 3 fields have their own rules (absent = keep; accesses in three states; documents in a table).
  const {
    stateRegistration,
    stateRegistrationExempt,
    municipalRegistration,
    responsibleDocument,
    simplesAccessCode,
    accountantPassword,
    documents: _documents,
    ...base
  } = input;
  const stored = storedExtraEmails(base);
  const encrypted = await cipher.encryptFields(TABLE, stored, CLIENT_INPUT_ENCRYPTED_FIELDS as readonly (keyof typeof stored & string)[]);
  const fiscal = await fiscalColumns(cipher, {
    stateRegistration,
    stateRegistrationExempt,
    municipalRegistration,
    responsibleDocument,
    simplesAccessCode,
    accountantPassword,
  });
  return {
    ...encrypted,
    ...fiscal,
    documentHash: await documentIndex(cipher, input.document),
    responsibleNameHash: await responsibleNameIndex(cipher, input.responsibleName),
  };
}

async function assertUniqueDocument(db: DbExecutor, workspaceId: string, documentHash: string, exceptId?: string) {
  const [duplicate] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        eq(contacts.kind, 'client'),
        eq(contacts.documentHash, documentHash),
        exceptId ? ne(contacts.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  if (duplicate) throw new ConflictError('Já existe um cliente cadastrado com este CNPJ');
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

/**
 * Counts and the monthly fees currently in force, over every client of the workspace. Without
 * access to the fees, only the counts: the fee totals are `null` (the fees are not even read).
 */
async function summarize(db: DbExecutor, workspaceId: string, view: ClientView): Promise<ClientListResponse['summary']> {
  const [rows, fees] = await Promise.all([
    db
      .select({ id: contacts.id, status: contacts.status, contractStartDate: contacts.contractStartDate, taxRegime: contacts.taxRegime })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.kind, 'client'))),
    view.fees
      ? db
          .select({ clientId: clientFees.clientId, startDate: clientFees.startDate, endDate: clientFees.endDate, amount: clientFees.amount, feeExempt: clientFees.feeExempt })
          .from(clientFees)
          .where(eq(clientFees.workspaceId, workspaceId))
      : Promise.resolve([]),
  ]);
  const feesOf = groupBy(fees, (f) => f.clientId);
  const now = today();
  const byRegime = Object.fromEntries(TAX_REGIMES.map((r) => [r, 0])) as Record<TaxRegime, number>;
  const summary = { active: 0, inactive: 0, monthlyFees: 0, withoutCurrentFee: 0, feeExempt: 0, byRegime, averageFee: 0 };
  for (const row of rows) {
    if (row.status === 'inactive') {
      summary.inactive += 1;
      continue;
    }
    summary.active += 1;
    if (row.taxRegime) byRegime[row.taxRegime] += 1;
    const fee = feeCovering(feesOf.get(row.id) ?? [], now);
    if (fee === undefined) summary.withoutCurrentFee += 1;
    else if (fee.feeExempt) summary.feeExempt += 1;
    else summary.monthlyFees += fee.amount;
  }
  const withFee = summary.active - summary.withoutCurrentFee - summary.feeExempt;
  summary.averageFee = withFee > 0 ? Math.round(summary.monthlyFees / withFee) : 0;
  if (!view.fees) return { ...summary, monthlyFees: null, withoutCurrentFee: null, feeExempt: null, averageFee: null };
  return summary;
}

/** Search: razão social / nome fantasia (partial) or CNPJ (exact, through the blind index). */
export async function listClients(
  db: DbExecutor,
  workspaceId: string,
  q: ClientQuery,
  view: ClientView,
): Promise<ClientListResponse> {
  let search;
  if (q.search) {
    const digits = onlyDigits(q.search);
    const pattern = likePattern(q.search);
    search = or(
      ilike(contacts.name, pattern),
      ilike(contacts.tradeName, pattern),
      digits.length === 14 ? eq(contacts.documentHash, await documentIndex(await getCipher(workspaceId), digits)) : undefined,
    );
  }
  const where = and(
    eq(contacts.workspaceId, workspaceId),
    eq(contacts.kind, 'client'),
    q.status === 'all' ? undefined : eq(contacts.status, q.status),
    q.taxRegime ? eq(contacts.taxRegime, q.taxRegime) : undefined,
    search,
  );
  const [rows, [count], summary] = await Promise.all([
    db
      .select()
      .from(contacts)
      .where(where)
      // As listed: trade name when there is one, else the legal name.
      .orderBy(sql`lower(${contacts.name})`, asc(contacts.id))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize),
    db.select({ total: countAll() }).from(contacts).where(where),
    summarize(db, workspaceId, view),
  ]);
  return { items: await hydrate(db, workspaceId, rows, view), total: count?.total ?? 0, page: q.page, pageSize: q.pageSize, summary };
}

export async function getClient(db: DbExecutor, workspaceId: string, id: string, view: ClientView): Promise<Client> {
  const [client] = await hydrate(db, workspaceId, [await getClientOrThrow(db, workspaceId, id)], view);
  return client!;
}

export async function createClient(
  db: DbExecutor,
  workspaceId: string,
  input: ClientInput,
  actor: Actor = SYSTEM_ACTOR,
): Promise<Client> {
  const cipher = await getCipher(workspaceId);
  const values = await encryptClientInput(cipher, input);
  await assertUniqueDocument(db, workspaceId, values.documentHash);
  const [row] = await db
    .insert(contacts)
    .values({ workspaceId, kind: 'client', status: 'active', ...values })
    .returning();
  if (input.documents?.length) {
    await replaceDocuments(db, cipher, workspaceId, row!.id, input.documents, actor);
    return getClient(db, workspaceId, row!.id, FULL_VIEW);
  }
  return toClient(cipher, row!, [], 0, FULL_VIEW);
}

export async function updateClient(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: ClientInput,
  actor: Actor = SYSTEM_ACTOR,
): Promise<Client> {
  const current = await getClientOrThrow(db, workspaceId, id);
  if (current.status === 'inactive' && current.inactivatedAt && input.contractStartDate > current.inactivatedAt) {
    throw new ValidationError(
      `O cliente foi inativado em ${formatDateBR(current.inactivatedAt)}: o início do contrato não pode ser posterior a essa data`,
    );
  }
  const cipher = await getCipher(workspaceId);
  const values = await encryptClientInput(cipher, input);
  await assertUniqueDocument(db, workspaceId, values.documentHash, id);
  await db.update(contacts).set(values).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, id)));
  if (current.contractStartDate && input.contractStartDate !== current.contractStartDate) {
    await rebaseFeePeriods(db, workspaceId, id, current.contractStartDate, input.contractStartDate);
  }
  // Documents: the list replaces the stored one; absent keeps it (forms of earlier versions).
  if (input.documents) await replaceDocuments(db, cipher, workspaceId, id, input.documents, actor);
  return getClient(db, workspaceId, id, FULL_VIEW);
}

/**
 * A new contract start moves the periods with it, as before 0041 — but only while every period still has
 * its default dates: once the owner changed one by hand, the dates typed stay.
 */
async function rebaseFeePeriods(db: DbExecutor, workspaceId: string, clientId: string, from: string, to: string) {
  const rows = await feeRows(db, workspaceId, clientId);
  const untouched = rows.every((r) => {
    const p = feePeriod(from, r.periodIndex);
    return p.startDate === r.startDate && p.endDate === r.endDate;
  });
  if (!untouched) return;
  for (const r of rows) {
    const p = feePeriod(to, r.periodIndex);
    await db.update(clientFees).set({ startDate: p.startDate, endDate: p.endDate }).where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.id, r.id)));
  }
}

/**
 * Registration of a client (permission `clients`, outside the financial boundary): only the fields of
 * `CLIENT_REGISTRATION_FIELDS`, absent = keep. The financial ones (contract start, fee due day, notes,
 * the responsible's CPF), the accesses and the documents are never touched here. Returns the client as
 * `view` sees it and the fields sent (the audit record: names only, never values).
 */
export async function updateClientRegistration(
  db: DbExecutor,
  workspaceId: string,
  id: string,
  input: RegistrationInput,
  view: ClientView,
): Promise<{ client: Client; fields: string[] }> {
  const current = await getClientOrThrow(db, workspaceId, id);
  const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as RegistrationInput;
  const fields = Object.keys(patch);
  if (fields.length === 0) return { client: await getClient(db, workspaceId, id, view), fields };

  // Rules that depend on what is stored (the form checks them over the whole body).
  const regime = patch.taxRegime ?? current.taxRegime!;
  const annex = patch.simplesAnnex !== undefined ? patch.simplesAnnex : current.simplesAnnex;
  if (regime === 'simples_nacional' && !annex) throw new ValidationError('Selecione o anexo do Simples Nacional');
  if (regime !== 'simples_nacional' && patch.simplesAnnex) throw new ValidationError('O anexo do Simples Nacional só vale para clientes do Simples Nacional');
  if (regime !== 'simples_nacional' && current.simplesAnnex !== null) patch.simplesAnnex = null;
  const exempt = patch.stateRegistrationExempt ?? current.stateRegistrationExempt;
  if (exempt && patch.stateRegistration) {
    throw new ValidationError('O cliente está marcado como isento de inscrição estadual: desmarque a isenção para informar o número');
  }

  const cipher = await getCipher(workspaceId);
  const { stateRegistration, stateRegistrationExempt, municipalRegistration, ...withList } = patch;
  const base = storedExtraEmails(withList);
  const encrypted = await cipher.encryptFields(
    TABLE,
    base as Record<string, unknown>,
    CLIENT_INPUT_ENCRYPTED_FIELDS.filter((f) => f in base),
  );
  const values = {
    ...encrypted,
    ...(await fiscalColumns(cipher, { stateRegistration, stateRegistrationExempt, municipalRegistration })),
  } as Partial<ContactRow>;
  if ('responsibleName' in base && base.responsibleName !== undefined) {
    values.responsibleNameHash = await responsibleNameIndex(cipher, base.responsibleName as string | null);
  }
  if (base.document !== undefined) {
    values.documentHash = await documentIndex(cipher, base.document);
    await assertUniqueDocument(db, workspaceId, values.documentHash, id);
  }
  await db.update(contacts).set(values).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, id)));
  return { client: await getClient(db, workspaceId, id, view), fields };
}

/** Refused while any transaction (or series) is linked to the client: inactivate it instead. */
export async function deleteClient(db: DbExecutor, workspaceId: string, id: string): Promise<void> {
  await getClientOrThrow(db, workspaceId, id);
  const [[linked], [series]] = await Promise.all([
    db
      .select({ total: countAll() })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.contactId, id))),
    db
      .select({ total: countAll() })
      .from(recurrences)
      .where(and(eq(recurrences.workspaceId, workspaceId), sql`${recurrences.template}->>'contactId' = ${id}`)),
  ]);
  const total = (linked?.total ?? 0) + (series?.total ?? 0);
  if (total > 0) {
    throw new ConflictError(
      'Este cliente possui lançamentos vinculados e não pode ser excluído. Se ele deixou de ser atendido, use "Inativar".',
      { transactions: linked?.total ?? 0 },
    );
  }
  // Tasks are the record of what was done for the client (Effy's rule): they block the deletion too.
  // Task-module configuration (responsible per department) goes with the client.
  const [withTasks] = await db
    .select({ total: countAll() })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.clientId, id)));
  if ((withTasks?.total ?? 0) > 0) {
    throw new ConflictError(
      'Este cliente possui tarefas vinculadas e não pode ser excluído. Se ele deixou de ser atendido, use "Inativar".',
      { tasks: withTasks?.total ?? 0 },
    );
  }
  // Boletos (any status) are the record of what was charged through the bank and stay for the legal
  // retention: the foreign key would refuse the deletion anyway, with a generic message (audit 15/12/2026,
  // DADOS15-4).
  const [withBoletos] = await db
    .select({ total: countAll() })
    .from(boletos)
    .where(and(eq(boletos.workspaceId, workspaceId), eq(boletos.clientId, id)));
  if ((withBoletos?.total ?? 0) > 0) {
    throw new ConflictError(
      'Este cliente possui boletos emitidos e não pode ser excluído. Se ele deixou de ser atendido, use "Inativar".',
      { boletos: withBoletos?.total ?? 0 },
    );
  }
  await db.delete(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, id)));
}

export async function inactivateClient(db: DbExecutor, workspaceId: string, id: string, input: InactivationInput): Promise<Client> {
  const row = await getClientOrThrow(db, workspaceId, id);
  if (row.status === 'inactive') throw new ConflictError('Este cliente já está inativo');
  if (input.date < row.contractStartDate!) {
    throw new ValidationError(
      `A inativação não pode ser anterior ao início do contrato (${formatDateBR(row.contractStartDate)})`,
    );
  }
  const cipher = await getCipher(workspaceId);
  await db
    .update(contacts)
    .set({
      status: 'inactive',
      inactivatedAt: input.date,
      inactivationReason: input.reason,
      inactivationNotes: await cipher.encrypt(TABLE, 'inactivationNotes', input.notes),
      // Moved to another accounting office: the office no longer keeps the client's portal accesses
      // (LGPD art. 6º III and 16; audit 30/11/2026, D1). Other reasons may be temporary.
      ...(input.reason === 'accounting_transfer' ? { simplesAccessCode: null, accountantPassword: null } : {}),
    })
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, id)));
  return getClient(db, workspaceId, id, FULL_VIEW);
}

/** Years an inactive client's records are kept for the tax authorities (CTN art. 173/174: 5 years). */
export const INACTIVE_CLIENT_RETENTION_YEARS = 5;

/**
 * Daily clean-up (jobs/daily.ts): once a client has been inactive past the fiscal retention, the
 * portal accesses and the responsible person's CPF, e-mail and phone go (LGPD art. 15 and 16; audit
 * 30/11/2026, D1). The company itself and its history stay, as the records of what was done.
 */
export async function purgeInactiveClientData(db: DbExecutor, workspaceId: string, onDate: ISODate): Promise<number> {
  const cleared = await db
    .update(contacts)
    .set({ simplesAccessCode: null, accountantPassword: null, responsibleDocument: null, responsibleEmail: null, responsiblePhone: null })
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        eq(contacts.kind, 'client'),
        eq(contacts.status, 'inactive'),
        sql`${contacts.inactivatedAt} < ${onDate}::date - make_interval(years => ${INACTIVE_CLIENT_RETENTION_YEARS})`,
        or(
          isNotNull(contacts.simplesAccessCode),
          isNotNull(contacts.accountantPassword),
          isNotNull(contacts.responsibleDocument),
          isNotNull(contacts.responsibleEmail),
          isNotNull(contacts.responsiblePhone),
        ),
      ),
    )
    .returning({ id: contacts.id });
  return cleared.length;
}

export async function reactivateClient(db: DbExecutor, workspaceId: string, id: string): Promise<Client> {
  await getClientOrThrow(db, workspaceId, id);
  await db
    .update(contacts)
    .set({ status: 'active', inactivatedAt: null, inactivationReason: null, inactivationNotes: null })
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, id)));
  return getClient(db, workspaceId, id, FULL_VIEW);
}

// ---------------------------------------------------------------------------
// Fees (honorários): one-year periods, back to back from the contract start
// ---------------------------------------------------------------------------

async function feeRows(db: DbExecutor, workspaceId: string, clientId: string) {
  return db
    .select()
    .from(clientFees)
    .where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.clientId, clientId)))
    .orderBy(desc(clientFees.periodIndex));
}

async function getFeeOrThrow(db: DbExecutor, workspaceId: string, clientId: string, feeId: string) {
  const [row] = await db
    .select()
    .from(clientFees)
    .where(and(eq(clientFees.id, feeId), eq(clientFees.workspaceId, workspaceId), eq(clientFees.clientId, clientId)));
  if (!row) throw new NotFoundError('Vigência não encontrada');
  return row;
}

export async function listFees(db: DbExecutor, workspaceId: string, clientId: string): Promise<ClientFeesResponse> {
  const client = await getClientOrThrow(db, workspaceId, clientId);
  const rows = await feeRows(db, workspaceId, clientId);
  const items = rows.map((r) => toFee(r));
  const last = rows[0];
  return {
    current: pickFees(items, client, today()).current,
    items,
    next: nextFeePeriod(client.contractStartDate!, last ? { index: last.periodIndex, startDate: last.startDate, endDate: last.endDate } : null),
  };
}

/**
 * Registers the next period: by default 12 months after the previous one (the first from the contract
 * start). With dates typed (the pencil): a start inside the current period ends it the day before
 * ("encerrar antecipadamente", e.g. a change of regime mid-year); a start on or before the current one's
 * start is refused.
 */
export async function addFee(db: DbExecutor, workspaceId: string, clientId: string, input: FeeInput): Promise<ClientFee> {
  const client = await getClientOrThrow(db, workspaceId, clientId);
  const [last] = await feeRows(db, workspaceId, clientId);
  // Default: the contract's calendar while the previous period keeps its default dates (29/02 included).
  const standard = nextFeePeriod(client.contractStartDate!, last ? { index: last.periodIndex, startDate: last.startDate, endDate: last.endDate } : null);
  const startDate = input.startDate ?? standard.startDate;
  const endDate = input.endDate ?? (input.startDate ? twelveMonthsFrom(startDate).endDate : standard.endDate);
  if (endDate < startDate) throw new ValidationError('O fim da vigência deve ser depois do início');
  if (Number(endDate.slice(0, 4)) > MAX_YEAR) throw new ValidationError(`A vigência deve terminar até ${MAX_YEAR}`);
  if (last && startDate <= last.startDate) {
    throw new ValidationError(`A nova vigência deve começar depois de ${formatDateBR(last.startDate)} (início da vigência anterior)`);
  }
  if (client.status === 'inactive' && client.inactivatedAt && startDate > client.inactivatedAt) {
    throw new ValidationError(
      `O cliente foi inativado em ${formatDateBR(client.inactivatedAt)}: não há vigência a partir de ${formatDateBR(startDate)}`,
    );
  }
  if (last && startDate <= last.endDate) {
    await db
      .update(clientFees)
      .set({ endDate: addDays(startDate, -1) })
      .where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.id, last.id)));
  }
  const [row] = await db
    .insert(clientFees)
    .values({
      workspaceId,
      clientId,
      periodIndex: last ? last.periodIndex + 1 : 0,
      startDate,
      endDate,
      dueDay: input.dueDay ?? last?.dueDay ?? client.feeDueDay ?? DEFAULT_FEE_DUE_DAY,
      amount: input.amount,
      employeeFee: input.employeeFee,
      discountBps: input.discountBps,
      feeExempt: input.feeExempt,
      employeeFeeExempt: input.employeeFeeExempt,
    })
    .returning();
  return toFee(row!);
}

/** Values, due day and (the pencil) dates; the dates may not overlap the periods before and after. */
export async function updateFee(
  db: DbExecutor,
  workspaceId: string,
  clientId: string,
  feeId: string,
  input: FeeInput,
): Promise<ClientFee> {
  await getClientOrThrow(db, workspaceId, clientId);
  const fee = await getFeeOrThrow(db, workspaceId, clientId, feeId);
  const startDate = input.startDate ?? fee.startDate;
  const endDate = input.endDate ?? fee.endDate;
  if (endDate < startDate) throw new ValidationError('O fim da vigência deve ser depois do início');
  const rows = await feeRows(db, workspaceId, clientId);
  const before = rows.find((r) => r.periodIndex === fee.periodIndex - 1);
  const after = rows.find((r) => r.periodIndex === fee.periodIndex + 1);
  if (before && startDate <= before.endDate) {
    throw new ValidationError(`A vigência anterior vai até ${formatDateBR(before.endDate)}: comece depois dessa data ou ajuste a anterior`);
  }
  if (after && endDate >= after.startDate) {
    throw new ValidationError(`A vigência seguinte começa em ${formatDateBR(after.startDate)}: termine antes dessa data ou ajuste a seguinte`);
  }
  const [row] = await db
    .update(clientFees)
    .set({
      startDate,
      endDate,
      dueDay: input.dueDay ?? fee.dueDay,
      amount: input.amount,
      employeeFee: input.employeeFee,
      discountBps: input.discountBps,
      feeExempt: input.feeExempt,
      employeeFeeExempt: input.employeeFeeExempt,
    })
    .where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.id, feeId)))
    .returning();
  return toFee(row!);
}

/** Only the most recent period can be removed: the others stay back to back. */
export async function deleteFee(db: DbExecutor, workspaceId: string, clientId: string, feeId: string): Promise<void> {
  await getClientOrThrow(db, workspaceId, clientId);
  const fee = await getFeeOrThrow(db, workspaceId, clientId, feeId);
  const [last] = await feeRows(db, workspaceId, clientId);
  if (last && last.periodIndex !== fee.periodIndex) {
    throw new ValidationError('Só a vigência mais recente pode ser excluída');
  }
  await db.delete(clientFees).where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.id, feeId)));
  // A period that started inside the previous one ended it the day before ("Nova vigência" mid-year):
  // removing it gives the previous one back its 12 months (audit 08/12/2026).
  const before = (await feeRows(db, workspaceId, clientId))[0];
  if (before && before.endDate === addDays(fee.startDate, -1)) {
    const client = await getClientOrThrow(db, workspaceId, clientId);
    const standard = feePeriod(client.contractStartDate!, before.periodIndex);
    const endDate = standard.startDate === before.startDate ? standard.endDate : twelveMonthsFrom(before.startDate).endDate;
    if (endDate > before.endDate) {
      await db.update(clientFees).set({ endDate }).where(and(eq(clientFees.workspaceId, workspaceId), eq(clientFees.id, before.id)));
    }
  }
}
