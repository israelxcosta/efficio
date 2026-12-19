// Zod schemas for every API input (bodies and query strings).
// The API validates with them and the web reuses them in react-hook-form.

import { z } from 'zod';
import { reauthenticateSchema } from './saas';
import {
  ACCOUNT_TYPES,
  BANK_CODES,
  BOLETO_ISSUERS,
  BOLETO_STATUSES,
  CARD_BRANDS,
  CATEGORY_TYPES,
  CLIENT_CREDENTIAL_FIELDS,
  CLIENT_DOCUMENT_KINDS,
  CLIENT_DOCUMENT_NOTE_MAX,
  CLIENT_STATUSES,
  CONTACT_KINDS,
  CONTRACT_BLOCK_RULES,
  CONTRACT_BLOCK_TYPES,
  DEFAULT_COLOR,
  FREQUENCIES,
  GRANULARITIES,
  ICON_NAMES,
  INACTIVATION_REASONS,
  MAX_ATTACHMENT_BYTES,
  MAX_CLIENT_DOCUMENTS,
  MAX_CONTRACT_BLOCK_CHARS,
  MAX_CONTRACT_BLOCKS,
  MAX_CONTRACT_TOTAL_CHARS,
  MAX_FEE_ADJUSTMENT_BPS,
  MAX_FEE_ADJUSTMENT_CLIENTS,
  MAX_OFFICE_IMAGE_BYTES,
  MAX_RECURRENCE_COUNT,
  MAX_RECURRENCE_INTERVAL,
  MAX_REFERENCE_OFFSET,
  MAX_UNION_CYCLES,
  NON_BUSINESS_DAY_RULES,
  PAYMENT_METHODS,
  PIX_KEY_TYPES,
  RECURRENCE_ENDS,
  RECURRENCE_FREQUENCIES,
  RECURRENCE_KINDS,
  RECURRENCE_NON_BUSINESS_DAY_RULES,
  RECURRENCE_ORIGINS,
  RECURRENCE_PERIODS,
  SERIES_SCOPES,
  SIMPLES_ACCESS_REGIMES,
  SIMPLES_ANNEXES,
  TASK_ATTACHMENT_CONTENT_TYPES,
  TASK_DUE_BUCKETS,
  TASK_KINDS,
  TASK_PRIORITIES,
  MEMBER_REQUEST_CHANNELS,
  TASK_REQUEST_CHANNELS,
  TASK_RECURRENCE_APPLY_TO,
  TASK_SCOPES,
  TASK_SITUATIONS,
  TASK_STATUSES,
  TAX_REGIMES,
  TRANSACTION_STATUSES,
  UNION_CYCLE_MAX_YEAR,
  UNION_CYCLE_MIN_YEAR,
  UNION_SITUATIONS,
} from './constants';
import { REGIME_GROUP_FROM_MONTHS, REGIME_GROUP_ITEMS, REGIME_GROUP_REGIMES } from './regime-groups';
import { COMMON_PASSWORD_MESSAGE, isCommonPassword } from './utils/common-passwords';
import { CLIENT_TOTALS_FILTERS, CLIENT_TOTALS_SORT_FIELDS, SORT_DIRECTIONS } from './utils/client-totals';
import { isISODate } from './utils/dates';
import { OCCURRENCE_PERIOD_RE, sanitizeFileName, TASK_TIME_RE } from './utils/tasks';
import { isValidCNPJ, isValidCPF, isValidDocument, isValidPhone, onlyDigits } from './utils/documents';
import { whatsappGroupLink } from './utils/whatsapp';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const idSchema = z.uuid({ message: 'ID inválido' });

/**
 * Calendar years accepted from clients. Postgres has no year 0 and reports reach back a year before
 * `from` (opening balances, history), so far-off years would surface as database errors (500).
 */
export const MIN_YEAR = 1900;
export const MAX_YEAR = 2199;

const inYearRange = (value: string) => {
  const year = Number(value.slice(0, 4));
  return year >= MIN_YEAR && year <= MAX_YEAR;
};

export const isoDateSchema = z
  .string()
  .refine(isISODate, { message: 'Data inválida (use AAAA-MM-DD)' })
  .refine(inYearRange, { message: `Use uma data entre ${MIN_YEAR} e ${MAX_YEAR}` });

export const monthKeySchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Mês inválido (use AAAA-MM)' })
  .refine(inYearRange, { message: `Use um mês entre ${MIN_YEAR} e ${MAX_YEAR}` });

/** Positive amount in cents. */
export const amountSchema = z
  .int({ message: 'Valor inválido' })
  .positive({ message: 'Informe um valor maior que zero' })
  .max(100_000_000_000, { message: 'Valor muito alto' });

/** Any amount in cents (balances may be negative). */
export const signedAmountSchema = z
  .int({ message: 'Valor inválido' })
  .min(-100_000_000_000)
  .max(100_000_000_000);

export const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, { message: 'Cor inválida' });
export const iconSchema = z.enum(ICON_NAMES);
export const bankCodeSchema = z.enum(BANK_CODES);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const requiredName = (max = 80) =>
  z.string().trim().min(1, { message: 'Informe o nome' }).max(max, { message: `Máximo de ${max} caracteres` });

const dayOfMonth = z.int().min(1, { message: 'Dia inválido' }).max(31, { message: 'Dia inválido' });

/** Query-string pagination. */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const dateRangeQuerySchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((v) => v.from <= v.to, { message: 'Data inicial maior que a final', path: ['to'] });

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const registerSchema = z.object({
  name: requiredName(80),
  email: z.email({ message: 'E-mail inválido' }).trim().toLowerCase().max(254, { message: 'E-mail inválido' }),
  password: z
    .string()
    .min(10, { message: 'A senha deve ter ao menos 10 caracteres' })
    .max(128, { message: 'Senha muito longa' })
    .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), { message: 'Use letras e números' })
    .refine((v) => !isCommonPassword(v), { message: COMMON_PASSWORD_MESSAGE }),
  /** Name of the company (business workspace) created with the account; "Minha empresa" when blank. */
  companyName: optionalText(60),
  /** LGPD: explicit acceptance of the terms of use and privacy policy. */
  acceptTerms: z.literal(true, { message: 'Aceite os termos de uso e a política de privacidade' }),
  /**
   * Token of the invite link (`/convite/<token>`). With it the account joins the inviting workspace
   * (the e-mail must be the invited one) and no company is created; it is the only way to sign up while
   * public sign-up is off (`SIGNUP_DISABLED_ERROR`).
   */
  inviteToken: z.string().trim().min(20, { message: 'Convite inválido' }).max(200, { message: 'Convite inválido' }).optional(),
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.email({ message: 'E-mail inválido' }).trim().toLowerCase().max(254, { message: 'E-mail inválido' }),
  // Bounded like `currentPasswordSchema` (saas.ts): the hash must not run over a megabyte of input.
  password: z.string().min(1, { message: 'Informe a senha' }).max(1024, { message: 'Senha muito longa' }),
  /**
   * Signing in from an invite page (03/12/2026): someone removed from every team (no workspace, refused
   * like a wrong password) gets back in only with a valid invite for their e-mail, which is accepted.
   */
  inviteToken: z.string().trim().min(20, { message: 'Convite inválido' }).max(200, { message: 'Convite inválido' }).optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const updateProfileSchema = z.object({
  name: requiredName(80),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

// ---------------------------------------------------------------------------
// Categories (a subcategory is a category with parentId; it inherits the parent's type)
// ---------------------------------------------------------------------------

export const categoryInputSchema = z.object({
  name: requiredName(60),
  type: z.enum(CATEGORY_TYPES),
  icon: iconSchema.default('tag'),
  color: colorSchema.default('#152B61'),
  parentId: idSchema.nullish().transform((v) => v ?? null),
});
export type CategoryInput = z.input<typeof categoryInputSchema>;

export const categoryQuerySchema = z.object({
  type: z.enum(CATEGORY_TYPES).optional(),
  includeArchived: z.stringbool().optional(),
});

export const categoryUpdateSchema = categoryInputSchema
  .omit({ type: true, parentId: true })
  .extend({
    archived: z.boolean().optional(),
    /** Moves a subcategory to another main category of the same type (its entries go along). */
    parentId: idSchema.optional(),
  });
export type CategoryUpdateInput = z.input<typeof categoryUpdateSchema>;

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export const accountInputSchema = z.object({
  name: requiredName(60),
  type: z.enum(ACCOUNT_TYPES),
  bank: bankCodeSchema.nullish().transform((v) => v ?? null),
  color: colorSchema.default('#152B61'),
  icon: iconSchema.default('wallet'),
  initialBalance: signedAmountSchema.default(0),
  /** Whether the account counts toward the "saldo em contas" total. */
  includeInTotal: z.boolean().default(true),
  archived: z.boolean().default(false),
  /** "Conta padrão" (14/12/2026): one per office; the generated fees land on it. An archived account never is. */
  isDefault: z.boolean().default(false),
});
export type AccountInput = z.input<typeof accountInputSchema>;

export const accountQuerySchema = z.object({
  includeArchived: z.stringbool().optional(),
});

// ---------------------------------------------------------------------------
// Credit cards
// ---------------------------------------------------------------------------

export const creditCardInputSchema = z.object({
  name: requiredName(60),
  bank: bankCodeSchema,
  brand: z.enum(CARD_BRANDS),
  limit: amountSchema,
  closingDay: dayOfMonth,
  dueDay: dayOfMonth,
  color: colorSchema.default('#152B61'),
  /** Account suggested when paying the invoice. */
  defaultAccountId: idSchema.nullish().transform((v) => v ?? null),
  archived: z.boolean().default(false),
});
export type CreditCardInput = z.input<typeof creditCardInputSchema>;

export const payInvoiceSchema = z.object({
  accountId: idSchema,
  date: isoDateSchema,
  /** Defaults to the unpaid total of the invoice. Only full payment is supported. */
  amount: amountSchema.optional(),
});
export type PayInvoiceInput = z.infer<typeof payInvoiceSchema>;

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

export const goalInputSchema = z.object({
  name: requiredName(60),
  targetAmount: amountSchema,
  deadline: isoDateSchema.nullish().transform((v) => v ?? null),
  icon: iconSchema.default('target'),
  color: colorSchema.default('#152B61'),
  accountId: idSchema.nullish().transform((v) => v ?? null),
  notes: optionalText(500),
  archived: z.boolean().default(false),
});
export type GoalInput = z.input<typeof goalInputSchema>;

export const goalContributionInputSchema = z.object({
  /** Negative values register a withdrawal from the goal. */
  amount: signedAmountSchema.refine((v) => v !== 0, { message: 'Informe um valor' }),
  date: isoDateSchema,
  note: optionalText(200),
});
export type GoalContributionInput = z.input<typeof goalContributionInputSchema>;

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

const optionalEmail = () =>
  z
    .union([z.email({ message: 'E-mail inválido' }).max(254, { message: 'E-mail inválido' }), z.literal('')])
    .nullish()
    .transform((v) => (v ? v.toLowerCase() : null));

const optionalPhone = () =>
  z
    .string()
    .nullish()
    .transform((v) => (v ? onlyDigits(v) : null))
    .refine((v) => v === null || isValidPhone(v), { message: 'Telefone inválido' });

/** Most extra recipients of the deliveries by e-mail. */
export const MAX_EXTRA_EMAILS = 5;

/**
 * Extra e-mails of the company (owner, 02/12/2026): the deliveries by e-mail go to the company's e-mail
 * and to these. Blank items are dropped, repeated ones merged; absent keeps what is stored.
 */
const extraEmails = () =>
  z
    .array(z.union([z.email({ message: 'E-mail inválido' }).max(254, { message: 'E-mail inválido' }), z.literal('')]))
    .nullish()
    .transform((v) => (v === undefined ? undefined : [...new Set((v ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))]))
    .refine((v) => v === undefined || v.length <= MAX_EXTRA_EMAILS, { message: `Até ${MAX_EXTRA_EMAILS} e-mails adicionais` });

/** The extra e-mails as stored (one per line, encrypted as a single field); null when none. */
export function joinExtraEmails(list: readonly string[]): string | null {
  return list.length ? list.join('\n') : null;
}

/** The stored extra e-mails as a list. */
export function splitExtraEmails(value: string | null | undefined): string[] {
  return (value ?? '').split('\n').map((e) => e.trim()).filter(Boolean);
}

/** The client's WhatsApp group: its invite link (`chat.whatsapp.com/…`), the only address that opens a group. */
const optionalWhatsappGroup = () =>
  z
    .string()
    .max(200, { message: 'Link inválido' })
    .nullish()
    .transform((v) => (v?.trim() ? v.trim() : null))
    .refine((v) => v === null || whatsappGroupLink(v) !== null, { message: 'Cole o link de convite do grupo (chat.whatsapp.com/…)' })
    .transform((v) => (v === null ? null : whatsappGroupLink(v)));

/** Address and notes, shared by suppliers and clients. */
const addressFields = {
  zipCode: z
    .string()
    .nullish()
    .transform((v) => (v ? onlyDigits(v) : null))
    .refine((v) => v === null || v.length === 8, { message: 'CEP inválido' }),
  street: optionalText(120),
  number: optionalText(20),
  complement: optionalText(60),
  district: optionalText(80),
  city: optionalText(80),
  state: z
    .string()
    .trim()
    .toUpperCase()
    .length(2, { message: 'UF inválida' })
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v : null)),
  notes: optionalText(500),
};

/** Suppliers (fornecedores). Clients have their own, richer schema below. */
export const contactInputSchema = z.object({
  name: requiredName(120),
  document: z
    .string()
    .nullish()
    .transform((v) => (v ? onlyDigits(v) : null))
    .refine((v) => v === null || isValidDocument(v), { message: 'CPF/CNPJ inválido' }),
  email: optionalEmail(),
  phone: optionalPhone(),
  ...addressFields,
});
export type ContactInput = z.input<typeof contactInputSchema>;

export const contactQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(80).optional(),
  kind: z.enum(CONTACT_KINDS).optional(),
});

// ---------------------------------------------------------------------------
// Clients (empresas atendidas) and their fees (honorários)
// ---------------------------------------------------------------------------

const requiredDate = (message: string) => z.string({ message }).min(1, { message }).pipe(isoDateSchema);

const optionalDate = () =>
  z
    .union([z.literal(''), isoDateSchema])
    .nullish()
    .transform((v) => (v ? v : null));

export const cnpjSchema = z
  .string({ message: 'Informe o CNPJ' })
  .transform((v) => onlyDigits(v))
  .superRefine((v, ctx) => {
    if (!v) ctx.addIssue({ code: 'custom', message: 'Informe o CNPJ' });
    else if (!isValidCNPJ(v)) ctx.addIssue({ code: 'custom', message: 'CNPJ inválido' });
  });

/** Optional text that, when absent (`undefined`), means "keep what is stored"; empty becomes null. */
const keepableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, { message: `Máximo de ${max} caracteres` })
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v ? v : null));

/** State/municipal registration: digits, letters and the usual separators. */
const keepableRegistration = () =>
  keepableText(40).refine((v) => !v || /^[0-9A-Za-z./ -]+$/.test(v), { message: 'Inscrição inválida' });

/** CPF (digits only), absent = keep, empty = remove. */
const keepableCpf = () =>
  z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v ? onlyDigits(v) : null))
    .refine((v) => !v || isValidCPF(v), { message: 'CPF inválido' });

/**
 * An encrypted access in three states, so the form never needs to read the stored value: `keep` (or
 * the field absent), `set` with the new value, `clear`.
 */
export const credentialUpdateSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('keep') }),
  z.object({
    action: z.literal('set'),
    value: z
      .string()
      .max(200, { message: 'Máximo de 200 caracteres' })
      .refine((v) => v.trim().length > 0, { message: 'Informe o acesso' }),
  }),
  z.object({ action: z.literal('clear') }),
]);
export type CredentialUpdateInput = z.infer<typeof credentialUpdateSchema>;

/** A document of the client (the list in the client form). `id` keeps an existing one. */
export const clientDocumentInputSchema = z
  .object({
    id: idSchema.optional(),
    kind: z.enum(CLIENT_DOCUMENT_KINDS, { message: 'Escolha o tipo do documento.' }),
    /** Name of an "Outro…" document. */
    customName: optionalText(80),
    expiresAt: optionalDate(),
    /** "Ex.: A1, emitido pela Certisign". */
    note: optionalText(CLIENT_DOCUMENT_NOTE_MAX),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'other' && !v.customName) {
      ctx.addIssue({ code: 'custom', path: ['customName'], message: 'Informe o nome do documento.' });
    }
  })
  .transform((v) => ({ ...v, customName: v.kind === 'other' ? v.customName : null }));
export type ClientDocumentInput = z.input<typeof clientDocumentInputSchema>;

/** Reveals one access of a client (POST, never cached; audited). */
export const clientCredentialRevealSchema = z.object({
  field: z.enum(CLIENT_CREDENTIAL_FIELDS, { message: 'Acesso inválido' }),
});
export type ClientCredentialRevealInput = z.infer<typeof clientCredentialRevealSchema>;

/** Documents of a client: the full list (replaces the stored one). */
const clientDocumentListSchema = z
  .array(clientDocumentInputSchema)
  .max(MAX_CLIENT_DOCUMENTS, { message: `Máximo de ${MAX_CLIENT_DOCUMENTS} documentos por cliente` })
  .superRefine((list, ctx) => {
    const ids = list.map((d) => d.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Documento repetido na lista' });
  });

/** Fields of the client form (`clientInputSchema`); the registration PATCH reuses their rules. */
const clientFields = {
    /** Razão social. */
    name: z
      .string({ message: 'Informe a razão social' })
      .trim()
      .min(1, { message: 'Informe a razão social' })
      .max(160, { message: 'Máximo de 160 caracteres' }),
    /** Nome fantasia. */
    tradeName: optionalText(160),
    document: cnpjSchema,
    /** Data de abertura (Receita Federal). */
    openedAt: optionalDate(),
    /** CNAE principal, e.g. "6920-6/01 — Atividades de contabilidade". */
    mainActivity: optionalText(200),
    email: optionalEmail(),
    extraEmails: extraEmails(),
    phone: optionalPhone(),
    responsibleName: optionalText(120),
    responsibleEmail: optionalEmail(),
    responsiblePhone: optionalPhone(),
    whatsappGroup: optionalWhatsappGroup(),
    taxRegime: z.enum(TAX_REGIMES, { message: 'Selecione o regime tributário' }),
    simplesAnnex: z
      .union([z.literal(''), z.enum(SIMPLES_ANNEXES)])
      .nullish()
      .transform((v) => (v ? v : null)),
    /** The first fee period starts on this date. */
    contractStartDate: requiredDate('Informe a data de início do contrato'),
    /** Day of the month the fee is due (in the month after the competence); clamped to short months. */
    feeDueDay: dayOfMonth.default(10),
    ...addressFields,
    // Phase 3 (spec §13.8): every field below is optional and, when absent from a PUT, keeps what is
    // stored (forms of earlier versions do not know them and must not wipe them).
    /** Inscrição estadual; cleared when `stateRegistrationExempt` is true. */
    stateRegistration: keepableRegistration(),
    /** "Isenta de inscrição estadual". */
    stateRegistrationExempt: z.boolean().optional(),
    /** Inscrição municipal. */
    municipalRegistration: keepableRegistration(),
    /** CPF of the responsible person (the contract needs it): personal data, stored encrypted. */
    responsibleDocument: keepableCpf(),
    /** Access code of the Simples Nacional portal (Simples Nacional and MEI only): keep, set or clear. */
    simplesAccessCode: credentialUpdateSchema.optional(),
    /** The office's password in this client's portals: keep, set or clear. */
    accountantPassword: credentialUpdateSchema.optional(),
    /** Documents with expiry date: the full list (replaces the stored one); absent = keep. */
    documents: clientDocumentListSchema.optional(),
};

export const clientInputSchema = z
  .object(clientFields)
  .superRefine((v, ctx) => {
    if (v.taxRegime === 'simples_nacional' && !v.simplesAnnex) {
      ctx.addIssue({ code: 'custom', path: ['simplesAnnex'], message: 'Selecione o anexo do Simples Nacional' });
    }
    if (v.simplesAccessCode?.action === 'set' && !(SIMPLES_ACCESS_REGIMES as readonly string[]).includes(v.taxRegime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['simplesAccessCode'],
        message: 'O código de acesso do Simples Nacional só vale para clientes do Simples Nacional ou MEI',
      });
    }
  })
  .transform((v) => ({
    ...v,
    simplesAnnex: v.taxRegime === 'simples_nacional' ? v.simplesAnnex : null,
    // Exempt: no registration number.
    stateRegistration: v.stateRegistrationExempt === true ? null : v.stateRegistration,
  }));
export type ClientInput = z.input<typeof clientInputSchema>;

/**
 * Fields of the client that the registry (`clients` permission) edits: registration, address,
 * contacts, tax regime and the state/municipal registrations. The rest of the form is financial
 * (contract start, fee due day, notes, the responsible's CPF: `finance`) or has its own route
 * (accesses: `clientCredentials`; documents: `/clients/:id/documents`).
 */
export const CLIENT_REGISTRATION_FIELDS = [
  'name',
  'tradeName',
  'document',
  'openedAt',
  'mainActivity',
  'email',
  'extraEmails',
  'phone',
  'responsibleName',
  'responsibleEmail',
  'responsiblePhone',
  'whatsappGroup',
  'taxRegime',
  'simplesAnnex',
  'zipCode',
  'street',
  'number',
  'complement',
  'district',
  'city',
  'state',
  'stateRegistration',
  'stateRegistrationExempt',
  'municipalRegistration',
] as const satisfies readonly (keyof typeof clientFields)[];
export type ClientRegistrationField = (typeof CLIENT_REGISTRATION_FIELDS)[number];

/** PATCH field: absent (`undefined`) keeps what is stored; anything else follows `schema` (same rules and messages). */
type PatchField<O> = z.ZodOptional<z.ZodPipe<z.ZodUnknown, z.ZodTransform<O | undefined, unknown>>>;
function patchable<T extends z.ZodType>(schema: T): PatchField<z.output<T>> {
  return z
    .unknown()
    .transform((value, ctx): z.output<T> | undefined => {
      if (value === undefined) return undefined;
      const parsed = schema.safeParse(value);
      if (parsed.success) return parsed.data;
      for (const issue of parsed.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
      return z.NEVER;
    })
    .optional();
}

const registrationShape = Object.fromEntries(CLIENT_REGISTRATION_FIELDS.map((k) => [k, patchable(clientFields[k])])) as {
  [K in ClientRegistrationField]: PatchField<z.output<(typeof clientFields)[K]>>;
};

/**
 * `PATCH /clients/:id/registration` (permission `clients`): only the registration fields, each one
 * optional (absent = keep; empty or null = remove, for the optional ones). Any other field — fees,
 * contract, notes, the responsible's CPF, accesses, documents — is refused (400), never ignored. The
 * rules that depend on what is stored (Simples Nacional annex, exemption) are checked by the API.
 */
export const clientRegistrationInputSchema = z
  .strictObject(registrationShape, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? 'Estes dados não são alterados pelo cadastro do cliente: honorários, vigências, contrato, observações e CPF do responsável ficam no Financeiro; acessos e documentos têm telas próprias.'
        : undefined,
  })
  .transform((v) => (v.stateRegistrationExempt === true ? { ...v, stateRegistration: null } : v));
/** Every field optional; the same input types as the client form. */
export type ClientRegistrationInput = Partial<Pick<ClientInput, ClientRegistrationField>>;

/** `POST /clients/import/preview` and `/clients/import` (permission `clients`): the filled template (CSV text). */
export const clientImportInputSchema = z.object({
  content: z.string().min(1, { message: 'Arquivo vazio' }).max(1_000_000, { message: 'Arquivo grande demais (máximo de 1 MB)' }),
});
export type ClientImportInput = z.infer<typeof clientImportInputSchema>;

/** `PUT /clients/:id/documents` (permission `clients`): the full list replaces the stored one. */
export const clientDocumentsInputSchema = z.object({ documents: clientDocumentListSchema });
export type ClientDocumentsInput = z.input<typeof clientDocumentsInputSchema>;

export const clientQuerySchema = paginationQuerySchema.extend({
  /** Razão social / nome fantasia (partial) or CNPJ (exact). */
  search: z.string().trim().max(80).optional(),
  status: z.enum([...CLIENT_STATUSES, 'all']).default('all'),
  taxRegime: z.enum(TAX_REGIMES).optional(),
});
export type ClientQuery = z.input<typeof clientQuerySchema>;

export const clientInactivationSchema = z
  .object({
    date: requiredDate('Informe a data da inativação'),
    reason: z.enum(INACTIVATION_REASONS, { message: 'Selecione o motivo' }),
    notes: optionalText(500),
  })
  .refine((v) => v.reason !== 'other' || Boolean(v.notes), { path: ['notes'], message: 'Descreva o motivo' });
export type ClientInactivationInput = z.input<typeof clientInactivationSchema>;

/**
 * One fee period (vigência). Without dates the server fills 12 months after the previous one (or from the
 * contract start); with dates (owner, 08/12/2026: the pencil next to the period) they are used as typed —
 * a new period starting inside the current one ends the current one the day before.
 */
export const clientFeeInputSchema = z
  .object({
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  /** Day of the month the fee falls due, in the month after the competence (moved from the client, 08/12/2026). */
  dueDay: dayOfMonth.optional(),
  /** Honorário mensal, in cents (0 when the client is exempt). */
  amount: z.int({ message: 'Valor inválido' }).min(0, { message: 'Valor inválido' }).max(100_000_000_000, { message: 'Valor muito alto' }),
  /** Clients the office does not charge (owner, 02/12/2026): no monthly fee is generated. */
  feeExempt: z.boolean().default(false),
  /** No "taxa por empregado" for this client. */
  employeeFeeExempt: z.boolean().default(false),
  /** Taxa por empregado (per employee, per month), in cents. */
  employeeFee: z
    .int({ message: 'Valor inválido' })
    .min(0, { message: 'Valor inválido' })
    .max(100_000_000_000, { message: 'Valor muito alto' })
    .default(0),
  /**
   * Discount for paying the fee by its due date, in basis points (500 = 5%); 0 = none. Copied into
   * each fee generated in the period (`Transaction.feeDiscountBps`).
   */
  discountBps: z
    .int({ message: 'Percentual inválido' })
    .min(0, { message: 'Percentual inválido' })
    .max(9_999, { message: 'O desconto deve ser menor que 100%' })
    .default(0),
  })
  .refine((v) => v.feeExempt || v.amount > 0, { path: ['amount'], message: 'Informe um valor maior que zero' })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { path: ['endDate'], message: 'O fim deve ser depois do início' })
  // Exempt: the values are zero (the server never keeps a value the client does not pay).
  .transform((v) => ({
    ...v,
    amount: v.feeExempt ? 0 : v.amount,
    discountBps: v.feeExempt ? 0 : v.discountBps,
    employeeFee: v.employeeFeeExempt ? 0 : v.employeeFee,
  }));
export type ClientFeeInput = z.input<typeof clientFeeInputSchema>;

export const cnpjParamsSchema = z.object({ cnpj: cnpjSchema });
/** `GET /cep/:cep`: 8 digits (with or without the hyphen). */
/** `GET /cnae/:code`: a CNAE subclass, 7 digits (with or without `-` and `/`, e.g. 4752-1/00). */
export const cnaeParamsSchema = z.object({
  code: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^\d{7}$/.test(v), { message: 'CNAE inválido: informe os 7 dígitos' }),
});

/** `4752100` → `4752-1/00` (the official notation of a CNAE subclass). */
export function formatCnae(digits: string): string {
  const d = digits.replace(/\D/g, '');
  return d.length === 7 ? `${d.slice(0, 4)}-${d.slice(4, 5)}/${d.slice(5)}` : digits;
}

export const cepParamsSchema = z.object({
  cep: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^\d{8}$/.test(v), { message: 'CEP inválido' }),
});

// ---------------------------------------------------------------------------
// Transactions (contas a pagar / a receber / lançamentos)
// ---------------------------------------------------------------------------

const transactionBaseSchema = z.object({
  type: z.enum(['income', 'expense']),
  description: z
    .string()
    .trim()
    .min(1, { message: 'Informe a descrição' })
    .max(120, { message: 'Máximo de 120 caracteres' }),
  /** For installments with installmentAmountMode = 'total' this is the TOTAL purchase amount. */
  amount: amountSchema,
  /** Due date (vencimento) / competence date. For card purchases: purchase date. */
  date: isoDateSchema,
  paid: z.boolean().default(false),
  /** Defaults to `date` when paid. */
  paidAt: isoDateSchema.nullish().transform((v) => v ?? null),
  accountId: idSchema.nullish().transform((v) => v ?? null),
  creditCardId: idSchema.nullish().transform((v) => v ?? null),
  categoryId: idSchema.nullish().transform((v) => v ?? null),
  subcategoryId: idSchema.nullish().transform((v) => v ?? null),
  contactId: idSchema.nullish().transform((v) => v ?? null),
  paymentMethod: z
    .enum(PAYMENT_METHODS)
    .nullish()
    .transform((v) => v ?? null),
  notes: optionalText(1000),
});

export const transactionSplitSchema = z.object({
  categoryId: idSchema,
  subcategoryId: idSchema.nullish().transform((v) => v ?? null),
  amount: amountSchema,
});
export type TransactionSplitInput = z.input<typeof transactionSplitSchema>;

export const transactionInputSchema = transactionBaseSchema
  .extend({
    /**
     * Divides `amount` across categories (2–10 parts). One linked transaction is created per part
     * (same date, account, status and repetition), sharing a `splitGroupId`; the parts' categories
     * replace `categoryId`/`subcategoryId` and their amounts must add up to `amount`.
     */
    splits: z
      .array(transactionSplitSchema)
      .min(2, { message: 'Divida em pelo menos 2 categorias' })
      .max(10, { message: 'Máximo de 10 categorias' })
      .nullish()
      .transform((v) => v ?? null),
    recurrenceKind: z.enum(RECURRENCE_KINDS).default('single'),
    frequency: z.enum(FREQUENCIES).default('monthly'),
    /** installment: number of installments (2–360). */
    installments: z.int().min(2, { message: 'Mínimo de 2 parcelas' }).max(360).nullish(),
    installmentAmountMode: z.enum(['total', 'per_installment']).default('total'),
    /** recurring: number of occurrences (2–360); null/undefined = no end. */
    occurrences: z.int().min(2).max(360).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.accountId && v.creditCardId) {
      ctx.addIssue({
        code: 'custom',
        message: 'Escolha uma conta OU um cartão',
        path: ['creditCardId'],
      });
    }
    if (v.creditCardId && v.type !== 'expense') {
      ctx.addIssue({
        code: 'custom',
        message: 'Cartão de crédito só pode ser usado em despesas',
        path: ['creditCardId'],
      });
    }
    if (v.recurrenceKind === 'installment' && !v.installments) {
      ctx.addIssue({ code: 'custom', message: 'Informe a quantidade de parcelas', path: ['installments'] });
    }
    if (v.subcategoryId && !v.categoryId) {
      ctx.addIssue({ code: 'custom', message: 'Selecione a categoria', path: ['categoryId'] });
    }
    if (v.splits) {
      const sum = v.splits.reduce((acc, s) => acc + s.amount, 0);
      if (sum !== v.amount) {
        ctx.addIssue({
          code: 'custom',
          message: 'A soma das categorias deve ser igual ao valor total',
          path: ['splits'],
        });
      }
    }
  });
export type TransactionInput = z.input<typeof transactionInputSchema>;
export type TransactionInputParsed = z.output<typeof transactionInputSchema>;

/**
 * Anticipates installments of an installment purchase: the LAST `count` unpaid installments after
 * this one (all of them by default) move to `date` (default: today). On a credit card they land in
 * the invoice that receives purchases made on that date (the current open invoice).
 */
export const anticipateInstallmentsSchema = z.object({
  count: z.int().min(1, { message: 'Antecipe ao menos 1 parcela' }).max(360).optional(),
  date: isoDateSchema.optional(),
});
export type AnticipateInstallmentsInput = z.input<typeof anticipateInstallmentsSchema>;

/**
 * POST /transactions/:id/partial-payment (owner, 14/12/2026: "antecipar pagamento"): part of a pending
 * receivable/payable is settled now; the rest stays open on the same due date.
 */
export const partialPaymentSchema = z.object({
  amount: z.int({ message: 'Valor inválido' }).min(1, { message: 'Informe o valor antecipado' }).max(100_000_000_000, { message: 'Valor muito alto' }),
  paidAt: isoDateSchema,
  accountId: idSchema.nullish(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
});
export type PartialPaymentInput = z.infer<typeof partialPaymentSchema>;

export const seriesScopeQuerySchema = z.object({
  scope: z.enum(SERIES_SCOPES).default('one'),
});

/**
 * Partial update. With scope 'future'/'all' every field except date/paid/paidAt is applied to
 * the unpaid occurrences of the series (paid ones are history and stay untouched).
 */
export const transactionUpdateSchema = transactionBaseSchema
  .omit({ type: true })
  // No default here: an omitted `paid` must keep the current value.
  .extend({ paid: z.boolean() })
  .partial()
  .superRefine((v, ctx) => {
    if (v.accountId && v.creditCardId) {
      ctx.addIssue({ code: 'custom', message: 'Escolha uma conta OU um cartão', path: ['creditCardId'] });
    }
  });
export type TransactionUpdateInput = z.input<typeof transactionUpdateSchema>;

/**
 * "Gerar honorários": one receivable per client for the competence month, due on the client's
 * `feeDueDay` of the following month (the fee due in November refers to October). Uses the fee
 * period in force at the end of the competence month. `dryRun` only computes what would be created.
 */
export const generateFeesSchema = z.object({
  competence: monthKeySchema,
  dryRun: z.boolean().default(false),
});
export type GenerateFeesInput = z.input<typeof generateFeesSchema>;

/**
 * "+ Empregados" on a generated fee: employees × the client's employee fee (same fee period), as its
 * own receivable with the same due date. Sending again replaces it; 0 removes it.
 */
export const feeEmployeesSchema = z.object({
  employees: z.int({ message: 'Informe um número inteiro' }).min(0).max(100_000),
  dryRun: z.boolean().default(false),
});
export type FeeEmployeesInput = z.input<typeof feeEmployeesSchema>;

// ---------------------------------------------------------------------------
// Yearly fee adjustment in batch (reajuste anual, contract clause 3). Percentages in basis points
// (427 = 4,27%); see utils/fee-adjustments.ts.
// ---------------------------------------------------------------------------

const INDEX_RANGE_MESSAGE = 'Use um percentual entre -100% e 100%';
const APPLIED_RANGE_MESSAGE = 'Use um percentual entre 0% e 100%';
/** The contract only adjusts upwards (clause 3.3, "maior variação positiva"). */
const NEGATIVE_ADJUSTMENT_MESSAGE = 'O reajuste não pode ser negativo: o contrato só reajusta para cima';

/** Accumulated 12-month variation of an index: negative allowed. */
const indexBpsValueSchema = z
  .int({ message: 'Percentual inválido' })
  .min(-MAX_FEE_ADJUSTMENT_BPS, { message: INDEX_RANGE_MESSAGE })
  .max(MAX_FEE_ADJUSTMENT_BPS, { message: INDEX_RANGE_MESSAGE });
/** null/absent = not informed. */
const indexBpsSchema = indexBpsValueSchema.nullish().transform((v) => v ?? null);

const appliedBpsSchema = z
  .int({ message: 'Percentual inválido' })
  .min(0, { message: NEGATIVE_ADJUSTMENT_MESSAGE })
  .max(MAX_FEE_ADJUSTMENT_BPS, { message: APPLIED_RANGE_MESSAGE });

/** The same in a query string: '' or absent = not informed. */
const indexBpsQuerySchema = z
  .union([z.literal(''), z.coerce.number().pipe(indexBpsValueSchema)])
  .optional()
  .transform((v) => (v === '' || v === undefined ? null : v));

/**
 * GET /fee-adjustments/preview: the clients whose next fee period starts in `month`. With the indices
 * (and optionally the percentage) the new values come computed; without them the percentage is 0.
 */
export const feeAdjustmentPreviewQuerySchema = z.object({
  month: monthKeySchema,
  igpmBps: indexBpsQuerySchema,
  ipcaBps: indexBpsQuerySchema,
  inpcBps: indexBpsQuerySchema,
  cctBps: indexBpsQuerySchema,
  /** Percentage applied; absent = the largest positive index (0 when none). */
  appliedBps: z
    .union([z.literal(''), z.coerce.number().pipe(appliedBpsSchema)])
    .optional()
    .transform((v) => (v === '' ? undefined : v)),
  /** Adjust the fee per employee too (default yes). */
  adjustEmployeeFee: z.stringbool().default(true),
});
export type FeeAdjustmentPreviewQuery = z.input<typeof feeAdjustmentPreviewQuerySchema>;

/**
 * POST /fee-adjustments: registers the period of `month` for the selected clients with the values of
 * the previous period adjusted by the percentage (rounded to the cent; the punctuality discount is kept).
 * Clients that cannot be adjusted (already registered, no previous period…) are skipped.
 */
export const applyFeeAdjustmentSchema = z.object({
  month: monthKeySchema,
  igpmBps: indexBpsSchema,
  ipcaBps: indexBpsSchema,
  inpcBps: indexBpsSchema,
  cctBps: indexBpsSchema,
  /** Percentage applied; absent = the largest positive index (0 when none). */
  appliedBps: appliedBpsSchema.optional(),
  adjustEmployeeFee: z.boolean().default(true),
  clientIds: z
    .array(idSchema)
    .min(1, { message: 'Selecione ao menos um cliente' })
    .max(MAX_FEE_ADJUSTMENT_CLIENTS, { message: `Selecione até ${MAX_FEE_ADJUSTMENT_CLIENTS} clientes por vez` }),
});
export type ApplyFeeAdjustmentInput = z.input<typeof applyFeeAdjustmentSchema>;

export const feeAdjustmentListQuerySchema = paginationQuerySchema.extend({
  /** Only the batches of this month. */
  month: monthKeySchema.optional(),
});
export type FeeAdjustmentListQuery = z.input<typeof feeAdjustmentListQuerySchema>;

/** Late-payment extra in cents (0 = none). */
const lateFeeAmountSchema = z.int({ message: 'Valor inválido' }).min(0, { message: 'Valor inválido' }).max(100_000_000_000);

/**
 * PATCH /transactions/reconcile: marks paid rows as checked against the bank statement ("conferido com o
 * extrato") or clears the mark. Rows that are not paid, card purchases and other workspaces' ids are
 * ignored (the response says how many changed).
 */
export const reconcileSchema = z.object({
  ids: z.array(idSchema).min(1).max(500),
  reconciled: z.boolean(),
});
export type ReconcileInput = z.infer<typeof reconcileSchema>;

/** Quick 👍/👎 toggle. */
export const setPaidSchema = z.object({
  paid: z.boolean(),
  paidAt: isoDateSchema.nullish(),
  /** Account used to pay/receive when the transaction had none. */
  accountId: idSchema.nullish(),
  /** How it was paid/received (Pix, boleto, TED…), confirmed with the settlement; omitted = unchanged. */
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  /**
   * Paid after the due date: interest (juros) and fine (multa) charged on top. Each becomes a paid
   * transaction linked to this one; sending them again replaces the previous ones.
   */
  interest: lateFeeAmountSchema.optional(),
  fine: lateFeeAmountSchema.optional(),
  /**
   * Paid after the due date with the supplier's own rates (owner, 19/12/2026): the amount paid above the
   * original, recorded as one "Juros e multa" row. Not with `interest`/`fine`.
   */
  lateFee: lateFeeAmountSchema.optional(),
  /**
   * Received by the due date: discount granted (desconto por pontualidade), at most the amount. It
   * becomes a paid expense linked to this one ("Descontos concedidos"); sending it again replaces it.
   */
  discount: lateFeeAmountSchema.optional(),
});
export type SetPaidInput = z.infer<typeof setPaidSchema>;

/** Columns the transaction lists sort by (API: `sort`; web: `?ordem=`). */
export const TRANSACTION_SORT_FIELDS = ['date', 'description', 'category', 'contact', 'account', 'amount'] as const;
export type TransactionSortField = (typeof TRANSACTION_SORT_FIELDS)[number];
export const TRANSACTION_SORTS = [
  'date_asc',
  'date_desc',
  'description_asc',
  'description_desc',
  'category_asc',
  'category_desc',
  'contact_asc',
  'contact_desc',
  'account_asc',
  'account_desc',
  'amount_asc',
  'amount_desc',
] as const satisfies readonly `${TransactionSortField}_${'asc' | 'desc'}`[];
export type TransactionSort = (typeof TRANSACTION_SORTS)[number];

export const transactionQuerySchema = paginationQuerySchema.extend({
  type: z.enum(['income', 'expense', 'transfer']).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  status: z.enum(TRANSACTION_STATUSES).default('all'),
  accountId: idSchema.optional(),
  creditCardId: idSchema.optional(),
  /** A category (or subcategory) id, or `none` for the entries without a category ("Classificar"). */
  categoryId: z.union([idSchema, z.literal('none')]).optional(),
  contactId: idSchema.optional(),
  recurrenceKind: z.enum(RECURRENCE_KINDS).optional(),
  /** `TRANSACTION_ORIGINS` (integrations.ts, which imports this module — kept in sync by a type check there). */
  origin: z.enum(['manual', 'file', 'open_finance']).optional(),
  search: z.string().trim().max(80).optional(),
  /**
   * `<column>_<asc|desc>` (Contas a pagar/receber, 14/12/2026; categoria, cliente/fornecedor e conta,
   * 19/12/2026). Texts compare without case or accents; rows without the field go last either way.
   */
  sort: z.enum(TRANSACTION_SORTS).default('date_asc'),
});
export type TransactionQuery = z.input<typeof transactionQuerySchema>;

// ---------------------------------------------------------------------------
// Transfers & investments
// ---------------------------------------------------------------------------

export const transferInputSchema = z
  .object({
    fromAccountId: idSchema,
    toAccountId: idSchema,
    amount: amountSchema,
    date: isoDateSchema,
    description: optionalText(120),
    notes: optionalText(1000),
    /** Scheduled (future) transfers can be created as pending. */
    paid: z.boolean().default(true),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    message: 'Escolha contas diferentes',
    path: ['toAccountId'],
  });
export type TransferInput = z.input<typeof transferInputSchema>;

export const transferQuerySchema = paginationQuerySchema.extend({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  accountId: idSchema.optional(),
  kind: z.enum(['transfer', 'investment', 'redemption', 'card_payment']).optional(),
});

// ---------------------------------------------------------------------------
// Statement (extrato)
// ---------------------------------------------------------------------------

export const statementQuerySchema = z
  .object({
    /** Omit for "todas as contas" (non-investment accounts included in total). */
    accountId: idSchema.optional(),
    from: isoDateSchema,
    to: isoDateSchema,
    includePending: z.stringbool().default(true),
  })
  .refine((v) => v.from <= v.to, { message: 'Data inicial maior que a final', path: ['to'] });
export type StatementQuery = z.input<typeof statementQuerySchema>;

// ---------------------------------------------------------------------------
// Dashboard & reports
// ---------------------------------------------------------------------------

export const dashboardQuerySchema = z.object({
  month: monthKeySchema,
});

const reportRange = {
  from: isoDateSchema,
  to: isoDateSchema,
};

export const categoryReportQuerySchema = z.object({
  ...reportRange,
  type: z.enum(CATEGORY_TYPES).default('expense'),
  granularity: z.enum(GRANULARITIES).default('month'),
  /** 'paid' = realizado; 'all' = realizado + previsto. */
  status: z.enum(['all', 'paid']).default('all'),
  /** Breaks a single category down into its subcategories. */
  categoryId: idSchema.optional(),
});
export type CategoryReportQuery = z.input<typeof categoryReportQuerySchema>;

/** GET /reports/client-totals (14/12/2026): what was billed to each client in the period, by due date. */
const clientTotalsQuery = {
  ...reportRange,
  /** Only what is due on this day (owner, 14/12/2026: "filtro por data de vencimento"); inside the period. */
  dueDate: isoDateSchema.optional(),
};
const dueDateInPeriod = (v: { from: string; to: string; dueDate?: string }) => !v.dueDate || (v.dueDate >= v.from && v.dueDate <= v.to);
export const clientTotalsQuerySchema = z
  .object(clientTotalsQuery)
  .refine(dueDateInPeriod, { message: 'Vencimento fora do período', path: ['dueDate'] });
export type ClientTotalsQuery = z.input<typeof clientTotalsQuerySchema>;

/**
 * GET /reports/client-totals/pdf (19/12/2026): the Conferência as on the screen — same query, plus the
 * "Todos / Em aberto / Recebidos" filter and the order of the list.
 */
export const clientTotalsPdfQuerySchema = z
  .object({
    ...clientTotalsQuery,
    filter: z.enum(CLIENT_TOTALS_FILTERS).default('all'),
    sort: z.enum(CLIENT_TOTALS_SORT_FIELDS).default('due'),
    dir: z.enum(SORT_DIRECTIONS).default('asc'),
  })
  .refine(dueDateInPeriod, { message: 'Vencimento fora do período', path: ['dueDate'] });
export type ClientTotalsPdfQuery = z.input<typeof clientTotalsPdfQuerySchema>;

export const contactReportQuerySchema = z.object({
  ...reportRange,
  granularity: z.enum(GRANULARITIES).default('month'),
  status: z.enum(['all', 'paid']).default('all'),
});
export type ContactReportQuery = z.input<typeof contactReportQuerySchema>;

/** Late payments of clients over the last `months` months (by due date, up to today). */
export const delinquencyReportQuerySchema = z.object({
  months: z.coerce.number().int().min(3).max(24).default(12),
});
export type DelinquencyReportQuery = z.input<typeof delinquencyReportQuerySchema>;

/** Month-by-month evolution of the client base: the last `months` months, the current one included. */
export const evolutionReportQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).default(12),
});
export type EvolutionReportQuery = z.input<typeof evolutionReportQuerySchema>;

export const comparisonReportQuerySchema = z.object({
  aFrom: isoDateSchema,
  aTo: isoDateSchema,
  bFrom: isoDateSchema,
  bTo: isoDateSchema,
  type: z.enum(CATEGORY_TYPES).default('expense'),
  status: z.enum(['all', 'paid']).default('all'),
});
export type ComparisonReportQuery = z.input<typeof comparisonReportQuerySchema>;

export const cashflowReportQuerySchema = z.object({
  ...reportRange,
  granularity: z.enum(GRANULARITIES).default('month'),
  accountId: idSchema.optional(),
});
export type CashflowReportQuery = z.input<typeof cashflowReportQuerySchema>;

export const overviewReportQuerySchema = z.object({
  ...reportRange,
});

/**
 * Money received in a range, by the day it came in (`paidAt`): totals per payment method, per account
 * and per day, to check against the bank statement. Optional filters by account and method
 * (`none` = method not informed).
 */
export const receiptsReportQuerySchema = z.object({
  ...reportRange,
  accountId: idSchema.optional(),
  method: z.enum([...PAYMENT_METHODS, 'none']).optional(),
  /** Checked against the statement or not. */
  status: z.enum(['reconciled', 'pending']).optional(),
});
export type ReceiptsReportQuery = z.input<typeof receiptsReportQuerySchema>;
export type OverviewReportQuery = z.input<typeof overviewReportQuerySchema>;

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(80),
});

// ---------------------------------------------------------------------------
// Tasks (módulo Tarefas). Every member writes tasks, subtasks, comments, audit cells, flows and notes;
// the registries (departments, categories, recurring tasks, regime groups, flow templates) and
// deletions are for administrators (owner/editor). See docs/api.md → "Tarefas".
// ---------------------------------------------------------------------------

const nullableId = () => idSchema.nullish().transform((v) => v ?? null);

/**
 * A required reference (responsible, department): absent, null or empty answers `message` (400 on the
 * field), anything else that is not a UUID answers "ID inválido".
 */
const requiredId = (message: string) =>
  z.uuid({ error: (issue) => (issue.input === undefined || issue.input === null || issue.input === '' ? message : 'ID inválido') });

/** Messages of the required responsible/department (the API answers the same ones when it derives them). */
export const TASK_ASSIGNEE_REQUIRED_MESSAGE = 'Escolha o responsável';
export const TASK_DEPARTMENT_REQUIRED_MESSAGE = 'Escolha o departamento';

const taskTitleSchema = z
  .string()
  .trim()
  .min(1, { message: 'Informe o nome da tarefa' })
  .max(200, { message: 'Máximo de 200 caracteres' });

export const taskTimeSchema = z.string().regex(TASK_TIME_RE, { message: 'Hora inválida (use HH:MM)' });

const optionalTime = () =>
  z
    .union([z.literal(''), taskTimeSchema])
    .nullish()
    .transform((v) => (v ? v : null));

interface TaskDatesShape {
  startDate?: string | null;
  dueDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  /** With a recurrence the due date comes from the rule. */
  recurrence?: unknown;
}

/** Start ≤ due; an appointment (time range) lives on the due date and ends after it starts. */
function refineTaskDates(v: TaskDatesShape, ctx: z.RefinementCtx) {
  if (v.startDate && v.dueDate && v.startDate > v.dueDate) {
    ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'O início não pode ser depois do vencimento' });
  }
  // `null` = no start time (a PATCH that omits it keeps the task's own, checked by the API).
  if (v.endTime && v.startTime === null) {
    ctx.addIssue({ code: 'custom', path: ['startTime'], message: 'Informe a hora de início' });
  }
  if (v.startTime && v.endTime && v.endTime <= v.startTime) {
    ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'A hora de término deve ser posterior à de início' });
  }
  if ((v.startTime || v.endTime) && v.dueDate === null && !v.recurrence) {
    ctx.addIssue({ code: 'custom', path: ['dueDate'], message: 'Informe o vencimento para definir o horário' });
  }
}

/** Daily and weekly recurrences: one occurrence per day/chosen weekday (identified by the date). */
const DAY_BASED_FREQUENCIES = new Set(['daily', 'weekly']);
/** "Every N": daily (days), weekly (weeks) and monthly (months) only. */
const INTERVAL_FREQUENCIES = new Set(['daily', 'weekly', 'monthly']);
/** Frequencies with an anchor month (`dueMonth`). */
const ANCHORED_FREQUENCIES = new Set(['bimonthly', 'quarterly', 'semiannual', 'annual']);

/**
 * Recurrence of a task (`recurrence` on POST /tasks and PATCH /tasks/:id; docs/api.md → "Recorrência
 * em qualquer tarefa"). The task becomes a recurring task of origin `task` (its client, or internal)
 * whose occurrences are generated like the registry's. Defaults filled by the server: `startDate` = the
 * task's due date (else today), `dueDay` = the day of `startDate`, `dueMonth` = its month. `interval`
 * counts from the start ("a cada 2 semanas"); `ends`: never, on `endDate` (inclusive) or after `count`
 * occurrences. Obligation-like rules as in the registry: internal target (`targetDaysBefore`),
 * non-business days (`skip` only daily/weekly, their default; otherwise `anticipate`) and reference month.
 */
export const taskRecurrenceInputSchema = z
  .object({
    frequency: z.enum(RECURRENCE_FREQUENCIES, { message: 'Escolha a periodicidade' }),
    interval: z
      .int({ message: 'Informe de quanto em quanto tempo' })
      .min(1, { message: `Use de 1 a ${MAX_RECURRENCE_INTERVAL}` })
      .max(MAX_RECURRENCE_INTERVAL, { message: `Use de 1 a ${MAX_RECURRENCE_INTERVAL}` })
      .default(1),
    /** Weekly: ISO weekdays (1 = Monday … 7 = Sunday), one occurrence each. */
    weekdays: z.array(z.int().min(1, { message: 'Dia da semana inválido' }).max(7, { message: 'Dia da semana inválido' })).max(7).default([]),
    /** Monthly and longer: day of the legal deadline (31 → last day of short months). */
    dueDay: dayOfMonth.nullish().transform((v) => v ?? null),
    /** Bimonthly…annual: anchor month. */
    dueMonth: z.int().min(1, { message: 'Mês inválido' }).max(12, { message: 'Mês inválido' }).nullish().transform((v) => v ?? null),
    startDate: optionalDate(),
    ends: z.enum(RECURRENCE_ENDS).default('never'),
    endDate: optionalDate(),
    count: z
      .int({ message: 'Informe quantas vezes' })
      .min(1, { message: `Use de 1 a ${MAX_RECURRENCE_COUNT} vezes` })
      .max(MAX_RECURRENCE_COUNT, { message: `Use de 1 a ${MAX_RECURRENCE_COUNT} vezes` })
      .nullish()
      .transform((v) => v ?? null),
    targetDaysBefore: z.int().min(0, { message: 'Use de 0 a 30 dias' }).max(30, { message: 'Use de 0 a 30 dias' }).default(0),
    nonBusinessDayRule: z.enum(RECURRENCE_NON_BUSINESS_DAY_RULES).nullish().transform((v) => v ?? null),
    referenceOffset: z
      .int()
      .min(0, { message: `Use de 0 a ${MAX_REFERENCE_OFFSET} meses` })
      .max(MAX_REFERENCE_OFFSET, { message: `Use de 0 a ${MAX_REFERENCE_OFFSET} meses` })
      .default(0),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    const dayBased = DAY_BASED_FREQUENCIES.has(v.frequency);
    if (v.frequency === 'weekly' && v.weekdays.length === 0) issue('weekdays', 'Escolha ao menos um dia da semana');
    if (v.interval > 1 && !INTERVAL_FREQUENCIES.has(v.frequency)) issue('interval', '"A cada N" vale só para a diária, a semanal e a mensal');
    if (v.nonBusinessDayRule === 'skip' && !dayBased) issue('nonBusinessDayRule', 'Pular o dia não útil vale só para a diária e a semanal');
    if (v.frequency === 'daily' && v.targetDaysBefore > 0) issue('targetDaysBefore', 'Na diária a meta é o próprio dia');
    if (v.frequency === 'weekly' && v.targetDaysBefore > 6) issue('targetDaysBefore', 'Use de 0 a 6 dias');
    if (dayBased && v.referenceOffset > 0) issue('referenceOffset', 'Na diária e na semanal a referência é o próprio período');
    if (v.ends === 'date' && !v.endDate) issue('endDate', 'Informe a data de término');
    if (v.ends === 'date' && v.endDate && v.startDate && v.endDate < v.startDate) issue('endDate', 'O término deve ser depois do início');
    if (v.ends === 'count' && v.count === null) issue('count', 'Informe quantas vezes');
  })
  .transform((v) => ({
    ...v,
    weekdays: v.frequency === 'weekly' ? [...new Set(v.weekdays)].sort((a, b) => a - b) : [],
    dueDay: DAY_BASED_FREQUENCIES.has(v.frequency) ? null : v.dueDay,
    dueMonth: ANCHORED_FREQUENCIES.has(v.frequency) ? v.dueMonth : null,
    nonBusinessDayRule: v.nonBusinessDayRule ?? (DAY_BASED_FREQUENCIES.has(v.frequency) ? ('skip' as const) : ('anticipate' as const)),
    endDate: v.ends === 'date' ? v.endDate : null,
    count: v.ends === 'count' ? v.count : null,
  }));
export type TaskRecurrenceInput = z.input<typeof taskRecurrenceInputSchema>;

/**
 * New task. Every task has a responsible and a department (migration 0024). `assigneeId` is required (a
 * current member). The department follows the responsible: when the responsible is in a department,
 * that one is used (a `departmentId` sent along is ignored); when they are not in any, `departmentId` is
 * required (400 `{ path: 'departmentId' }` otherwise). Creating it already `done` records who/when like
 * concluding.
 */
export const taskInputSchema = z
  .object({
    title: taskTitleSchema,
    description: optionalText(5000),
    /** null = "Interna" (no client). */
    clientId: nullableId(),
    categoryId: nullableId(),
    assigneeId: requiredId(TASK_ASSIGNEE_REQUIRED_MESSAGE),
    /** Required only when the responsible has no department (else the responsible's is used). */
    departmentId: nullableId(),
    priority: z.enum(TASK_PRIORITIES).default('medium'),
    status: z.enum(TASK_STATUSES).default('todo'),
    /** Channel the client asked through (null = internal / not informed). */
    requestChannel: z.enum(MEMBER_REQUEST_CHANNELS, { message: 'Canal inválido' }).nullish().transform((v) => v ?? null),
    startDate: optionalDate(),
    dueDate: optionalDate(),
    /** Appointment ("compromisso") on the due date: wall-clock "HH:MM", no time zone. */
    startTime: optionalTime(),
    endTime: optionalTime(),
    /**
     * Repeats the task (null = a single due date, as always). The task becomes the first occurrence of
     * the series; its due date comes from the rule (and seeds `startDate`).
     */
    recurrence: taskRecurrenceInputSchema.nullish().transform((v) => v ?? null),
  })
  .superRefine(refineTaskDates);
export type TaskInput = z.input<typeof taskInputSchema>;

/**
 * Field-by-field autosave (PATCH): only the fields sent change (no defaults here — an omitted field
 * keeps its value). The status changes through `PATCH /tasks/:id/status`. Cross-field rules (dates,
 * time range) are checked again by the API on the merged task. The responsible and the department can
 * be changed, never removed (`null` → 400). A new responsible brings their department; `departmentId`
 * only changes the department of a task whose responsible has none.
 */
export const taskUpdateSchema = z
  .object({
    title: taskTitleSchema,
    description: optionalText(5000),
    clientId: idSchema.nullable(),
    categoryId: idSchema.nullable(),
    assigneeId: requiredId(TASK_ASSIGNEE_REQUIRED_MESSAGE),
    departmentId: requiredId(TASK_DEPARTMENT_REQUIRED_MESSAGE),
    priority: z.enum(TASK_PRIORITIES),
    requestChannel: z.enum(MEMBER_REQUEST_CHANNELS, { message: 'Canal inválido' }).nullable(),
    startDate: isoDateSchema.nullable(),
    dueDate: isoDateSchema.nullable(),
    startTime: taskTimeSchema.nullable(),
    endTime: taskTimeSchema.nullable(),
    /**
     * A task without recurrence: starts one (the task becomes its first occurrence). An occurrence of a
     * task's recurrence: replaces the rule (implies `applyTo: 'series'`); `null` ends the series at this
     * occurrence. Occurrences of the registry ("Recorrentes") refuse it (422).
     */
    recurrence: taskRecurrenceInputSchema.nullable(),
    /**
     * Occurrence of a task's recurrence: `occurrence` (default) changes only this one (description,
     * priority, responsible); `series` changes the series too — this occurrence and the not-started ones
     * from the current competence on follow (title, client, category, responsible, priority, description,
     * time). Ignored by other tasks.
     */
    applyTo: z.enum(TASK_RECURRENCE_APPLY_TO),
  })
  .partial()
  .superRefine(refineTaskDates);
export type TaskUpdateInput = z.input<typeof taskUpdateSchema>;

/**
 * Conclude, reopen, move on the board or undo: any status, any direction. `reason` goes to the task's
 * history; reopening a concluded recurring occurrence requires it (only who concluded it or an
 * administrator may), except when its author undoes the conclusion within a few minutes.
 */
export const taskStatusInputSchema = z.object({
  status: z.enum(TASK_STATUSES),
  reason: optionalText(500),
});
export type TaskStatusInput = z.input<typeof taskStatusInputSchema>;

export const taskQuerySchema = paginationQuerySchema.extend({
  scope: z.enum(TASK_SCOPES).default('all'),
  situation: z.enum(TASK_SITUATIONS).default('all'),
  /** Exact status (on top of `situation`). */
  status: z.enum(TASK_STATUSES).optional(),
  /** A client id, or `internal` for tasks without client. */
  clientId: z.union([idSchema, z.literal('internal')]).optional(),
  /** A member id (`none` was removed with migration 0024: open tasks always have a responsible). */
  assigneeId: idSchema.optional(),
  departmentId: idSchema.optional(),
  categoryId: idSchema.optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  /** Requests of clients: a channel, or `any` for every task with a channel ("Pedidos dos clientes"). */
  requestChannel: z.union([z.enum(TASK_REQUEST_CHANNELS), z.literal('any')]).optional(),
  /** standalone / flow (process steps) / recurring (occurrences: only in `occurrences`, never in `items`). */
  kind: z.enum(TASK_KINDS).optional(),
  /** Due month (legal deadline of occurrences). */
  month: monthKeySchema.optional(),
  /** Exact due date (the "tasks per day" widget). */
  dueDate: isoDateSchema.optional(),
  dueFrom: isoDateSchema.optional(),
  dueTo: isoDateSchema.optional(),
  /** One due-date group of open items (the list's "Mostrar mais"; by the work date: target of occurrences). */
  dueBucket: z.enum(TASK_DUE_BUCKETS).optional(),
  /** Concluded/canceled items only from this date on (the board shows the last 14 days); open ones are unaffected. */
  closedFrom: isoDateSchema.optional(),
  /** Task title / recurring task name (partial). */
  search: z.string().trim().max(200).optional(),
  /**
   * Recurring occurrences (default true): aggregated per recurring task and period in `occurrences`
   * and counted (one per client) in the summary, groups and board counts. `false`: only standalone
   * tasks and process steps everywhere.
   */
  occurrences: z.stringbool().default(true),
});
export type TaskQuery = z.input<typeof taskQuerySchema>;

export const subtaskInputSchema = z.object({
  title: z.string().trim().min(1, { message: 'Informe a subtarefa' }).max(200, { message: 'Máximo de 200 caracteres' }),
});
export type SubtaskInput = z.infer<typeof subtaskInputSchema>;

export const subtaskUpdateSchema = z
  .object({
    title: subtaskInputSchema.shape.title,
    done: z.boolean(),
  })
  .partial()
  .refine((v) => v.title !== undefined || v.done !== undefined, { message: 'Nada para alterar' });
export type SubtaskUpdateInput = z.infer<typeof subtaskUpdateSchema>;

export const taskCommentInputSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, { message: 'Escreva um comentário antes de enviar' })
    .max(5000, { message: 'Máximo de 5000 caracteres' }),
});
export type TaskCommentInput = z.infer<typeof taskCommentInputSchema>;

// --- registries (administrators) -----------------------------------------------------------------

/** `memberIds`, when sent, is the full member list: marking a member moves them from their current department. */
export const taskDepartmentInputSchema = z.object({
  name: requiredName(80),
  memberIds: z.array(idSchema).max(500).optional(),
});
export type TaskDepartmentInput = z.input<typeof taskDepartmentInputSchema>;

/** Department of a member (each member is in at most one department). */
export const memberDepartmentSchema = z.object({ departmentId: idSchema.nullable() });
export type MemberDepartmentInput = z.infer<typeof memberDepartmentSchema>;

export const taskCategoryInputSchema = z.object({
  name: requiredName(60),
  icon: iconSchema.default('tag'),
  color: colorSchema.default(DEFAULT_COLOR),
  /**
   * Tasks of the category are rework (retrabalho): they count against the client's score. Optional:
   * absent on creation = false; absent on an edit keeps the stored value (forms of earlier versions).
   */
  isRework: z.boolean().optional(),
});
export type TaskCategoryInput = z.input<typeof taskCategoryInputSchema>;

const recurringNameSchema = z
  .string()
  .trim()
  .min(1, { message: 'Informe o nome da tarefa' })
  .max(200, { message: 'Máximo de 200 caracteres' });

/**
 * Recurring task ("tarefa recorrente", Effy's obligation). PUT replaces every field (send them all).
 * Applies to the active clients of the chosen regimes and/or the chosen clients (union), minus the
 * exceptions, from `startCompetence` (default: the current one) until `endCompetence` (inclusive).
 * The legal deadline is required (without it nothing is generated): `dueDay` (weekly: the weekday) and,
 * for bimonthly…annual, the anchor month `dueMonth`; the internal target is `targetDaysBefore` days
 * before it. The reference month is the competence minus `referenceOffset` months.
 */
export const recurringTaskInputSchema = z
  .object({
    name: recurringNameSchema,
    description: optionalText(5000),
    period: z.enum(RECURRENCE_PERIODS).default('monthly'),
    /** Chosen in the registry (not derived, required): the occurrences belong to this department. */
    departmentId: requiredId(TASK_DEPARTMENT_REQUIRED_MESSAGE),
    categoryId: nullableId(),
    /** Default responsible of every occurrence (required: no occurrence is born without one). */
    assigneeId: requiredId('Escolha o responsável padrão'),
    dueDay: z
      .int({ message: 'Informe o prazo legal' })
      .min(1, { message: 'Dia inválido' })
      .max(31, { message: 'Dia inválido' })
      .nullish()
      .refine((v) => v !== null && v !== undefined, { message: 'Informe o prazo legal' })
      .transform((v) => v!),
    dueMonth: z.int().min(1, { message: 'Mês inválido' }).max(12, { message: 'Mês inválido' }).nullish().transform((v) => v ?? null),
    targetDaysBefore: z.int().min(0, { message: 'Use de 0 a 30 dias' }).max(30, { message: 'Use de 0 a 30 dias' }).default(0),
    nonBusinessDayRule: z.enum(NON_BUSINESS_DAY_RULES).default('anticipate'),
    referenceOffset: z
      .int()
      .min(0, { message: `Use de 0 a ${MAX_REFERENCE_OFFSET} meses` })
      .max(MAX_REFERENCE_OFFSET, { message: `Use de 0 a ${MAX_REFERENCE_OFFSET} meses` })
      .default(1),
    regimes: z.array(z.enum(TAX_REGIMES)).max(TAX_REGIMES.length).default([]),
    /** Groups of companies (Cadastros › Grupos de empresas): their members, resolved at generation. */
    groupIds: z.array(idSchema).max(200).default([]),
    clientIds: z.array(idSchema).max(5000).default([]),
    /** Clients of the chosen regimes and groups that do not have this obligation. */
    excludedClientIds: z.array(idSchema).max(5000).default([]),
    startCompetence: monthKeySchema.nullish().transform((v) => v ?? null),
    endCompetence: monthKeySchema.nullish().transform((v) => v ?? null),
    /**
     * "Anexo obrigatório para concluir": an occurrence concludes only with at least one attachment. Only
     * the owner changes it (403 otherwise). Optional: absent on creation = false; absent on an edit keeps
     * the stored value (forms of earlier versions).
     */
    requireAttachment: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.regimes.length === 0 && v.groupIds.length === 0 && v.clientIds.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['regimes'], message: 'Escolha ao menos um regime, grupo ou cliente' });
    }
    if (v.period === 'weekly') {
      if (v.dueDay > 7) ctx.addIssue({ code: 'custom', path: ['dueDay'], message: 'Escolha o dia da semana' });
      if (v.targetDaysBefore > 6) ctx.addIssue({ code: 'custom', path: ['targetDaysBefore'], message: 'Use de 0 a 6 dias' });
    } else if (v.period !== 'monthly' && v.dueMonth === null) {
      ctx.addIssue({ code: 'custom', path: ['dueMonth'], message: 'Informe o mês do prazo legal' });
    }
    if (v.startCompetence && v.endCompetence && v.endCompetence < v.startCompetence) {
      ctx.addIssue({ code: 'custom', path: ['endCompetence'], message: 'O encerramento deve ser depois do início' });
    }
    const included = new Set(v.clientIds);
    if (v.excludedClientIds.some((id) => included.has(id))) {
      ctx.addIssue({ code: 'custom', path: ['excludedClientIds'], message: 'Um cliente não pode estar nos específicos e nas exceções' });
    }
  })
  .transform((v) => ({
    ...v,
    dueMonth: v.period === 'monthly' || v.period === 'weekly' ? null : v.dueMonth,
    referenceOffset: v.period === 'weekly' ? 0 : v.referenceOffset,
    regimes: [...new Set(v.regimes)],
    groupIds: [...new Set(v.groupIds)],
    clientIds: [...new Set(v.clientIds)],
    excludedClientIds: [...new Set(v.excludedClientIds)],
  }));
export type RecurringTaskInput = z.input<typeof recurringTaskInputSchema>;

export const recurringTaskQuerySchema = z.object({
  /** Month of the progress column (default: current). */
  month: monthKeySchema.optional(),
  search: z.string().trim().max(200).optional(),
  /** `daily` only matches tasks' recurrences. */
  period: z.enum(RECURRENCE_FREQUENCIES).optional(),
  /**
   * `registry` (default: the "Recorrentes" registry, as always), `task` (tasks' recurrences, managed from
   * their task) or `all`.
   */
  origin: z.enum([...RECURRENCE_ORIGINS, 'all']).default('registry'),
  departmentId: idSchema.optional(),
  /** Default responsible, or the responsible of any client in the month. */
  assigneeId: idSchema.optional(),
  regime: z.enum(TAX_REGIMES).optional(),
  /** Only the recurring tasks of this group of companies. */
  groupId: idSchema.optional(),
  /** active = no end or ending in the current competence or later; ended = ended before it. */
  status: z.enum(['active', 'ended', 'all']).default('active'),
});
export type RecurringTaskQuery = z.input<typeof recurringTaskQuerySchema>;

/** Period of an occurrence in the URL: the competence, or the Monday of a weekly occurrence. */
export const occurrencePeriodSchema = z.string().regex(OCCURRENCE_PERIOD_RE, { message: 'Período inválido' });

/** Generates the occurrences of a competence now (they are also generated when a competence is read). */
export const recurringGenerateSchema = z.object({ competence: monthKeySchema });
export type RecurringGenerateInput = z.infer<typeof recurringGenerateSchema>;

// --- regime groups (default recurring tasks per tax regime) ---------------------------------------

const REGIME_GROUP_KEYS = REGIME_GROUP_ITEMS.map((i) => i.key) as [string, ...string[]];

export const regimeGroupParamsSchema = z.object({ regime: z.enum(REGIME_GROUP_REGIMES) });

/**
 * POST /tasks/regime-groups/:regime/apply. `keys`: only these items of the group (default: all of it).
 * `departments`: the department of each suggested one; without it, an existing department whose name
 * matches (`matchSuggestedDepartment`), else one is created with the suggested name (only in offices
 * that use departments). An item whose name (`normalizeRecurringName`) matches an active recurring task
 * made by hand for the regime is skipped (`skipped`) unless its key is in `force`.
 */
export const regimeGroupApplySchema = z.object({
  keys: z.array(z.enum(REGIME_GROUP_KEYS)).min(1, { message: 'Escolha ao menos uma tarefa do grupo' }).max(REGIME_GROUP_KEYS.length).optional(),
  departments: z
    .object({ fiscal: idSchema.optional(), personnel: idSchema.optional(), accounting: idSchema.optional() })
    .default({}),
  /** Items to create even when a recurring task made by hand with the same name covers them. */
  force: z.array(z.enum(REGIME_GROUP_KEYS)).max(REGIME_GROUP_KEYS.length).default([]),
  /** Default responsible of the recurring tasks created (a current member; default: who applies). */
  assigneeId: idSchema.optional(),
  /**
   * First competence of the recurring tasks created: `current` (default; occurrences whose deadline
   * already passed are born overdue, see `currentOverdue`) or `next` (nothing in the current month).
   */
  fromMonth: z.enum(REGIME_GROUP_FROM_MONTHS).default('current'),
});
export type RegimeGroupApplyInput = z.input<typeof regimeGroupApplySchema>;

/**
 * POST /tasks/regime-groups/:regime/include: puts an existing recurring task of the registry (active) in
 * the regime — the regime is added to its `regimes` (a catalog item removed from this group comes back).
 * A new task of the regime is created with POST /tasks/recurring (`regimes: [regime]`).
 */
export const regimeGroupIncludeSchema = z.object({ recurringTaskId: idSchema });
export type RegimeGroupIncludeInput = z.input<typeof regimeGroupIncludeSchema>;

/**
 * POST /tasks/regime-groups/:regime/exclude: `key` (a catalog item of the group: removed from the
 * office's group, and the regime leaves its recurring task if applied) or `recurringTaskId` (a
 * recurring task of the registry: the regime leaves its `regimes`; one created from an item of this
 * group also removes the item). Exactly one of them.
 */
export const regimeGroupExcludeSchema = z
  .object({ key: z.enum(REGIME_GROUP_KEYS).optional(), recurringTaskId: idSchema.optional() })
  .refine((v) => (v.key === undefined) !== (v.recurringTaskId === undefined), {
    message: 'Informe a tarefa do catálogo ou a tarefa recorrente',
    path: ['key'],
  });
export type RegimeGroupExcludeInput = z.input<typeof regimeGroupExcludeSchema>;

/** POST /tasks/regime-groups/:regime/restore: a removed catalog item goes back to the group (as "Falta aplicar"). */
export const regimeGroupRestoreSchema = z.object({ key: z.enum(REGIME_GROUP_KEYS) });
export type RegimeGroupRestoreInput = z.input<typeof regimeGroupRestoreSchema>;

// --- monthly audit ---------------------------------------------------------------------------------

/**
 * The client × recurring task matrix of a competence. `assigneeId` keeps the clients where that member
 * answers for at least one cell (all their cells come, the screen dims the others).
 */
export const taskAuditQuerySchema = z.object({
  competence: monthKeySchema,
  taxRegime: z.enum(TAX_REGIMES).optional(),
  departmentId: idSchema.optional(),
  assigneeId: idSchema.optional(),
  recurringTaskId: idSchema.optional(),
});
export type TaskAuditQuery = z.input<typeof taskAuditQuerySchema>;

// --- processes (flows) and templates --------------------------------------------------------------

const relativeDaysSchema = z
  .int({ message: 'O prazo deve ser um número inteiro de dias' })
  .min(0, { message: 'O prazo deve ficar entre 0 e 365 dias' })
  .max(365, { message: 'O prazo deve ficar entre 0 e 365 dias' });

const stepTitleSchema = z
  .string()
  .trim()
  .min(1, { message: 'Informe o nome da tarefa desta etapa' })
  .max(200, { message: 'Máximo de 200 caracteres' });

/**
 * Step of a process built by hand. Deadline: absolute `dueDate` or `relativeDays` after the previous
 * step is concluded (step 1: after the process is created), computed when the step is activated.
 * Every step ends with a responsible and a department (resolved when the process is created): the
 * responsible is `assigneeId`, else who creates the process; the department is the responsible's when
 * `assigneeId` is set (else `departmentId`), and `departmentId` (else the creator's) when it is not.
 * A step left without department → 400 `{ path: 'steps.N.departmentId' }`.
 */
export const flowStepInputSchema = z
  .object({
    title: stepTitleSchema,
    description: optionalText(5000),
    /** Another client for this step only (default: the process's). */
    clientId: nullableId(),
    departmentId: nullableId(),
    categoryId: nullableId(),
    assigneeId: nullableId(),
    priority: z.enum(TASK_PRIORITIES).default('medium'),
    dueDate: optionalDate(),
    relativeDays: relativeDaysSchema.nullish().transform((v) => v ?? null),
  })
  .refine((v) => !(v.dueDate && v.relativeDays !== null), {
    path: ['relativeDays'],
    message: 'Use uma data ou um prazo em dias, não os dois',
  });
export type FlowStepInput = z.input<typeof flowStepInputSchema>;

export const taskFlowInputSchema = z
  .object({
    title: z.string().trim().min(1, { message: 'Informe o nome do processo' }).max(200, { message: 'Máximo de 200 caracteres' }),
    /** Client of every step (null = internal), unless a step sets its own. */
    clientId: nullableId(),
    steps: z.array(flowStepInputSchema).min(1, { message: 'Adicione pelo menos uma etapa' }).max(30, { message: 'Máximo de 30 etapas' }),
    /** Also saves the steps as a template (administrators only; deadlines must be in days). */
    saveAsTemplate: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.saveAsTemplate && v.steps.some((s) => s.dueDate)) {
      ctx.addIssue({ code: 'custom', path: ['saveAsTemplate'], message: 'Para salvar como modelo, use prazos em dias' });
    }
  });
export type TaskFlowInput = z.input<typeof taskFlowInputSchema>;

export const taskFlowQuerySchema = z.object({
  status: z.enum(['active', 'done', 'all']).default('active'),
  clientId: idSchema.optional(),
});
export type TaskFlowQuery = z.input<typeof taskFlowQuerySchema>;

/**
 * Step of a template: relative deadline only (a template never ages), no client (chosen when applying).
 * Responsible and department stay optional here: applying resolves them like a step built by hand (no
 * responsible → who applies; no department → the responsible's), and refuses (422) a step that would
 * end without department.
 */
export const flowTemplateStepInputSchema = z.object({
  title: stepTitleSchema,
  description: optionalText(5000),
  departmentId: nullableId(),
  categoryId: nullableId(),
  assigneeId: nullableId(),
  priority: z.enum(TASK_PRIORITIES).default('medium'),
  relativeDays: relativeDaysSchema.default(0),
});
export type FlowTemplateStepInput = z.input<typeof flowTemplateStepInputSchema>;

/** PUT replaces the steps; processes already applied keep theirs. */
export const flowTemplateInputSchema = z.object({
  title: z.string().trim().min(1, { message: 'Informe o nome do modelo' }).max(200, { message: 'Máximo de 200 caracteres' }),
  description: optionalText(5000),
  steps: z.array(flowTemplateStepInputSchema).min(1, { message: 'Adicione pelo menos uma etapa' }).max(30, { message: 'Máximo de 30 etapas' }),
});
export type FlowTemplateInput = z.input<typeof flowTemplateInputSchema>;

/** Applying a template: only the client is chosen; the start date is today (set by the server). */
export const applyFlowTemplateSchema = z.object({
  clientId: idSchema.nullish().refine((v) => Boolean(v), { message: 'Selecione o cliente para aplicar o modelo' }).transform((v) => v!),
  /** Name of the process (default: "<template> · <client>"). */
  title: z.string().trim().min(1).max(200).nullish().transform((v) => v ?? null),
});
export type ApplyFlowTemplateInput = z.input<typeof applyFlowTemplateSchema>;

// --- home, calendar, reports ----------------------------------------------------------------------

/**
 * Home summary of a department. Members see their own department; administrators any department or
 * `all`. Default: the member's department (or only their own items when they have none).
 */
export const taskHomeQuerySchema = z.object({
  departmentId: z.union([idSchema, z.literal('all')]).optional(),
  /** Competence of the obligations block and month of the totals (default: current). */
  month: monthKeySchema.optional(),
});
export type TaskHomeQuery = z.input<typeof taskHomeQuerySchema>;

/**
 * GET /tasks/me/overview (the personal area): `month` of the productivity block (default: current);
 * everything else is about now.
 */
export const taskMyOverviewQuerySchema = z.object({ month: monthKeySchema.optional() });
export type TaskMyOverviewQuery = z.input<typeof taskMyOverviewQuerySchema>;

/** GET /tasks/dashboard: the same department rule as the start page (another one or `all`: `registry`). */
export const taskDashboardQuerySchema = taskHomeQuerySchema;
export type TaskDashboardQuery = TaskHomeQuery;

/** Up to 62 days (a month grid of 6 weeks fits). */
export const MAX_CALENDAR_DAYS = 62;

export const taskCalendarQuerySchema = z
  .object({
    from: isoDateSchema,
    to: isoDateSchema,
    scope: z.enum(TASK_SCOPES).default('all'),
    assigneeId: idSchema.optional(),
    departmentId: idSchema.optional(),
    clientId: z.union([idSchema, z.literal('internal')]).optional(),
    categoryId: idSchema.optional(),
    kind: z.enum(TASK_KINDS).optional(),
  })
  .refine((v) => v.from <= v.to, { message: 'Data inicial maior que a final', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 < MAX_CALENDAR_DAYS, {
    message: `Escolha um intervalo de até ${MAX_CALENDAR_DAYS} dias`,
    path: ['to'],
  });
export type TaskCalendarQuery = z.input<typeof taskCalendarQuerySchema>;

const reportFilters = {
  from: isoDateSchema,
  to: isoDateSchema,
  departmentId: idSchema.optional(),
  /**
   * A member id, or `none`: only history — concluded/canceled tasks whose responsible left the office
   * (the foreign key clears it; open tasks always have one since migration 0024).
   */
  assigneeId: z.union([idSchema, z.literal('none')]).optional(),
  categoryId: idSchema.optional(),
  clientId: z.union([idSchema, z.literal('internal')]).optional(),
  /**
   * Grouped situation: open (overdue included), done (concluded only; canceled have their status),
   * overdue, doneOnTime / doneLate (concluded on or before / after the due date — the legal deadline of
   * an occurrence — by the day of the conclusion in the office time zone).
   */
  situation: z.enum(['open', 'done', 'overdue', 'doneOnTime', 'doneLate']).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  kind: z.enum(TASK_KINDS).optional(),
};
const reportPeriod = (v: { from: string; to: string }) => v.from <= v.to;

/**
 * Tasks with due date (legal deadline, for occurrences) in the period; without due date, created in
 * it. Up to a year.
 */
export const taskReportQuerySchema = z
  .object({
    ...reportFilters,
    page: z.coerce.number().int().min(1).default(1),
    /** Up to 1000 rows per page. */
    pageSize: z.coerce.number().int().min(1).max(1000).default(50),
  })
  .refine(reportPeriod, { message: 'Data inicial maior que a final', path: ['to'] });
export type TaskReportQuery = z.input<typeof taskReportQuerySchema>;

/** CSV export: the same filters, every row (up to the API's ceiling). */
export const taskReportExportQuerySchema = z
  .object(reportFilters)
  .refine(reportPeriod, { message: 'Data inicial maior que a final', path: ['to'] });
export type TaskReportExportQuery = z.input<typeof taskReportExportQuerySchema>;

// --- notes and attachments ------------------------------------------------------------------------

/** Personal note ("Minhas anotações"): visible only to its author; stored encrypted. */
export const taskNoteInputSchema = z.object({
  title: z.string().trim().min(1, { message: 'Informe o título da anotação' }).max(200, { message: 'Máximo de 200 caracteres' }),
  content: optionalText(20000),
});
export type TaskNoteInput = z.input<typeof taskNoteInputSchema>;

/** Base64 of up to MAX_ATTACHMENT_BYTES bytes. */
const MAX_ATTACHMENT_BASE64 = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4;

/**
 * Task attachment, sent as JSON with the file in base64 (the API checks the size, the type against the
 * file's signature and the extension; the name is sanitized).
 */
export const taskAttachmentInputSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1, { message: 'Informe o nome do arquivo' })
    .max(1000, { message: 'Nome de arquivo muito longo' })
    .transform(sanitizeFileName),
  contentType: z.enum(TASK_ATTACHMENT_CONTENT_TYPES, { message: 'Tipo de arquivo não permitido' }),
  content: z
    .string()
    .min(4, { message: 'O arquivo está vazio' })
    .max(MAX_ATTACHMENT_BASE64, { message: 'O arquivo passa de 10 MB' })
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, { message: 'Conteúdo do arquivo inválido' }),
});
export type TaskAttachmentInput = z.input<typeof taskAttachmentInputSchema>;

// ---------------------------------------------------------------------------
// Phase 3: unions (sindicatos) and collective agreements, deadlines, office and contract template
// ---------------------------------------------------------------------------

const unionDocumentSchema = z
  .string({ message: 'Informe o CNPJ do sindicato.' })
  .transform((v) => onlyDigits(v))
  .superRefine((v, ctx) => {
    if (!v) ctx.addIssue({ code: 'custom', message: 'Informe o CNPJ do sindicato.' });
    else if (!isValidCNPJ(v)) ctx.addIssue({ code: 'custom', message: 'CNPJ inválido.' });
  });

const { notes: _addressNotes, ...addressOnly } = addressFields;

/**
 * Registry of a union (spec §13.7). PUT replaces the registry fields; `active` and `clientIds`, when
 * absent, keep what is stored. The collective agreement cycles are NOT here: they have their own
 * request (`PUT /unions/:id/conventions`), so saving the registry can never erase them.
 */
/**
 * Group of companies (owner, 14/12/2026): a name and the clients in it. Recurring tasks target groups
 * like tax regimes (`recurringTaskInputSchema.groupIds`); PUT replaces the name and the members.
 */
export const clientGroupInputSchema = z
  .object({
    name: z.string().trim().min(1, { message: 'Informe o nome do grupo' }).max(100, { message: 'Máximo de 100 caracteres' }),
    clientIds: z.array(idSchema).max(5000).default([]),
  })
  .transform((v) => ({ ...v, clientIds: [...new Set(v.clientIds)] }));
export type ClientGroupInput = z.input<typeof clientGroupInputSchema>;

export const unionInputSchema = z.object({
  /** Razão social. */
  name: z.string().trim().min(1, { message: 'Informe o nome do sindicato.' }).max(200, { message: 'Máximo de 200 caracteres' }),
  document: unionDocumentSchema,
  /** Sigla ("SINDCOM"). */
  acronym: optionalText(30),
  /** Categoria representada ("Comerciários"). */
  category: optionalText(120),
  /** Base territorial ("Mogi Guaçu e região"). */
  territory: optionalText(300),
  ...addressOnly,
  phone: optionalPhone(),
  email: optionalEmail(),
  website: optionalText(300),
  responsibleName: optionalText(200),
  /** Cargo ("Presidente"). */
  responsibleRole: optionalText(120),
  responsibleEmail: optionalEmail(),
  responsiblePhone: optionalPhone(),
  /** Month (1–12) the agreement renews every year; the due date is day 1 of it. null = not set. */
  baseMonth: z
    .int({ message: 'Mês inválido' })
    .min(1, { message: 'Mês inválido (1 a 12)' })
    .max(12, { message: 'Mês inválido (1 a 12)' })
    .nullish()
    .transform((v) => v ?? null),
  notes: optionalText(5000),
  /** Absent: true on create, unchanged on update. */
  active: z.boolean().optional(),
  /** Clients whose employees follow this agreement (the full list); absent = keep. */
  clientIds: z
    .array(idSchema)
    .max(5000, { message: 'Máximo de 5000 clientes' })
    .optional()
    .transform((v) => (v ? [...new Set(v)] : v)),
});
export type UnionInput = z.input<typeof unionInputSchema>;

export const unionQuerySchema = paginationQuerySchema.extend({
  /** Name, acronym, category or CNPJ (partial). */
  search: z.string().trim().max(80).optional(),
  status: z.enum(['active', 'inactive', 'all']).default('active'),
  situation: z.enum(UNION_SITUATIONS).optional(),
});
export type UnionQuery = z.input<typeof unionQuerySchema>;

const cycleYearSchema = z
  .int({ message: 'Ano inválido' })
  .min(UNION_CYCLE_MIN_YEAR, { message: 'Ano inválido' })
  .max(UNION_CYCLE_MAX_YEAR, { message: 'Ano inválido' });

/**
 * The agreement cycles of a union (substitutive: cycles not sent are removed). `year` 2026 =
 * "Convenção Coletiva 2026/2027". Who marked it published and when are recorded by the server.
 */
export const unionConventionsInputSchema = z.object({
  cycles: z
    .array(z.object({ year: cycleYearSchema, published: z.boolean(), note: optionalText(500) }))
    .max(MAX_UNION_CYCLES, { message: `Máximo de ${MAX_UNION_CYCLES} convenções` })
    .refine((list) => new Set(list.map((c) => c.year)).size === list.length, { message: 'Ano repetido na lista' }),
});
export type UnionConventionsInput = z.input<typeof unionConventionsInputSchema>;

/** Marks (or unmarks) one cycle as published: the optimistic toggle with "Desfazer". */
export const unionConventionPublishSchema = z.object({ published: z.boolean() });
export const unionConventionParamsSchema = z.object({ id: idSchema, year: z.coerce.number().pipe(cycleYearSchema) });

/** Documents and/or collective agreements. */
export const deadlinesQuerySchema = z.object({
  kind: z.enum(['documents', 'conventions']).optional(),
});
export type DeadlinesQuery = z.input<typeof deadlinesQuerySchema>;

// --- office -----------------------------------------------------------------------------------------

const MAX_OFFICE_IMAGE_DATA_URI = Math.ceil(MAX_OFFICE_IMAGE_BYTES / 3) * 4 + 64;

/**
 * `data:image/(png|jpeg|webp);base64,…` up to 500 KB (never SVG). The API also checks that the bytes
 * carry the signature of the declared type.
 */
export const officeImageSchema = z
  .string()
  .max(MAX_OFFICE_IMAGE_DATA_URI, { message: 'A imagem passa de 500 KB.' })
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, { message: 'Use PNG, JPG ou WebP.' });

export const officeLogoInputSchema = z.object({ logo: officeImageSchema });
export type OfficeLogoInput = z.infer<typeof officeLogoInputSchema>;

const PIX_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIX_RANDOM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Pix key normalized for its type, or null when it is not valid for it. */
export function normalizePixKey(type: (typeof PIX_KEY_TYPES)[number], key: string): string | null {
  const value = key.trim();
  switch (type) {
    case 'cnpj':
      return isValidCNPJ(onlyDigits(value)) ? onlyDigits(value) : null;
    case 'cpf':
      return isValidCPF(onlyDigits(value)) ? onlyDigits(value) : null;
    case 'email':
      return value.length <= 77 && PIX_EMAIL.test(value) ? value.toLowerCase() : null;
    case 'phone': {
      // +55 DD 9XXXX-XXXX (the key format of the Pix directory).
      const digits = onlyDigits(value).replace(/^55(?=\d{10,11}$)/, '');
      return /^\d{10,11}$/.test(digits) ? `+55${digits}` : null;
    }
    case 'random':
      return PIX_RANDOM.test(value) ? value.toLowerCase() : null;
  }
}

/** Office registry (spec §13.9): one per workspace. Logo and contract template have their own requests. */
export const officeInputSchema = z
  .object({
    document: z
      .string({ message: 'Informe o CNPJ do escritório.' })
      .transform((v) => onlyDigits(v))
      .superRefine((v, ctx) => {
        if (!v) ctx.addIssue({ code: 'custom', message: 'Informe o CNPJ do escritório.' });
        else if (!isValidCNPJ(v)) ctx.addIssue({ code: 'custom', message: 'CNPJ inválido.' });
      }),
    legalName: z.string().trim().min(1, { message: 'Informe a razão social.' }).max(200, { message: 'Máximo de 200 caracteres' }),
    tradeName: optionalText(200),
    stateRegistration: optionalText(40),
    municipalRegistration: optionalText(40),
    ...addressOnly,
    phone: optionalPhone(),
    email: optionalEmail(),
    website: optionalText(300),
    /** Instagram handle, kept without "@" (a profile URL is accepted). Printed on the boleto. */
    instagram: z
      .string()
      .trim()
      .max(120)
      .nullish()
      .transform((v) => (v ? v.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '') : null))
      .refine((v) => v === null || /^[A-Za-z0-9._]{1,30}$/.test(v), { message: 'Instagram inválido.' })
      .transform((v) => v || null),
    responsibleName: optionalText(200),
    /** Signs the contract for the office: personal data, stored encrypted. */
    responsibleDocument: z
      .string()
      .nullish()
      .transform((v) => (v ? onlyDigits(v) : null))
      .refine((v) => v === null || isValidCPF(v), { message: 'CPF inválido.' }),
    responsibleEmail: optionalEmail(),
    responsiblePhone: optionalPhone(),
    pixKeyType: z.enum(PIX_KEY_TYPES).nullish().transform((v) => v ?? null),
    pixKey: optionalText(77),
  })
  .superRefine((v, ctx) => {
    if (v.pixKey && !v.pixKeyType) ctx.addIssue({ code: 'custom', path: ['pixKeyType'], message: 'Escolha o tipo da chave Pix.' });
    if (v.pixKey && v.pixKeyType && normalizePixKey(v.pixKeyType, v.pixKey) === null) {
      ctx.addIssue({ code: 'custom', path: ['pixKey'], message: 'Chave Pix inválida para o tipo escolhido.' });
    }
  })
  .transform((v) => ({
    ...v,
    pixKeyType: v.pixKey ? v.pixKeyType : null,
    pixKey: v.pixKey && v.pixKeyType ? normalizePixKey(v.pixKeyType, v.pixKey) : null,
  }));
export type OfficeInput = z.input<typeof officeInputSchema>;

// --- contract template ------------------------------------------------------------------------------

export const contractBlockSchema = z.object({
  type: z.enum(CONTRACT_BLOCK_TYPES, { message: 'Tipo de bloco desconhecido.' }),
  text: z
    .string()
    .max(MAX_CONTRACT_BLOCK_CHARS, { message: `O bloco passa de ${MAX_CONTRACT_BLOCK_CHARS.toLocaleString('pt-BR')} caracteres.` })
    .optional(),
  rule: z.enum(CONTRACT_BLOCK_RULES).optional(),
});

/**
 * Saves the contract template. Absent = keep; `blocks: null` = the factory template; `watermark: null`
 * = the factory watermark. "Voltar ao modelo de fábrica" has its own request, saved right away.
 */
export const contractTemplateInputSchema = z
  .object({
    blocks: z
      .array(contractBlockSchema)
      .max(MAX_CONTRACT_BLOCKS, { message: `O contrato pode ter no máximo ${MAX_CONTRACT_BLOCKS} blocos.` })
      .refine((list) => list.reduce((n, b) => n + (b.text?.length ?? 0), 0) <= MAX_CONTRACT_TOTAL_CHARS, {
        message: `O contrato passa de ${MAX_CONTRACT_TOTAL_CHARS.toLocaleString('pt-BR')} caracteres.`,
      })
      .nullable()
      .optional(),
    watermark: officeImageSchema.nullable().optional(),
    watermarkEnabled: z.boolean().optional(),
  })
  .refine((v) => v.blocks !== undefined || v.watermark !== undefined || v.watermarkEnabled !== undefined, {
    message: 'Nada para salvar',
  });
export type ContractTemplateInput = z.input<typeof contractTemplateInputSchema>;

const servicePriceAmountSchema = z
  .int({ message: 'Valor inválido' })
  .min(1, { message: 'Informe o valor' })
  .max(100_000_000_000, { message: 'Valor muito alto' });

/**
 * POST /service-prices/:categoryId/periods and PATCH /service-prices/:categoryId/periods/:periodId — a
 * price with its 12-month validity (owner, 11/12/2026: "os valores são reajustados anualmente"). Without
 * dates, a new period starts the day after the latest one ends (today for the first one).
 */
export const servicePriceInputSchema = z
  .object({
    amount: servicePriceAmountSchema,
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { message: 'O fim deve ser depois do início', path: ['endDate'] });
export type ServicePriceInput = z.infer<typeof servicePriceInputSchema>;
export const servicePriceParamsSchema = z.object({ categoryId: idSchema });
export const servicePricePeriodParamsSchema = z.object({ categoryId: idSchema, periodId: idSchema });

/**
 * POST /service-prices/adjust — the yearly adjustment of every priced category: a new 12-month period from
 * `startDate` with the latest price + `bps` (rounded to the cent). `apply: false` only previews.
 */
export const serviceAdjustmentInputSchema = z.object({
  bps: z.int({ message: 'Percentual inválido' }).min(1, { message: 'Informe o percentual' }).max(MAX_FEE_ADJUSTMENT_BPS, { message: 'Use um percentual entre 0% e 100%' }),
  startDate: isoDateSchema,
  apply: z.boolean().default(false),
});
export type ServiceAdjustmentInput = z.input<typeof serviceAdjustmentInputSchema>;

/**
 * Step-up of the bank actions (audit 15/12/2026, H2): the current password (and the 2FA code), unless the
 * session re-authenticated within `REAUTH_WINDOW_MINUTES` (POST /auth/reauthenticate). Optional: without
 * them a stale session gets 422 `reauth_required` and the web asks and replays.
 */
const boletoStepUp = reauthenticateSchema.partial().shape;

/** POST /boletos/files/:id/reject: only the step-up fields (the body may be omitted). */
export const rejectRemessaSchema = z.object(boletoStepUp).optional();

/** Highest boleto amount (cents): the barcode carries 10 digits (R$ 99.999.999,99). */
export const MAX_BOLETO_AMOUNT = 99_999_999_99;

/** Most boletos in one PDF (GET /boletos/files/:id/pdf): above it, 422 (print them one by one). */
export const MAX_BOLETOS_PER_PDF = 200;

/**
 * Download name of ONE boleto's PDF (owner, 18/12/2026): `RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf`, e.g.
 * `PADARIA AURORA LTDA-12.2026-950,00-15.01.2027.pdf`. The payer's name in upper case, without accents and
 * with only letters, digits and spaces (first two words when longer than 30 characters); competência
 * `MM.AAAA` (left out when there is none); valor `950,00`; vencimento `DD.MM.AAAA`. Header-safe: only
 * `[A-Z0-9 .,-]`.
 */
export function boletoPdfFileName(input: { payerName: string; competence: string | null; amount: number; dueDate: string }): string {
  let name = input.payerName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length > 30) name = name.split(' ').slice(0, 2).join(' ');
  const competence = /^(\d{4})-(\d{2})/.exec(input.competence ?? '');
  const cents = Math.max(0, Math.trunc(input.amount));
  const value = `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
  const [y = '', m = '', d = ''] = input.dueDate.split('-');
  const parts = [name || 'BOLETO', ...(competence ? [`${competence[2]}.${competence[1]}`] : []), value, `${d}.${m}.${y}`];
  return `${parts.join('-')}.pdf`;
}

/**
 * PUT /boletos/settings — the office's Bradesco collection agreement (CNAB 400). `companyCode` (código da
 * empresa / convênio) takes 1 to 20 digits and is stored left-padded with zeros to 20; `agencyDv` is optional
 * (it is not written in the CNAB detail).
 */
export const billingSettingsInputSchema = z.object({
  agency: z.string().regex(/^\d{4}$/, { message: 'Agência: 4 dígitos' }),
  agencyDv: z
    .string()
    .regex(/^[0-9X]$/, { message: 'Dígito da agência inválido' })
    .nullish()
    .transform((v) => v ?? null),
  account: z.string().regex(/^\d{1,7}$/, { message: 'Conta: até 7 dígitos' }),
  accountDv: z.string().regex(/^[0-9P]$/, { message: 'Dígito da conta inválido' }),
  carteira: z.string().regex(/^\d{2}$/, { message: 'Carteira: 2 dígitos' }),
  companyCode: z
    .string()
    .regex(/^\d{1,20}$/, { message: 'Código da empresa: até 20 dígitos' })
    .transform((v) => v.padStart(20, '0')),
  issuer: z.enum(BOLETO_ISSUERS),
  accountId: idSchema,
  nextNossoNumero: z.int({ message: 'Número inválido' }).min(1).max(99_999_999_999),
  fineBps: z.int({ message: 'Multa inválida' }).min(0).max(2000),
  interestMonthlyBps: z.int({ message: 'Juros inválidos' }).min(0).max(1000),
});
export type BillingSettingsInput = z.input<typeof billingSettingsInputSchema>;

/** The body of PUT /boletos/settings: the settings plus the optional step-up fields. */
export const billingSettingsBodySchema = billingSettingsInputSchema.extend(boletoStepUp);

/** A boleto period reaches at most this many days (due dates, not issue dates). */
export const MAX_BOLETO_PERIOD_DAYS = 400;

const boletoPeriod = {
  from: isoDateSchema,
  to: isoDateSchema,
  /** Query string: `a,b` or repeated; empty = every client. */
  clientIds: z
    .preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(idSchema).max(5000, { message: 'Máximo de 5000 clientes' }))
    .optional()
    .transform((v) => (v ? [...new Set(v)] : v)),
};

function checkBoletoPeriod(v: { from: string; to: string }, ctx: z.RefinementCtx): void {
  if (v.from > v.to) ctx.addIssue({ code: 'custom', message: 'Data inicial maior que a final', path: ['to'] });
  else if ((Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 > MAX_BOLETO_PERIOD_DAYS) {
    ctx.addIssue({ code: 'custom', message: `Escolha um período de até ${MAX_BOLETO_PERIOD_DAYS} dias`, path: ['to'] });
  }
}

/** GET /boletos/preview: open receivables due in [from, to], grouped by client and due date. */
export const boletoPreviewQuerySchema = z.object(boletoPeriod).superRefine(checkBoletoPeriod);
export type BoletoPreviewQuery = z.input<typeof boletoPreviewQuerySchema>;

/** GET /boletos: the issued boletos (newest first), filtered by status, due date range and client; 50 per page. */
export const boletoListQuerySchema = z.object({
  status: z.enum(BOLETO_STATUSES).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  clientId: idSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type BoletoListQuery = z.input<typeof boletoListQuerySchema>;

/** POST /boletos/remessa: the groups (`clientId:dueDate`) picked in the preview, for the same period and clients. `keys` may be empty: a remessa that only carries pending baixas. */
export const generateRemessaSchema = z
  .object({ ...boletoPeriod, keys: z.array(z.string().min(1).max(60)).max(5000).default([]), ...boletoStepUp })
  .superRefine(checkBoletoPeriod)
  .transform((v) => ({ ...v, keys: [...new Set(v.keys)] }));
export type GenerateRemessaInput = z.input<typeof generateRemessaSchema>;

/** POST /boletos/retorno: the Bradesco retorno file (CNAB 400, ASCII) as text; read in the browser. */
export const importRetornoSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .refine((n) => /^[A-Za-z0-9 ._-]{1,60}\.(ret|RET)$/.test(n), {
      message: 'Arquivo inválido: envie o arquivo de retorno .RET (nome só com letras, números, espaço, ponto, hífen e sublinhado)',
    }),
  content: z.string().min(1).max(2_000_000, { message: 'Arquivo maior que 2 MB' }),
  ...boletoStepUp,
});
export type ImportRetornoInput = z.infer<typeof importRetornoSchema>;
