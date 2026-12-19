import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type {
  BoletoStatus,
  EmailKind,
  EmailStatus,
  AccountType,
  BankAccountKind,
  BankCode,
  BankConnectionStatus,
  CardBrand,
  CategoryType,
  ClientDocumentKind,
  ClientStatus,
  ContactKind,
  ContractBlock,
  FeeAdjustmentIndex,
  FeeEntryKind,
  Frequency,
  IconName,
  ImportFormat,
  InactivationReason,
  AssigneeSource,
  LateFeeKind,
  MemberRole,
  MonthKey,
  OpenFinanceProvider,
  OpenTaskStatus,
  PaymentMethod,
  PermissionOverrides,
  PixKeyType,
  PlanCode,
  ProfilePhotoContentType,
  OfficeImageContentType,
  RecurrenceFrequency,
  RecurrenceKind,
  RecurrenceNonBusinessDayRule,
  RecurrenceOrigin,
  SimplesAnnex,
  SubscriptionStatus,
  TaskAttachmentType,
  TaskEventKind,
  TaskPriority,
  TaskRequestChannel,
  TaskStatus,
  RegimeGroupRegime,
  TaxRegime,
  TransactionOrigin,
  TransactionType,
  TransferKind,
  WorkspaceKind,
  OnboardingAccessView,
  OnboardingContact,
  OnboardingLinkChannel,
  OnboardingOverridesStored,
  OnboardingTemplateStored,
  DeliveryChannel,
  DeliveryEventView,
  DeliveryRecipient,
} from '@effinance/shared';

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const money = () => bigint({ mode: 'number' });
const calendarDate = () => date({ mode: 'string' });
const timestamptz = () => timestamp({ withTimezone: true });
const userRef = () =>
  uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
/** Tenant column of every financial table (protected by Row Level Security). */
const workspaceRef = () => uuid().references(() => workspaces.id, { onDelete: 'cascade' });

// Tenant integrity (migration 0004): references between financial tables are composite foreign keys
// `(workspace_id, x_id) → parent(workspace_id, id)`, so a row can only point to a row of its own
// workspace. Foreign-key checks bypass RLS; a plain `x_id → parent(id)` would accept (and reveal) ids
// of other tenants. Every parent therefore has `unique (workspace_id, id)`.
// `onDelete('set null')` below is `ON DELETE SET NULL (x_id)` in the SQL (PostgreSQL 15+): only the
// reference is cleared, never `workspace_id`. drizzle-kit cannot express the column list — do not
// recreate these constraints with `drizzle-kit push`.
const tenantUnique = (table: string, t: { workspaceId: AnyPgColumn; id: AnyPgColumn }) =>
  unique(`${table}_workspace_id_id_uq`).on(t.workspaceId, t.id);

/** `v1.<iv>.<ct>` of FieldCipher (same shape as ENCRYPTED_TEXT_PATTERN below; used by contacts, 0026). */
const ENCRYPTED_FIELD_PATTERN = '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$';

/** Ciphertext or empty, never clear text (migration 0027, NOT VALID: legacy rows go through the backfill). */
const encryptedOrEmpty = (value: SQL | AnyPgColumn) =>
  sql`(${value} = '' or ${value} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)})`;

// ---------------------------------------------------------------------------
// Identity, tenancy and billing (not tenant-scoped: never touched inside a tenant transaction)
// ---------------------------------------------------------------------------

export const users = pgTable(
  'users',
  {
    id: id(),
    name: text().notNull(),
    email: text().notNull().unique(),
    passwordHash: text().notNull(),
    /** TOTP secret encrypted with the master key (`KeyProvider.encryptSecret`). Set on setup. */
    mfaSecretEnc: text(),
    mfaEnabled: boolean().notNull().default(false),
    /** Salted PBKDF2 hashes of the unused recovery codes (`modules/auth/mfa.ts`; legacy rows: SHA-256). */
    mfaRecoveryCodes: jsonb().$type<string[]>(),
    /** Last accepted TOTP time step (a code is never accepted twice). */
    mfaLastStep: integer(),
    lastWorkspaceId: uuid().references((): AnyPgColumn => workspaces.id, { onDelete: 'set null' }),
    acceptedTermsAt: timestamptz(),
    passwordChangedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Deleting a workspace clears this reference: without the index that is a scan of every user.
  (t) => [
    index('users_last_workspace_idx').on(t.lastWorkspaceId),
    // Migration 0030 (NOT VALID, validated by `db:migrate`): the TOTP seed is sealed by the key provider
    // (local `iv.ct` or `kms.<blob>`), never a base32 seed in clear (audit 30/11/2026, D5).
    check(
      'users_mfa_secret_enc_chk',
      sql`${t.mfaSecretEnc} ~ '^([A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22,}|kms[.][A-Za-z0-9_-]{40,})$' and length(${t.mfaSecretEnc}) <= 4000`,
    ),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: id(),
    name: text().notNull(),
    kind: text().$type<WorkspaceKind>().notNull(),
    /** Data key (AES-256) wrapped by the key provider; deleting it crypto-shreds the workspace. */
    wrappedKey: text(),
    keyId: text(),
    /**
     * When the encryption backfill last confirmed that no sensitive field of this workspace is in
     * plain text. New workspaces are born encrypted (default now()); rows that existed before
     * migration 0004 start null, so `db:migrate` re-checks them even if their key already exists.
     */
    encryptionBackfilledAt: timestamptz().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('workspaces_kind_chk', sql`${t.kind} in ('personal', 'family', 'business')`)],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: userRef(),
    role: text().$type<MemberRole>().notNull(),
    /**
     * Adjustments of the person over the role's defaults (migration 0015, spec §13.10): only the keys
     * that differ (`{ "finance": true }`). Read through `sanitizePermissionOverrides`; `{}` for the owner.
     */
    permissions: jsonb().$type<PermissionOverrides>().notNull().default({}),
    /** E-mail of pending tasks at 08:00 on business days, set by the owner (migration 0033; jobs/daily-digest.ts). */
    dailyDigest: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index('workspace_members_user_idx').on(t.userId),
    check('workspace_members_role_chk', sql`${t.role} in ('owner', 'partner', 'editor', 'viewer')`),
    check(
      'workspace_members_permissions_chk',
      sql`jsonb_typeof(${t.permissions}) = 'object' and length(${t.permissions}::text) <= 2000 and (${t.role} <> 'owner' or ${t.permissions} = '{}'::jsonb)`,
    ),
    // Exactly one owner: owner-only actions (billing, deletion, members) and account deletion
    // ("workspaces where I am the owner") rely on it.
    uniqueIndex('workspace_members_single_owner_uq').on(t.workspaceId).where(sql`${t.role} = 'owner'`),
  ],
);

export const workspaceInvites = pgTable(
  'workspace_invites',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Name of the person invited (migration 0031; null on older invites). */
    name: text(),
    /** Module access chosen in "Incluir pessoa" (only what differs from the role), applied on accept. */
    permissionOverrides: jsonb().$type<PermissionOverrides>().notNull().default({}),
    /** Daily e-mail of pending tasks, applied on accept (migration 0033). */
    dailyDigest: boolean().notNull().default(true),
    email: text().notNull(),
    role: text().$type<Exclude<MemberRole, 'owner'>>().notNull(),
    /** SHA-256 of the token sent by e-mail (the token itself is never stored). */
    tokenHash: text().notNull().unique(),
    invitedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: timestamptz().notNull(),
    acceptedAt: timestamptz(),
  },
  (t) => [
    index('workspace_invites_workspace_idx').on(t.workspaceId),
    // Account deletion removes the invites addressed to the user's e-mail (LGPD).
    index('workspace_invites_email_idx').on(sql`lower(${t.email})`),
    index('workspace_invites_invited_by_idx').on(t.invitedBy),
    // At most one pending invite per e-mail and workspace ("a new invite replaces the pending one").
    uniqueIndex('workspace_invites_pending_email_uq')
      .on(t.workspaceId, sql`lower(${t.email})`)
      .where(sql`${t.acceptedAt} is null`),
    check('workspace_invites_role_chk', sql`${t.role} in ('partner', 'editor', 'viewer')`),
    check('workspace_invites_name_chk', sql`length(${t.name}) <= 80`),
  ],
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    workspaceId: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    planCode: text().$type<PlanCode>(),
    status: text().$type<SubscriptionStatus>().notNull(),
    provider: text().$type<'mercadopago' | 'fake'>(),
    providerSubscriptionId: text().unique(),
    trialEndsAt: timestamptz(),
    currentPeriodEnd: timestamptz(),
    pastDueSince: timestamptz(),
    cancelAtPeriodEnd: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'subscriptions_status_chk',
      sql`${t.status} in ('trialing', 'pending', 'active', 'past_due', 'canceled', 'expired')`,
    ),
    check(
      'subscriptions_plan_code_chk',
      sql`${t.planCode} in ('individual_monthly', 'individual_yearly', 'family_monthly', 'business_monthly')`,
    ),
    check('subscriptions_provider_chk', sql`${t.provider} in ('mercadopago', 'fake')`),
  ],
);

/** Webhook notifications already received (idempotency). */
export const billingEvents = pgTable(
  'billing_events',
  {
    id: id(),
    provider: text().notNull(),
    eventId: text().notNull(),
    type: text().notNull(),
    payload: jsonb().notNull(),
    processedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('billing_events_provider_event_uq').on(t.provider, t.eventId)],
);

/**
 * One row per refresh token. Rotation marks the row `rotatedAt` and inserts the next one in the same
 * family; presenting a rotated token again revokes the whole family (reuse detection).
 */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    familyId: uuid().notNull(),
    userId: userRef(),
    /** Active workspace of this session (claim `wid` of the access tokens it issues). */
    workspaceId: uuid().references(() => workspaces.id, { onDelete: 'set null' }),
    tokenHash: text().notNull().unique(),
    userAgent: text(),
    /** Masked (last octet / last groups removed). */
    ip: text(),
    sessionStartedAt: timestamptz().notNull(),
    lastUsedAt: timestamptz().notNull().defaultNow(),
    expiresAt: timestamptz().notNull(),
    rotatedAt: timestamptz(),
    revokedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    index('sessions_family_idx').on(t.familyId),
    // Deleting a workspace clears `workspace_id` here; one row per refresh makes this table big.
    index('sessions_workspace_idx').on(t.workspaceId),
    // Retention purge (`db/retention.ts`).
    index('sessions_expires_idx').on(t.expiresAt),
  ],
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: id(),
    userId: userRef(),
    tokenHash: text().notNull().unique(),
    createdAt: createdAt(),
    expiresAt: timestamptz().notNull(),
    usedAt: timestamptz(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId)],
);

/** Security/billing/membership events. No personal data beyond the masked IP. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    workspaceId: uuid().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    entity: text(),
    entityId: text(),
    ip: text(),
    userAgent: text(),
    metadata: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_workspace_idx').on(t.workspaceId, t.createdAt),
    index('audit_logs_user_idx').on(t.userId, t.createdAt),
    // Migration 0016: the records of one entity ("quem viu" a client's access) without scanning the
    // workspace's whole trail. Not partial: prepared statements get generic plans (`action = $n`).
    index('audit_logs_entity_idx').on(t.workspaceId, t.entityId, t.createdAt),
  ],
);

/**
 * Outgoing e-mail log (migration 0039, owner 03/12/2026): one row per e-mail the system sends. Outside
 * RLS on purpose: a delivery whose transaction rolls back must still leave its failed row. Recipient and
 * subject are encrypted with the office's key (`email_log`); an e-mail of no office (account security)
 * keeps only a masked address. `payload` (encrypted JSON of the message) exists only while a retry or a
 * resend may need it (EMAIL_PAYLOAD_DAYS); rows go after EMAIL_LOG_RETENTION_DAYS (retention.ts).
 */
export const emailLog = pgTable(
  'email_log',
  {
    id: id(),
    workspaceId: uuid().references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: text().$type<EmailKind>().notNull(),
    recipient: text().notNull(),
    subject: text().notNull(),
    status: text().$type<EmailStatus>().notNull(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    nextAttemptAt: timestamptz(),
    payload: text(),
    /** What it is about ("task:<id>", "member:<id>"): no names. */
    ref: text(),
    createdAt: createdAt(),
    sentAt: timestamptz(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    index('email_log_created_idx').on(t.createdAt),
    index('email_log_workspace_idx').on(t.workspaceId, t.createdAt),
    index('email_log_retry_idx').on(t.status, t.nextAttemptAt),
    check('email_log_kind_chk', sql`${t.kind} in ('digest', 'delivery', 'invite', 'audit_retention', 'review', 'alert', 'security', 'other')`),
    check('email_log_status_chk', sql`${t.status} in ('sending', 'sent', 'retrying', 'failed')`),
    check('email_log_attempts_chk', sql`${t.attempts} between 0 and 10`),
    check('email_log_retry_chk', sql`${t.status} <> 'retrying' or (${t.nextAttemptAt} is not null and ${t.payload} is not null)`),
    // Audit 03/12/2026 (migration 0040): an office's rows are always ciphertext (`v1.<iv>.<ct>`), and a
    // row of no office never keeps content (there is no key to encrypt it with).
    check(
      'email_log_encrypted_chk',
      sql`${t.workspaceId} is null or (${t.recipient} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and ${t.subject} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and (${t.payload} is null or ${t.payload} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$'))`,
    ),
    check('email_log_payload_office_chk', sql`${t.workspaceId} is not null or ${t.payload} is null`),
  ],
);

// ---------------------------------------------------------------------------
// Financial data — every table carries `workspace_id` and is protected by RLS
// ---------------------------------------------------------------------------

export const categories = pgTable(
  'categories',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    parentId: uuid(),
    name: text().notNull(),
    type: text().$type<CategoryType>().notNull(),
    icon: text().$type<IconName>().notNull(),
    color: text().notNull(),
    archived: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('categories_workspace_idx').on(t.workspaceId, t.type),
    check('categories_type_chk', sql`${t.type} in ('income', 'expense')`),
    tenantUnique('categories', t),
    foreignKey({
      name: 'categories_parent_fk',
      columns: [t.workspaceId, t.parentId],
      foreignColumns: [t.workspaceId, t.id],
    }).onDelete('cascade'),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    type: text().$type<AccountType>().notNull(),
    bank: text().$type<BankCode>(),
    color: text().notNull(),
    icon: text().$type<IconName>().notNull(),
    initialBalance: money().notNull().default(0),
    includeInTotal: boolean().notNull().default(true),
    archived: boolean().notNull().default(false),
    /** Migration 0044 (owner, 14/12/2026): the generated fees and service charges land on this account. */
    isDefault: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('accounts_workspace_idx').on(t.workspaceId),
    tenantUnique('accounts', t),
    uniqueIndex('accounts_default_uq').on(t.workspaceId).where(sql`${t.isDefault}`),
    check(
      'accounts_type_chk',
      sql`${t.type} in ('checking', 'savings', 'wallet', 'benefit', 'investment', 'other')`,
    ),
  ],
);

export const creditCards = pgTable(
  'credit_cards',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    bank: text().$type<BankCode>().notNull(),
    brand: text().$type<CardBrand>().notNull(),
    limit: money().notNull(),
    closingDay: integer().notNull(),
    dueDay: integer().notNull(),
    color: text().notNull(),
    defaultAccountId: uuid(),
    archived: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('credit_cards_workspace_idx').on(t.workspaceId),
    check('credit_cards_days_chk', sql`${t.closingDay} between 1 and 31 and ${t.dueDay} between 1 and 31`),
    check('credit_cards_limit_chk', sql`${t.limit} >= 0`),
    check(
      'credit_cards_brand_chk',
      sql`${t.brand} in ('visa', 'mastercard', 'elo', 'amex', 'hipercard', 'diners', 'other')`,
    ),
    tenantUnique('credit_cards', t),
    foreignKey({
      name: 'credit_cards_default_account_fk',
      columns: [t.workspaceId, t.defaultAccountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('set null'),
  ],
);

export const goals = pgTable(
  'goals',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    targetAmount: money().notNull(),
    deadline: calendarDate(),
    icon: text().$type<IconName>().notNull(),
    color: text().notNull(),
    accountId: uuid(),
    notes: text(),
    archived: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('goals_workspace_idx').on(t.workspaceId),
    check('goals_target_amount_chk', sql`${t.targetAmount} > 0`),
    check('goals_notes_chk', encryptedOrEmpty(t.notes)),
    tenantUnique('goals', t),
    foreignKey({
      name: 'goals_account_fk',
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('set null'),
  ],
);

export const goalContributions = pgTable(
  'goal_contributions',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    goalId: uuid().notNull(),
    /** Negative = withdrawal; never zero. */
    amount: money().notNull(),
    date: calendarDate().notNull(),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index('goal_contributions_goal_idx').on(t.goalId),
    index('goal_contributions_workspace_idx').on(t.workspaceId),
    check('goal_contributions_amount_chk', sql`${t.amount} <> 0`),
    check('goal_contributions_note_chk', encryptedOrEmpty(t.note)),
    foreignKey({
      name: 'goal_contributions_goal_fk',
      columns: [t.workspaceId, t.goalId],
      foreignColumns: [goals.workspaceId, goals.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Suppliers and clients (migration 0007: `kind`). Client-only columns stay null for suppliers;
 * personal data of the client's responsible person is encrypted like the other contact fields.
 */
export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    kind: text().$type<ContactKind>().notNull().default('supplier'),
    name: text().notNull(),
    document: text(),
    email: text(),
    phone: text(),
    zipCode: text(),
    street: text(),
    number: text(),
    complement: text(),
    district: text(),
    city: text(),
    state: text(),
    notes: text(),
    /** HMAC (per-workspace key) of the CPF/CNPJ digits: exact search over the encrypted document. */
    documentHash: text(),
    // Clients only (migration 0007).
    tradeName: text(),
    openedAt: calendarDate(),
    mainActivity: text(),
    responsibleName: text(),
    /** HMAC (per-workspace key) of the normalized responsible name: exact search (migration 0022). */
    responsibleNameHash: text(),
    responsibleEmail: text(),
    responsiblePhone: text(),
    /** Invite link of the client's WhatsApp group (migration 0034), encrypted. */
    whatsappGroup: text(),
    /** Extra e-mails for the deliveries, one per line (encrypted; migration 0038). */
    extraEmails: text(),
    taxRegime: text().$type<TaxRegime>(),
    simplesAnnex: text().$type<SimplesAnnex>(),
    contractStartDate: calendarDate(),
    /**
     * Clients only (migration 0010): day of the month the fee is due, in the month after the
     * competence (clamped to short months). Contacts that existed before 0010 got 10.
     */
    feeDueDay: integer(),
    status: text().$type<ClientStatus>().notNull().default('active'),
    inactivatedAt: calendarDate(),
    inactivationReason: text().$type<InactivationReason>(),
    inactivationNotes: text(),
    // Clients only, phase 3 (migration 0015, spec §13.8): registrations in clear (public data, read by
    // every member), the responsible's CPF and the two accesses encrypted with the workspace key. The
    // accesses never leave in lists: only `POST /clients/:id/credentials/reveal` decrypts them.
    stateRegistration: text(),
    stateRegistrationExempt: boolean().notNull().default(false),
    municipalRegistration: text(),
    /** Encrypted (`v1.<iv>.<ct>`). */
    responsibleDocument: text(),
    /** Encrypted: access code of the Simples Nacional portal. */
    simplesAccessCode: text(),
    /** Encrypted: the office's password in this client's portals. */
    accountantPassword: text(),
    createdAt: createdAt(),
    /**
     * Migration 0025: last change of what the client onboarding shows (name, trade name, CNPJ, regime,
     * contract start, status), kept by the trigger `contacts_touch_updated_at` (not by the app). Null on
     * rows older than 0025 (read as `created_at`).
     */
    updatedAt: timestamptz().defaultNow(),
  },
  (t) => [
    index('contacts_workspace_idx').on(t.workspaceId, t.name),
    index('contacts_document_hash_idx').on(t.workspaceId, t.documentHash),
    index('contacts_responsible_name_hash_idx').on(t.workspaceId, t.responsibleNameHash),
    index('contacts_kind_idx').on(t.workspaceId, t.kind, t.name),
    // One client per CNPJ in the workspace (blind index of the encrypted document).
    uniqueIndex('contacts_client_document_uq')
      .on(t.workspaceId, t.documentHash)
      .where(sql`${t.kind} = 'client'`),
    tenantUnique('contacts', t),
    // Migration 0012: target of the task references, which must point to a client (`kind` included).
    unique('contacts_workspace_id_id_kind_uq').on(t.workspaceId, t.id, t.kind),
    check('contacts_kind_chk', sql`${t.kind} in ('client', 'supplier')`),
    check('contacts_status_chk', sql`${t.status} in ('active', 'inactive')`),
    check(
      'contacts_tax_regime_chk',
      sql`${t.taxRegime} in ('simples_nacional', 'mei', 'presumed_profit', 'real_profit', 'exempt', 'other')`,
    ),
    check('contacts_simples_annex_chk', sql`${t.simplesAnnex} in ('I', 'II', 'III', 'IV', 'V')`),
    check(
      'contacts_inactivation_reason_chk',
      sql`${t.inactivationReason} in ('accounting_transfer', 'contract_end', 'company_closure', 'default', 'other')`,
    ),
    // A client always has a regime and a contract start; the Simples annex only under the Simples.
    check(
      'contacts_client_chk',
      sql`${t.kind} <> 'client' or (${t.taxRegime} is not null and ${t.contractStartDate} is not null and (${t.simplesAnnex} is null or ${t.taxRegime} = 'simples_nacional'))`,
    ),
    // Inactive ⇔ date and reason recorded.
    check(
      'contacts_inactivation_chk',
      sql`(${t.status} = 'inactive') = (${t.inactivatedAt} is not null and ${t.inactivationReason} is not null)`,
    ),
    check('contacts_fee_due_day_chk', sql`${t.feeDueDay} between 1 and 31`),
    check(
      'contacts_registrations_chk',
      sql`length(${t.stateRegistration}) <= 40 and length(${t.municipalRegistration}) <= 40 and not (${t.stateRegistrationExempt} and ${t.stateRegistration} is not null)`,
    ),
    check(
      'contacts_secrets_chk',
      sql`${t.responsibleDocument} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length(${t.responsibleDocument}) <= 200 and ${t.simplesAccessCode} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length(${t.simplesAccessCode}) <= 1200 and ${t.accountantPassword} ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$' and length(${t.accountantPassword}) <= 1200`,
    ),
    // Migration 0026 (NOT VALID: legacy rows are encrypted by the backfill of `db:migrate`): every field
    // the API encrypts (CONTACT_ALL_ENCRYPTED_FIELDS) is ciphertext or empty, never clear text; the blind
    // indexes are HMAC-SHA-256 in hex (a CPF/CNPJ written there by mistake is refused).
    check(
      'contacts_encrypted_fields_chk',
      sql.join(
        [t.document, t.email, t.phone, t.zipCode, t.street, t.number, t.complement, t.district, t.notes, t.responsibleName, t.responsibleEmail, t.responsiblePhone, t.inactivationNotes, t.whatsappGroup, t.extraEmails].map(
          (c) => sql`(${c} = '' or ${c} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)})`,
        ),
        sql` and `,
      ),
    ),
    check('contacts_blind_index_chk', sql`${t.documentHash} ~ '^[0-9a-f]{64}$' and ${t.responsibleNameHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Fees of a client (honorários), one row per yearly period (vigência). Only the 0-based period index
 * is stored: dates derive from the client's contract start (shared `feePeriod`).
 */
export const clientFees = pgTable(
  'client_fees',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    /** Order of the period (0 = 1ª vigência). */
    periodIndex: integer().notNull(),
    /**
     * The period's own dates (migration 0041, owner 08/12/2026): filled with 12 months after the previous
     * one, editable (a period ended early, a new one mid-year). Inclusive.
     */
    startDate: calendarDate().notNull(),
    endDate: calendarDate().notNull(),
    /** Day the fee falls due, in the month after the competence (was the client's `fee_due_day`). */
    dueDay: integer().notNull().default(10),
    /** Honorário mensal (cents). */
    amount: money().notNull(),
    /** Taxa por empregado (cents). */
    employeeFee: money().notNull().default(0),
    /** Not charged in this period (migration 0036): monthly fee and/or fee per employee. */
    feeExempt: boolean().notNull().default(false),
    employeeFeeExempt: boolean().notNull().default(false),
    /** Discount for paying by the due date, in basis points (500 = 5%; migration 0010). */
    discountBps: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('client_fees', t),
    uniqueIndex('client_fees_period_uq').on(t.clientId, t.periodIndex),
    check('client_fees_period_chk', sql`${t.periodIndex} >= 0`),
    check('client_fees_dates_chk', sql`${t.endDate} >= ${t.startDate}`),
    check('client_fees_due_day_chk', sql`${t.dueDay} between 1 and 31`),
    index('client_fees_dates_idx').on(t.workspaceId, t.clientId, t.startDate),
    check(
      'client_fees_amount_chk',
      sql`(${t.feeExempt} and ${t.amount} = 0) or (not ${t.feeExempt} and ${t.amount} > 0)`,
    ),
    check('client_fees_employee_fee_chk', sql`${t.employeeFee} >= 0 and (not ${t.employeeFeeExempt} or ${t.employeeFee} = 0)`),
    check('client_fees_discount_chk', sql`${t.discountBps} between 0 and 9999`),
    foreignKey({
      name: 'client_fees_client_fk',
      columns: [t.workspaceId, t.clientId],
      foreignColumns: [contacts.workspaceId, contacts.id],
    }).onDelete('cascade'),
  ],
);

/**
 * A yearly fee adjustment applied in batch (reajuste em lote, migration 0021): the month whose fee
 * periods it registered, the indices informed (basis points, null = not informed), the percentage
 * applied and who applied it (name recorded; "Usuário excluído" when the account goes).
 */
export const feeAdjustments = pgTable(
  'fee_adjustments',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    month: text().$type<MonthKey>().notNull(),
    igpmBps: integer(),
    ipcaBps: integer(),
    inpcBps: integer(),
    cctBps: integer(),
    appliedBps: integer().notNull(),
    /** Index whose value was applied; null = typed by hand or no positive index. */
    chosenIndex: text().$type<FeeAdjustmentIndex>(),
    adjustEmployeeFee: boolean().notNull(),
    appliedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    appliedByName: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('fee_adjustments', t),
    index('fee_adjustments_month_idx').on(t.workspaceId, t.month),
    index('fee_adjustments_applied_by_idx').on(t.appliedBy).where(sql`${t.appliedBy} is not null`),
    check('fee_adjustments_month_chk', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'fee_adjustments_indices_chk',
      sql`${t.igpmBps} between -10000 and 10000 and ${t.ipcaBps} between -10000 and 10000 and ${t.inpcBps} between -10000 and 10000 and ${t.cctBps} between -10000 and 10000`,
    ),
    check('fee_adjustments_applied_chk', sql`${t.appliedBps} between 0 and 10000`),
    check('fee_adjustments_chosen_index_chk', sql`${t.chosenIndex} in ('igpm', 'ipca', 'inpc', 'cct')`),
    check('fee_adjustments_applied_by_name_chk', sql`length(${t.appliedByName}) between 1 and 120`),
  ],
);

/**
 * One fee period registered by a batch, with the values it started from and the ones applied (the
 * letter's calculation, kept even if the period is edited later). Goes away with the period.
 */
export const feeAdjustmentItems = pgTable(
  'fee_adjustment_items',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    adjustmentId: uuid().notNull(),
    clientFeeId: uuid().notNull(),
    previousAmount: money().notNull(),
    previousEmployeeFee: money().notNull(),
    amount: money().notNull(),
    employeeFee: money().notNull(),
    discountBps: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('fee_adjustment_items', t),
    uniqueIndex('fee_adjustment_items_fee_uq').on(t.clientFeeId),
    index('fee_adjustment_items_adjustment_idx').on(t.workspaceId, t.adjustmentId),
    check(
      'fee_adjustment_items_values_chk',
      sql`${t.previousAmount} > 0 and ${t.amount} > 0 and ${t.previousEmployeeFee} >= 0 and ${t.employeeFee} >= 0`,
    ),
    check('fee_adjustment_items_discount_chk', sql`${t.discountBps} between 0 and 9999`),
    foreignKey({
      name: 'fee_adjustment_items_adjustment_fk',
      columns: [t.workspaceId, t.adjustmentId],
      foreignColumns: [feeAdjustments.workspaceId, feeAdjustments.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fee_adjustment_items_fee_fk',
      columns: [t.workspaceId, t.clientFeeId],
      foreignColumns: [clientFees.workspaceId, clientFees.id],
    }).onDelete('cascade'),
  ],
);

/** Values copied into every occurrence generated from a series. */
export interface RecurrenceTemplate {
  type: 'income' | 'expense';
  description: string;
  amount: number;
  accountId: string | null;
  creditCardId: string | null;
  categoryId: string | null;
  subcategoryId: string | null;
  contactId: string | null;
  paymentMethod: PaymentMethod | null;
  notes: string | null;
  /** Set when the series was created as one part of a category split. */
  splitGroupId?: string | null;
}

/**
 * A series of transactions. Finite series (installments, recurring with a count) are fully
 * generated on creation. Open-ended series (fixed, recurring without count) keep `nextIndex` /
 * `nextDate` and are materialized on demand up to the period being read.
 */
export const recurrences = pgTable(
  'recurrences',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    kind: text().$type<Exclude<RecurrenceKind, 'single'>>().notNull(),
    frequency: text().$type<Frequency>().notNull(),
    startDate: calendarDate().notNull(),
    /** null = open-ended. */
    totalOccurrences: integer(),
    /** Index (0-based) of the next occurrence to materialize. */
    nextIndex: integer().notNull().default(0),
    /** Date of the next occurrence to materialize; null when the series is complete/ended. */
    nextDate: calendarDate(),
    template: jsonb().$type<RecurrenceTemplate>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('recurrences_workspace_pending_idx').on(t.workspaceId, t.nextDate),
    tenantUnique('recurrences', t),
    check('recurrences_kind_chk', sql`${t.kind} in ('installment', 'recurring', 'fixed')`),
    check('recurrences_frequency_chk', sql`${t.frequency} in ('weekly', 'monthly', 'semiannual', 'annual')`),
    check(
      'recurrences_counters_chk',
      sql`${t.nextIndex} >= 0 and (${t.totalOccurrences} is null or ${t.totalOccurrences} > 0)`,
    ),
    check('recurrences_template_notes_chk', encryptedOrEmpty(sql`(${t.template} ->> 'notes')`)),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    type: text().$type<TransactionType>().notNull(),
    description: text().notNull(),
    amount: money().notNull(),
    date: calendarDate().notNull(),
    paid: boolean().notNull().default(false),
    paidAt: calendarDate(),
    accountId: uuid(),
    toAccountId: uuid(),
    creditCardId: uuid(),
    invoiceMonth: text(),
    categoryId: uuid(),
    subcategoryId: uuid(),
    contactId: uuid(),
    paymentMethod: text().$type<PaymentMethod>(),
    notes: text(),
    transferKind: text().$type<TransferKind>(),
    recurrenceId: uuid(),
    recurrenceKind: text().$type<RecurrenceKind>().notNull().default('single'),
    frequency: text().$type<Frequency>(),
    installmentNumber: integer(),
    installmentTotal: integer(),
    /** 0-based position inside the series. */
    occurrenceIndex: integer(),
    /** Parts of an amount divided across categories share this id. */
    splitGroupId: uuid(),
    /** manual | file (OFX/CSV import) | open_finance (bank connection sync). */
    origin: text().$type<TransactionOrigin>().notNull().default('manual'),
    /** Import batch that created the row (undo removes what is left of it). */
    importBatchId: uuid(),
    /**
     * Identity of an imported row in its source: OFX FITID, provider transaction id or a content
     * hash. Unique per account/card, so re-importing never duplicates a transaction.
     */
    externalId: text(),
    /**
     * Interest or fine charged on a late payment (migration 0008): its own paid transaction pointing
     * to the one that was settled late. Removed with it (cascade) and when the payment is reopened.
     */
    lateFeeOf: uuid(),
    lateFeeKind: text().$type<LateFeeKind>(),
    /**
     * "Gerar honorários" (migration 0009): the competence month a generated receivable refers to
     * (due in the following month) and whether it is the client's fee or the employee charge.
     */
    feeCompetence: text().$type<MonthKey>(),
    feeKind: text().$type<FeeEntryKind>(),
    /** Employee charge ("+ Empregados"): the generated fee it belongs to (cascade) and the headcount. */
    feeOf: uuid(),
    employees: integer(),
    /**
     * Migration 0010. On a generated fee: the discount offered for paying by the due date (basis
     * points, copied from the fee period; null = none). On a discount row: the receivable settled on
     * time it was granted on — its own paid expense, removed with it (cascade) and when the payment
     * is reopened or no longer on time.
     */
    feeDiscountBps: integer(),
    discountOf: uuid(),
    /**
     * Migration 0028: "conferido com o extrato" (simple reconciliation). Only a paid row can be
     * reconciled; reopening the payment clears it. Who did it is also in the audit log.
     */
    reconciledAt: timestamptz(),
    reconciledBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('transactions', t),
    index('transactions_workspace_date_idx').on(t.workspaceId, t.date),
    index('transactions_account_idx').on(t.accountId),
    index('transactions_to_account_idx').on(t.toAccountId),
    index('transactions_card_invoice_idx').on(t.creditCardId, t.invoiceMonth),
    index('transactions_contact_idx').on(t.contactId),
    index('transactions_category_idx').on(t.categoryId),
    index('transactions_split_group_idx').on(t.splitGroupId),
    uniqueIndex('transactions_series_occurrence_uq').on(t.recurrenceId, t.occurrenceIndex),
    // Deleting a category checks this reference: without the index, a scan of every tenant's rows.
    index('transactions_subcategory_idx').on(t.subcategoryId).where(sql`${t.subcategoryId} is not null`),
    check('transactions_type_chk', sql`${t.type} in ('income', 'expense', 'transfer')`),
    check('transactions_amount_chk', sql`${t.amount} > 0`),
    check('transactions_notes_chk', encryptedOrEmpty(t.notes)),
    check(
      'transactions_recurrence_kind_chk',
      sql`${t.recurrenceKind} in ('single', 'installment', 'recurring', 'fixed')`,
    ),
    check('transactions_frequency_chk', sql`${t.frequency} in ('weekly', 'monthly', 'semiannual', 'annual')`),
    check(
      'transactions_payment_method_chk',
      sql`${t.paymentMethod} in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_slip', 'transfer', 'auto_debit', 'other')`,
    ),
    check(
      'transactions_transfer_kind_chk',
      sql`${t.transferKind} in ('transfer', 'investment', 'redemption', 'card_payment')`,
    ),
    check('transactions_invoice_month_chk', sql`${t.invoiceMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'transactions_installments_chk',
      sql`(${t.installmentNumber} is null or ${t.installmentNumber} > 0) and (${t.installmentTotal} is null or ${t.installmentTotal} > 0) and (${t.occurrenceIndex} is null or ${t.occurrenceIndex} >= 0)`,
    ),
    foreignKey({
      name: 'transactions_account_fk',
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }),
    foreignKey({
      name: 'transactions_to_account_fk',
      columns: [t.workspaceId, t.toAccountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }),
    foreignKey({
      name: 'transactions_credit_card_fk',
      columns: [t.workspaceId, t.creditCardId],
      foreignColumns: [creditCards.workspaceId, creditCards.id],
    }),
    foreignKey({
      name: 'transactions_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [categories.workspaceId, categories.id],
    }),
    foreignKey({
      name: 'transactions_subcategory_fk',
      columns: [t.workspaceId, t.subcategoryId],
      foreignColumns: [categories.workspaceId, categories.id],
    }),
    foreignKey({
      name: 'transactions_contact_fk',
      columns: [t.workspaceId, t.contactId],
      foreignColumns: [contacts.workspaceId, contacts.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'transactions_recurrence_fk',
      columns: [t.workspaceId, t.recurrenceId],
      foreignColumns: [recurrences.workspaceId, recurrences.id],
    }).onDelete('set null'),
    // Migration 0005: imports.
    check('transactions_origin_chk', sql`${t.origin} in ('manual', 'file', 'open_finance')`),
    check('transactions_external_id_chk', sql`${t.externalId} is null or length(${t.externalId}) between 1 and 200`),
    // Batch and external id only exist on imported rows.
    check(
      'transactions_import_chk',
      sql`${t.origin} <> 'manual' or (${t.importBatchId} is null and ${t.externalId} is null)`,
    ),
    foreignKey({
      name: 'transactions_import_batch_fk',
      columns: [t.workspaceId, t.importBatchId],
      foreignColumns: [importBatches.workspaceId, importBatches.id],
    }).onDelete('set null'),
    index('transactions_import_batch_idx').on(t.importBatchId).where(sql`${t.importBatchId} is not null`),
    uniqueIndex('transactions_account_external_uq')
      .on(t.workspaceId, t.accountId, t.externalId)
      .where(sql`${t.externalId} is not null`),
    uniqueIndex('transactions_card_external_uq')
      .on(t.workspaceId, t.creditCardId, t.externalId)
      .where(sql`${t.externalId} is not null`),
    // Migration 0008: late-payment interest and fines.
    foreignKey({
      name: 'transactions_late_fee_fk',
      columns: [t.workspaceId, t.lateFeeOf],
      foreignColumns: [t.workspaceId, t.id],
    }).onDelete('cascade'),
    check('transactions_late_fee_kind_chk', sql`${t.lateFeeKind} in ('interest', 'fine')`),
    check('transactions_late_fee_chk', sql`(${t.lateFeeOf} is null) = (${t.lateFeeKind} is null)`),
    index('transactions_late_fee_idx').on(t.lateFeeOf).where(sql`${t.lateFeeOf} is not null`),
    // Migration 0009: fees generated per competence month and their employee charges.
    foreignKey({
      name: 'transactions_fee_of_fk',
      columns: [t.workspaceId, t.feeOf],
      foreignColumns: [t.workspaceId, t.id],
    }).onDelete('cascade'),
    check('transactions_fee_kind_chk', sql`${t.feeKind} in ('fee', 'employees')`),
    check('transactions_fee_competence_chk', sql`${t.feeCompetence} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('transactions_employees_chk', sql`${t.employees} > 0`),
    // Generated rows are income with a competence; only the employee charge points to a fee and
    // carries the headcount (`is not distinct from`: a NULL kind must not pass the comparison).
    check(
      'transactions_fee_chk',
      sql`(${t.feeKind} is null) = (${t.feeCompetence} is null) and (${t.feeKind} is null or ${t.type} = 'income') and (${t.feeKind} is not distinct from 'employees') = (${t.feeOf} is not null) and (${t.feeOf} is null) = (${t.employees} is null)`,
    ),
    // A client is billed once per competence; a fee has at most one employee charge. The fee_of
    // index also backs the foreign key (fee_of is only set on employee charges, see the CHECK).
    uniqueIndex('transactions_fee_competence_uq')
      .on(t.workspaceId, t.contactId, t.feeCompetence)
      .where(sql`${t.feeKind} = 'fee'`),
    uniqueIndex('transactions_fee_of_uq').on(t.feeOf).where(sql`${t.feeOf} is not null`),
    // Migration 0010: discount for paying a fee by its due date.
    // Only generated fees offer it; 0 is stored as null ("no discount").
    check(
      'transactions_fee_discount_chk',
      sql`${t.feeDiscountBps} is null or (${t.feeDiscountBps} between 1 and 9999 and ${t.feeKind} = 'fee')`,
    ),
    foreignKey({
      name: 'transactions_discount_of_fk',
      columns: [t.workspaceId, t.discountOf],
      foreignColumns: [t.workspaceId, t.id],
    }).onDelete('cascade'),
    // A discount is a plain expense (never a late fee nor a generated fee).
    check(
      'transactions_discount_chk',
      sql`${t.discountOf} is null or (${t.type} = 'expense' and ${t.lateFeeOf} is null and ${t.feeKind} is null)`,
    ),
    // One discount per receivable; also the index the cascade from the receivable uses.
    uniqueIndex('transactions_discount_of_uq').on(t.discountOf).where(sql`${t.discountOf} is not null`),
    index('transactions_reconciled_by_idx').on(t.reconciledBy).where(sql`${t.reconciledBy} is not null`),
    check('transactions_reconciled_chk', sql`(${t.reconciledAt} is null or ${t.paid}) and (${t.reconciledBy} is null or ${t.reconciledAt} is not null)`),
  ],
);

// ---------------------------------------------------------------------------
// Imports and Open Finance (migration 0005)
// ---------------------------------------------------------------------------

/** One import: a file (OFX/CSV) or one Open Finance sync of one linked account. */
export const importBatches = pgTable(
  'import_batches',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    origin: text().$type<Exclude<TransactionOrigin, 'manual'>>().notNull(),
    format: text().$type<ImportFormat>(),
    fileName: text(),
    connectionId: uuid(),
    accountId: uuid(),
    creditCardId: uuid(),
    invoiceMonth: text(),
    createdCount: integer().notNull().default(0),
    skippedCount: integer().notNull().default(0),
    /** Member who imported (null for webhook-driven syncs and deleted users). */
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Undone (`DELETE /imports/:id`): its transactions were removed; the batch stays as history (0006). */
    undoneAt: timestamptz(),
  },
  (t) => [
    index('import_batches_workspace_idx').on(t.workspaceId, t.createdAt),
    index('import_batches_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    tenantUnique('import_batches', t),
    check('import_batches_origin_chk', sql`${t.origin} in ('file', 'open_finance')`),
    check('import_batches_format_chk', sql`${t.format} in ('ofx', 'csv')`),
    check('import_batches_file_chk', sql`${t.origin} <> 'file' or (${t.format} is not null and ${t.fileName} is not null)`),
    check('import_batches_counts_chk', sql`${t.createdCount} >= 0 and ${t.skippedCount} >= 0`),
    check('import_batches_target_chk', sql`${t.accountId} is null or ${t.creditCardId} is null`),
    check('import_batches_invoice_month_chk', sql`${t.invoiceMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    foreignKey({
      name: 'import_batches_connection_fk',
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [bankConnections.workspaceId, bankConnections.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'import_batches_account_fk',
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'import_batches_credit_card_fk',
      columns: [t.workspaceId, t.creditCardId],
      foreignColumns: [creditCards.workspaceId, creditCards.id],
    }).onDelete('set null'),
  ],
);

/**
 * A read-only bank connection (aggregator "item"). The provider's item id is a bearer reference
 * to the user's bank data at the aggregator: stored encrypted with the workspace key, plus a
 * blind index for lookups.
 */
export const bankConnections = pgTable(
  'bank_connections',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    provider: text().$type<OpenFinanceProvider>().notNull(),
    /** FieldCipher (`bank_connections.provider_item_id`). */
    providerItemId: text().notNull(),
    /** Blind index (HMAC, workspace key) of the provider item id. */
    providerItemHash: text().notNull(),
    institutionName: text().notNull(),
    /** https only (rendered by the web as an image). */
    institutionImageUrl: text(),
    institutionBank: text().$type<BankCode>(),
    status: text().$type<BankConnectionStatus>().notNull(),
    statusDetail: text(),
    consentExpiresAt: timestamptz(),
    lastSyncAt: timestamptz(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('bank_connections', t),
    uniqueIndex('bank_connections_item_uq').on(t.workspaceId, t.provider, t.providerItemHash),
    index('bank_connections_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('bank_connections_provider_chk', sql`${t.provider} in ('pluggy', 'fake')`),
    check(
      'bank_connections_status_chk',
      sql`${t.status} in ('syncing', 'active', 'login_error', 'waiting_user_input', 'outdated', 'error')`,
    ),
    check('bank_connections_image_url_chk', sql`${t.institutionImageUrl} is null or ${t.institutionImageUrl} ~ '^https://'`),
  ],
);

/** Accounts/cards of a connection, and the local account/card each one feeds. */
export const bankConnectionAccounts = pgTable(
  'bank_connection_accounts',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    connectionId: uuid().notNull(),
    /** FieldCipher (`bank_connection_accounts.provider_account_id`). */
    providerAccountId: text().notNull(),
    providerAccountHash: text().notNull(),
    kind: text().$type<BankAccountKind>().notNull(),
    /** Local account type suggested for 'new' links (bank accounts). */
    accountType: text().$type<'checking' | 'savings'>(),
    name: text().notNull(),
    /** Masked (last digits only). */
    number: text(),
    balance: money(),
    creditLimit: money(),
    cardBrand: text().$type<CardBrand>(),
    closingDay: integer(),
    dueDay: integer(),
    linkedAccountId: uuid(),
    linkedCreditCardId: uuid(),
    syncFrom: calendarDate(),
    lastSyncAt: timestamptz(),
    /** Latest posted transaction date seen (the next sync re-reads a week before it). */
    cursor: text(),
    /** Created by a 'new' link: the first sync sets the initial balance to match the bank. */
    adjustInitialBalance: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('bank_connection_accounts', t),
    index('bank_connection_accounts_connection_idx').on(t.connectionId),
    uniqueIndex('bank_connection_accounts_provider_uq').on(t.workspaceId, t.connectionId, t.providerAccountHash),
    // One feed per local account/card (two feeds would import the same movements twice).
    uniqueIndex('bank_connection_accounts_linked_account_uq')
      .on(t.workspaceId, t.linkedAccountId)
      .where(sql`${t.linkedAccountId} is not null`),
    uniqueIndex('bank_connection_accounts_linked_card_uq')
      .on(t.workspaceId, t.linkedCreditCardId)
      .where(sql`${t.linkedCreditCardId} is not null`),
    check('bank_connection_accounts_kind_chk', sql`${t.kind} in ('bank', 'credit_card')`),
    check('bank_connection_accounts_account_type_chk', sql`${t.accountType} in ('checking', 'savings')`),
    check(
      'bank_connection_accounts_card_brand_chk',
      sql`${t.cardBrand} in ('visa', 'mastercard', 'elo', 'amex', 'hipercard', 'diners', 'other')`,
    ),
    check(
      'bank_connection_accounts_days_chk',
      sql`(${t.closingDay} is null or ${t.closingDay} between 1 and 31) and (${t.dueDay} is null or ${t.dueDay} between 1 and 31)`,
    ),
    check(
      'bank_connection_accounts_link_chk',
      sql`(${t.kind} = 'bank' or ${t.linkedAccountId} is null) and (${t.kind} = 'credit_card' or ${t.linkedCreditCardId} is null)`,
    ),
    foreignKey({
      name: 'bank_connection_accounts_connection_fk',
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [bankConnections.workspaceId, bankConnections.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'bank_connection_accounts_account_fk',
      columns: [t.workspaceId, t.linkedAccountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'bank_connection_accounts_credit_card_fk',
      columns: [t.workspaceId, t.linkedCreditCardId],
      foreignColumns: [creditCards.workspaceId, creditCards.id],
    }).onDelete('set null'),
  ],
);

/**
 * Open Finance rows the user removed (batch undone or transaction deleted): the next sync — which
 * re-reads a week of history — must not bring them back (migration 0006). Per destination
 * account/card; they go away with it.
 */
export const importTombstones = pgTable(
  'import_tombstones',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    accountId: uuid(),
    creditCardId: uuid(),
    externalId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('import_tombstones', t),
    uniqueIndex('import_tombstones_account_uq').on(t.workspaceId, t.accountId, t.externalId).where(sql`${t.accountId} is not null`),
    uniqueIndex('import_tombstones_card_uq').on(t.workspaceId, t.creditCardId, t.externalId).where(sql`${t.creditCardId} is not null`),
    check('import_tombstones_target_chk', sql`num_nonnulls(${t.accountId}, ${t.creditCardId}) = 1`),
    check('import_tombstones_external_id_chk', sql`length(${t.externalId}) between 1 and 200`),
    foreignKey({
      name: 'import_tombstones_account_fk',
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'import_tombstones_credit_card_fk',
      columns: [t.workspaceId, t.creditCardId],
      foreignColumns: [creditCards.workspaceId, creditCards.id],
    }).onDelete('cascade'),
  ],
);

// Global (no RLS) tables used without a workspace context: Open Finance webhooks arrive with only
// the provider's item id. They hold no personal data.

/** Platform-wide secrets (random keys wrapped by the key provider: KMS in production). */
export const platformKeys = pgTable(
  'platform_keys',
  {
    name: text().primaryKey(),
    /** `KeyProvider.encryptSecret` output. */
    wrappedKey: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [check('platform_keys_name_chk', sql`${t.name} ~ '^[a-z0-9_.:-]{1,64}$'`)],
);

/**
 * Webhook routing: HMAC (platform key) of `provider:itemId` → workspace and connection. Rows go away
 * with the connection (FK cascade), so revoking a connection stops its webhooks.
 */
export const openFinanceItems = pgTable(
  'open_finance_items',
  {
    itemHash: text().primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    connectionId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('open_finance_items_connection_uq').on(t.workspaceId, t.connectionId),
    foreignKey({
      name: 'open_finance_items_connection_fk',
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [bankConnections.workspaceId, bankConnections.id],
    }).onDelete('cascade'),
  ],
);

/** Webhook deliveries already received (idempotency by the provider's event id). */
export const openFinanceEvents = pgTable(
  'open_finance_events',
  {
    id: id(),
    provider: text().$type<OpenFinanceProvider>().notNull(),
    eventId: text().notNull(),
    eventType: text().notNull(),
    processedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('open_finance_events_provider_event_uq').on(t.provider, t.eventId),
    index('open_finance_events_created_idx').on(t.createdAt),
    check('open_finance_events_provider_chk', sql`${t.provider} in ('pluggy', 'fake')`),
    check(
      'open_finance_events_size_chk',
      sql`length(${t.eventId}) between 1 and 200 and length(${t.eventType}) between 1 and 100`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Tasks, phase 1 (migration 0011). Tenant tables like the financial ones (RLS, composite keys inside
// the workspace). Members are referenced through `workspace_members (workspace_id, user_id)`: a task can
// only be assigned to a member of its own workspace, and removing the member clears the assignment
// (ON DELETE SET NULL (assignee_id)) or removes what belongs to them (department membership, client
// responsibilities). Authorship (created/concluded/commented by) points to `users`
// with the name recorded at the time, so history survives the person leaving the workspace. Deleting
// the account (users row) clears those ids and, through the triggers of migration 0012
// (`tasks_forget_deleted_user`, `task_comments_forget_deleted_user`), replaces the recorded name with
// "Usuário excluído" (LGPD): the name does not outlive the account.
// ---------------------------------------------------------------------------

const memberFk = (name: string, columns: [AnyPgColumn, AnyPgColumn]) =>
  foreignKey({ name, columns, foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] });

export const taskDepartments = pgTable(
  'task_departments',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_departments', t),
    uniqueIndex('task_departments_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    check('task_departments_name_chk', sql`length(${t.name}) between 1 and 80`),
  ],
);

/** Department of each member (at most one). */
export const taskDepartmentMembers = pgTable(
  'task_department_members',
  {
    workspaceId: workspaceRef().notNull(),
    userId: uuid().notNull(),
    departmentId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index('task_department_members_department_idx').on(t.workspaceId, t.departmentId),
    memberFk('task_department_members_member_fk', [t.workspaceId, t.userId]).onDelete('cascade'),
    foreignKey({
      name: 'task_department_members_department_fk',
      columns: [t.workspaceId, t.departmentId],
      foreignColumns: [taskDepartments.workspaceId, taskDepartments.id],
    }),
  ],
);

export const taskCategories = pgTable(
  'task_categories',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    icon: text().$type<IconName>().notNull().default('tag'),
    color: text().notNull().default('#152B61'),
    /** Migration 0020: its tasks are rework (retrabalho) and weigh on the client's score (reports). */
    isRework: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_categories', t),
    uniqueIndex('task_categories_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    check('task_categories_color_chk', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    // Migration 0012: the contract's limit (taskCategoryInputSchema), like the department name.
    check('task_categories_name_chk', sql`length(${t.name}) between 1 and 60`),
  ],
);

/**
 * Shape of a field encrypted by FieldCipher (`v1.<iv>.<ct>`, base64url without padding: a 12-byte IV
 * is 16 characters; at least 1 byte of text plus the 16-byte tag is 23). Used by the CHECKs of the
 * encrypted task texts (migration 0013).
 */
const ENCRYPTED_TEXT_PATTERN = '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{23,}$';
/**
 * Ceiling of an encrypted task text: the contract allows 5000 UTF-16 code units, at most 15000 UTF-8
 * bytes, i.e. 20042 characters of ciphertext; 28000 also covers 5000 four-byte characters (26708).
 */
const ENCRYPTED_TEXT_MAX = 28000;

/** CHECK of an encrypted text column: the `v1.<iv>.<ct>` format (never clear text) and a ceiling. */
const encryptedCheck = (name: string, column: AnyPgColumn, max: number) =>
  check(name, sql`${column} ~ ${sql.raw(`'${ENCRYPTED_TEXT_PATTERN}'`)} and length(${column}) <= ${sql.raw(String(max))}`);

const MONTH_KEY_PATTERN = `'^[0-9]{4}-(0[1-9]|1[0-2])$'`;

// ---------------------------------------------------------------------------
// Tasks, phase 2 (migration 0014): recurring tasks and their occurrences (rows of `tasks`), processes
// and templates, the history of each task, attachments and personal notes. Same tenant pattern.
// ---------------------------------------------------------------------------

/**
 * Recurring task ("tarefa recorrente", Effy's ObligationDef). Its occurrences are rows of `tasks`
 * (one per client and period), generated idempotently (modules/tasks/generation.ts).
 */
export const recurringTasks = pgTable(
  'recurring_tasks',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    /** Encrypted with the workspace key (`v1.<iv>.<ct>`, modules/tasks/encrypted-text.ts). */
    description: text(),
    /** Required since migration 0024. */
    departmentId: uuid().notNull(),
    categoryId: uuid(),
    /**
     * Default responsible of every occurrence (required since migration 0024: the last resort, so no
     * occurrence is born without one). The FK still says SET NULL: removing a member hands their
     * recurring tasks to a replacement first (workspaces/service.ts); a slip fails on NOT NULL.
     */
    defaultAssigneeId: uuid().notNull(),
    /** `daily` only for tasks' recurrences (migration 0019). */
    period: text().$type<RecurrenceFrequency>().notNull().default('monthly'),
    /** Day of the month (1–31) or, weekly, the ISO weekday (1 = Monday); daily: 1 (unused). */
    dueDay: integer().notNull(),
    dueMonth: integer(),
    targetDaysBefore: integer().notNull().default(0),
    /** `skip` only for tasks' daily and weekly recurrences (migration 0019). */
    nonBusinessDayRule: text().$type<RecurrenceNonBusinessDayRule>().notNull().default('anticipate'),
    referenceOffset: integer().notNull().default(1),
    regimes: text().array().$type<TaxRegime[]>().notNull().default(sql`'{}'::text[]`),
    startCompetence: text().$type<MonthKey>().notNull(),
    endCompetence: text().$type<MonthKey>(),
    // Migration 0019: recurrence of any task ("tarefa com recorrência"), on the same engine.
    /** `registry` (the "Recorrentes" registry) or `task` (a task's recurrence: one client, or internal). Never changes. */
    origin: text().$type<RecurrenceOrigin>().notNull().default('registry'),
    /** Occurrences without a client (a task's internal recurrence): one per period. */
    internal: boolean().notNull().default(false),
    /** Every N days/weeks/months, counted from `start_date` (`interval` in the contract). */
    repeatInterval: integer().notNull().default(1),
    /** Weekly recurrence of a task: ISO weekdays, one occurrence each (period key = the date). */
    weekdays: integer().array().$type<number[]>(),
    /** First possible nominal date (tasks' recurrences) and anchor of `repeat_interval`. */
    startDate: calendarDate(),
    /** Last possible nominal date, inclusive (the chosen date, or computed from `occurrence_limit`). */
    endDate: calendarDate(),
    /** "Após N vezes" as chosen (the end date is computed from it). */
    occurrenceLimit: integer(),
    /** Priority and appointment time of the generated occurrences (tasks' recurrences). */
    priority: text().$type<TaskPriority>().notNull().default('medium'),
    startTime: text(),
    endTime: text(),
    /**
     * Key of the regime-group catalog item it was created from (`REGIME_GROUP_ITEMS`, migration 0018):
     * applying a group again finds it instead of creating a twin. Null for recurring tasks made by hand.
     */
    catalogKey: text(),
    /**
     * "Anexo obrigatório para concluir" (migration 0049): an occurrence goes to `done` only with at least
     * one attachment. Only the owner changes it (modules/tasks/recurring.ts).
     */
    requireAttachment: boolean().notNull().default(false),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('recurring_tasks', t),
    // Migration 0019: target of `tasks_recurring_origin_fk` (an occurrence carries its series' origin).
    unique('recurring_tasks_workspace_id_id_origin_uq').on(t.workspaceId, t.id, t.origin),
    uniqueIndex('recurring_tasks_catalog_key_uq').on(t.workspaceId, t.catalogKey).where(sql`${t.catalogKey} is not null`),
    check('recurring_tasks_catalog_key_chk', sql`${t.catalogKey} is null or ${t.catalogKey} ~ '^[a-z0-9_]{1,60}$'`),
    index('recurring_tasks_department_idx').on(t.workspaceId, t.departmentId),
    index('recurring_tasks_category_idx').on(t.workspaceId, t.categoryId),
    index('recurring_tasks_assignee_idx').on(t.workspaceId, t.defaultAssigneeId),
    index('recurring_tasks_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('recurring_tasks_name_chk', sql`length(${t.name}) between 1 and 200`),
    check('recurring_tasks_created_by_name_chk', sql`length(${t.createdByName}) between 1 and 120`),
    encryptedCheck('recurring_tasks_description_chk', t.description, ENCRYPTED_TEXT_MAX),
    check('recurring_tasks_period_chk', sql`${t.period} in ('daily', 'weekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual')`),
    check('recurring_tasks_rule_chk', sql`${t.nonBusinessDayRule} in ('anticipate', 'postpone', 'keep', 'skip')`),
    check(
      'recurring_tasks_schedule_chk',
      sql`(${t.period} = 'daily' and ${t.dueDay} = 1 and ${t.dueMonth} is null and ${t.targetDaysBefore} = 0 and ${t.referenceOffset} = 0 and ${t.startDate} is not null) or (${t.period} = 'weekly' and ${t.dueDay} between 1 and 7 and ${t.dueMonth} is null and ${t.targetDaysBefore} between 0 and 6 and ${t.referenceOffset} = 0) or (${t.period} = 'monthly' and ${t.dueDay} between 1 and 31 and ${t.dueMonth} is null) or (${t.period} in ('bimonthly', 'quarterly', 'semiannual', 'annual') and ${t.dueDay} between 1 and 31 and ${t.dueMonth} is not null and ${t.dueMonth} between 1 and 12)`,
    ),
    // Migration 0019: the rule of a task's recurrence ("a cada N", weekdays, skip, start/end, after N times).
    check(
      'recurring_tasks_recurrence_chk',
      sql`${t.repeatInterval} between 1 and 99 and (${t.repeatInterval} = 1 or (${t.period} in ('daily', 'weekly', 'monthly') and ${t.startDate} is not null)) and (${t.weekdays} is null or (${t.period} = 'weekly' and cardinality(${t.weekdays}) between 1 and 7 and ${t.weekdays} <@ array[1, 2, 3, 4, 5, 6, 7])) and (${t.nonBusinessDayRule} <> 'skip' or ${t.period} = 'daily' or (${t.period} = 'weekly' and ${t.weekdays} is not null)) and (${t.endDate} is null or (${t.startDate} is not null and ${t.endDate} >= ${t.startDate})) and (${t.occurrenceLimit} is null or (${t.occurrenceLimit} between 1 and 500 and ${t.endDate} is not null))`,
    ),
    // Registry rows have none of the task-only features; tasks' recurrences have no regimes and a start.
    check(
      'recurring_tasks_origin_chk',
      sql`(${t.origin} = 'registry' and not ${t.internal} and ${t.startDate} is null and ${t.endDate} is null and ${t.weekdays} is null and ${t.repeatInterval} = 1 and ${t.period} <> 'daily' and ${t.nonBusinessDayRule} <> 'skip') or (${t.origin} = 'task' and cardinality(${t.regimes}) = 0 and ${t.startDate} is not null)`,
    ),
    check('recurring_tasks_priority_chk', sql`${t.priority} in ('low', 'medium', 'high', 'urgent')`),
    check(
      'recurring_tasks_time_chk',
      sql`(${t.startTime} is null or ${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and (${t.endTime} is null or (${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.startTime} is not null and ${t.endTime} > ${t.startTime}))`,
    ),
    check('recurring_tasks_target_chk', sql`${t.targetDaysBefore} between 0 and 30`),
    check('recurring_tasks_reference_chk', sql`${t.referenceOffset} between 0 and 12`),
    check(
      'recurring_tasks_regimes_chk',
      sql`${t.regimes} <@ array['simples_nacional', 'mei', 'presumed_profit', 'real_profit', 'exempt', 'other']::text[] and cardinality(${t.regimes}) <= 6`,
    ),
    check(
      'recurring_tasks_competence_chk',
      sql`${t.startCompetence} ~ ${sql.raw(MONTH_KEY_PATTERN)} and (${t.endCompetence} is null or (${t.endCompetence} ~ ${sql.raw(MONTH_KEY_PATTERN)} and ${t.endCompetence} >= ${t.startCompetence}))`,
    ),
    foreignKey({
      name: 'recurring_tasks_department_fk',
      columns: [t.workspaceId, t.departmentId],
      foreignColumns: [taskDepartments.workspaceId, taskDepartments.id],
    }),
    foreignKey({
      name: 'recurring_tasks_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }).onDelete('set null'),
    memberFk('recurring_tasks_assignee_fk', [t.workspaceId, t.defaultAssigneeId]).onDelete('set null'),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    title: text().notNull(),
    /** Encrypted with the workspace key (`v1.<iv>.<ct>`, modules/tasks/encrypted-text.ts; migration 0013). */
    description: text(),
    /** null = internal task (no client). */
    clientId: uuid(),
    /**
     * Always 'client' (generated, migration 0012): third column of the foreign key to
     * `contacts (workspace_id, id, kind)`, so a task can never point to a supplier.
     */
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    /**
     * Required (migration 0024): the assignee's department (derived by the API), or the one chosen when
     * the assignee has none; for occurrences, the recurring task's.
     */
    departmentId: uuid().notNull(),
    categoryId: uuid(),
    /**
     * Required on open tasks (migration 0024, `tasks_open_assignee_chk`). A concluded/canceled task may
     * lose it when the member leaves (ON DELETE SET NULL: history and account deletion).
     */
    assigneeId: uuid(),
    priority: text().$type<TaskPriority>().notNull().default('medium'),
    /** Channel the client asked through (migration 0029); null = internal / not informed. */
    requestChannel: text().$type<TaskRequestChannel>(),
    status: text().$type<TaskStatus>().notNull().default('todo'),
    /** Open status before concluding/canceling: where "Reabrir" goes back to. */
    reopenStatus: text().$type<OpenTaskStatus>(),
    startDate: calendarDate(),
    dueDate: calendarDate(),
    /** Wall-clock "HH:MM" of an appointment on the due date (no time zone on purpose). */
    startTime: text(),
    endTime: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    /** Who concluded it and when (server-side, on the transition to `done`; cleared when leaving it). */
    completedAt: timestamptz(),
    completedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    completedByName: text(),
    /** Recurring occurrence (migration 0014): the recurring task, its period and deadlines. */
    recurringTaskId: uuid(),
    /** Month the (nominal) legal deadline falls in: the audit column. */
    competence: text().$type<MonthKey>(),
    /** The competence, or the Monday (`YYYY-MM-DD`) of a weekly occurrence: identity with the client. */
    periodKey: text(),
    referenceMonth: text().$type<MonthKey>(),
    /** Internal target ("meta"); the legal deadline is `due_date`. */
    targetDate: calendarDate(),
    /** Where the responsible of an occurrence came from ('manual' = only this competence). */
    assigneeSource: text().$type<AssigneeSource>(),
    /**
     * Origin of the occurrence's recurring task (migration 0019; null for non-occurrences): `registry`
     * occurrences are aggregated and audited, `task` ones are listed as tasks. Kept equal to the series'
     * by `tasks_recurring_origin_fk`.
     */
    occurrenceOrigin: text().$type<RecurrenceOrigin>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('tasks', t),
    // Migration 0014: one occurrence per recurring task, client and period (the generation's ON
    // CONFLICT target; standalone tasks have nulls there and never conflict).
    unique('tasks_occurrence_uq').on(t.workspaceId, t.recurringTaskId, t.clientId, t.periodKey),
    // Migration 0019: the same for internal occurrences (no client: NULLs never conflict above).
    uniqueIndex('tasks_internal_occurrence_uq')
      .on(t.workspaceId, t.recurringTaskId, t.periodKey)
      .where(sql`${t.recurringTaskId} is not null and ${t.clientId} is null`),
    index('tasks_recurring_idx').on(t.workspaceId, t.recurringTaskId, t.competence),
    index('tasks_competence_idx').on(t.workspaceId, t.competence).where(sql`${t.recurringTaskId} is not null`),
    // Migration 0016: the calendar aggregates occurrences by target date (a range per request).
    index('tasks_occurrence_target_idx').on(t.workspaceId, t.targetDate).where(sql`${t.recurringTaskId} is not null`),
    // Productivity of the report: conclusions in a period (migration 0018). Partial on a literal, so the
    // query must say `status = 'done'` literally (a parameter would not match the predicate).
    index('tasks_completed_idx').on(t.workspaceId, t.completedAt).where(sql`${t.status} = 'done'`),
    check(
      'tasks_occurrence_chk',
      sql`(${t.recurringTaskId} is null and ${t.competence} is null and ${t.periodKey} is null and ${t.referenceMonth} is null and ${t.targetDate} is null and ${t.assigneeSource} is null and ${t.occurrenceOrigin} is null) or (${t.recurringTaskId} is not null and ${t.occurrenceOrigin} in ('registry', 'task') and (${t.clientId} is not null or ${t.occurrenceOrigin} = 'task') and ${t.dueDate} is not null and ${t.targetDate} is not null and ${t.targetDate} <= ${t.dueDate} and ${t.competence} is not null and ${t.competence} ~ ${sql.raw(MONTH_KEY_PATTERN)} and ${t.referenceMonth} is not null and ${t.referenceMonth} ~ ${sql.raw(MONTH_KEY_PATTERN)} and ${t.periodKey} is not null and ${t.periodKey} ~ '^[0-9]{4}-(0[1-9]|1[0-2])(-[0-9]{2})?$' and (${t.assigneeSource} is null or ${t.assigneeSource} in ('manual', 'default')))`,
    ),
    index('tasks_due_idx').on(t.workspaceId, t.dueDate),
    index('tasks_assignee_idx').on(t.workspaceId, t.assigneeId),
    index('tasks_department_idx').on(t.workspaceId, t.departmentId),
    index('tasks_client_idx').on(t.workspaceId, t.clientId),
    index('tasks_category_idx').on(t.workspaceId, t.categoryId),
    index('tasks_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    index('tasks_completed_by_idx').on(t.completedBy).where(sql`${t.completedBy} is not null`),
    // Migration 0012: open tasks are a small, hot slice of a history that only grows. "Minhas", the
    // start page's `mine`, the assignee/client summaries and moving a member's open tasks read
    // (workspace, assignee); "Meu departamento" and the open totals read (workspace, department). The
    // predicate is spelled exactly like `OPEN_SQL` (modules/tasks/task-rows.ts), so the planner matches it.
    index('tasks_open_assignee_idx')
      .on(t.workspaceId, t.assigneeId, t.dueDate)
      .where(sql`${t.status} in ('todo', 'in_progress', 'waiting_client')`),
    index('tasks_open_department_idx')
      .on(t.workspaceId, t.departmentId, t.dueDate)
      .where(sql`${t.status} in ('todo', 'in_progress', 'waiting_client')`),
    check('tasks_title_chk', sql`length(${t.title}) between 1 and 200`),
    // Migration 0012: recorded names (copies of users.name, 80 in the contract; users has no CHECK, so
    // some slack: the copy must never stop a member from working).
    check(
      'tasks_people_names_chk',
      sql`length(${t.createdByName}) between 1 and 120 and length(${t.completedByName}) between 1 and 120`,
    ),
    // Migration 0013 (replaces 0012's 1–5000): the description is encrypted, so the database checks the
    // format (`v1.<iv>.<ct>`: never clear text) and bounds the ciphertext; the 5000-character limit is
    // the contract's (taskInputSchema.description). Empty text is stored as null.
    check('tasks_description_chk', sql`${t.description} ~ ${sql.raw(`'${ENCRYPTED_TEXT_PATTERN}'`)} and length(${t.description}) <= ${sql.raw(String(ENCRYPTED_TEXT_MAX))}`),
    check('tasks_status_chk', sql`${t.status} in ('todo', 'in_progress', 'waiting_client', 'done', 'canceled')`),
    check('tasks_reopen_status_chk', sql`${t.reopenStatus} in ('todo', 'in_progress', 'waiting_client')`),
    check('tasks_priority_chk', sql`${t.priority} in ('low', 'medium', 'high', 'urgent')`),
    check('tasks_request_channel_chk', sql`${t.requestChannel} in ('portal', 'whatsapp', 'email', 'phone', 'in_person', 'other')`),
    check(
      'tasks_time_chk',
      sql`(${t.startTime} is null or ${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and (${t.endTime} is null or (${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.startTime} is not null and ${t.endTime} > ${t.startTime})) and (${t.startTime} is null or ${t.dueDate} is not null)`,
    ),
    check('tasks_dates_chk', sql`${t.startDate} is null or ${t.dueDate} is null or ${t.startDate} <= ${t.dueDate}`),
    // Migration 0024: an open task always has a responsible (the owner's rule).
    check('tasks_open_assignee_chk', sql`${t.assigneeId} is not null or ${t.status} in ('done', 'canceled')`),
    check(
      'tasks_completion_chk',
      sql`(${t.status} = 'done') = (${t.completedAt} is not null) and (${t.completedAt} is null or ${t.completedByName} is not null)`,
    ),
    foreignKey({
      name: 'tasks_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }),
    foreignKey({
      name: 'tasks_department_fk',
      columns: [t.workspaceId, t.departmentId],
      foreignColumns: [taskDepartments.workspaceId, taskDepartments.id],
    }),
    foreignKey({
      name: 'tasks_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }).onDelete('set null'),
    memberFk('tasks_assignee_fk', [t.workspaceId, t.assigneeId]).onDelete('set null'),
    foreignKey({
      name: 'tasks_recurring_fk',
      columns: [t.workspaceId, t.recurringTaskId],
      foreignColumns: [recurringTasks.workspaceId, recurringTasks.id],
    }),
    foreignKey({
      name: 'tasks_recurring_origin_fk',
      columns: [t.workspaceId, t.recurringTaskId, t.occurrenceOrigin],
      foreignColumns: [recurringTasks.workspaceId, recurringTasks.id, recurringTasks.origin],
    }),
  ],
);

export const taskSubtasks = pgTable(
  'task_subtasks',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    title: text().notNull(),
    done: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_subtasks', t),
    index('task_subtasks_task_idx').on(t.workspaceId, t.taskId),
    check('task_subtasks_title_chk', sql`length(${t.title}) between 1 and 200`),
    foreignKey({ name: 'task_subtasks_task_fk', columns: [t.workspaceId, t.taskId], foreignColumns: [tasks.workspaceId, tasks.id] }).onDelete(
      'cascade',
    ),
  ],
);

export const taskComments = pgTable(
  'task_comments',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    authorName: text().notNull(),
    /** Encrypted with the workspace key (`v1.<iv>.<ct>`, modules/tasks/encrypted-text.ts; migration 0013). */
    text: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('task_comments', t),
    index('task_comments_task_idx').on(t.workspaceId, t.taskId, t.createdAt),
    index('task_comments_author_idx').on(t.authorId).where(sql`${t.authorId} is not null`),
    // Migration 0012: recent activity (`GET /tasks/activity`, last 5 days) without reading every comment.
    index('task_comments_recent_idx').on(t.workspaceId, t.createdAt),
    // Migration 0013 (replaces 1–5000): encrypted, like tasks_description_chk.
    check('task_comments_text_chk', sql`${t.text} ~ ${sql.raw(`'${ENCRYPTED_TEXT_PATTERN}'`)} and length(${t.text}) <= ${sql.raw(String(ENCRYPTED_TEXT_MAX))}`),
    // Migration 0012: recorded name of the author (see tasks_people_names_chk).
    check('task_comments_author_name_chk', sql`length(${t.authorName}) between 1 and 120`),
    foreignKey({ name: 'task_comments_task_fk', columns: [t.workspaceId, t.taskId], foreignColumns: [tasks.workspaceId, tasks.id] }).onDelete(
      'cascade',
    ),
  ],
);

/**
 * Generation version of a workspace (migration 0018): bumped by database triggers whenever something
 * that decides which occurrences exist changes — a recurring task or its clients, a client's kind,
 * regime, contract start, status or inactivation date. Read before the data it guards.
 */
export const taskGenerationState = pgTable('task_generation_state', {
  workspaceId: workspaceRef().notNull().primaryKey(),
  version: bigint({ mode: 'number' }).notNull().default(0),
  updatedAt: updatedAt(),
});

/**
 * "These occurrences were generated" (migration 0018): per recurring task and competence, with the
 * generation version (and the rules version of the code) it was computed with. `ensureOccurrences`
 * skips the pairs whose mark is current, so a read does not regenerate the window every time.
 */
export const taskGenerationMarks = pgTable(
  'task_generation_marks',
  {
    workspaceId: workspaceRef().notNull(),
    recurringTaskId: uuid().notNull(),
    competence: text().$type<MonthKey>().notNull(),
    version: bigint({ mode: 'number' }).notNull(),
    rules: integer().notNull(),
    generatedAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'task_generation_marks_pk', columns: [t.workspaceId, t.recurringTaskId, t.competence] }),
    foreignKey({
      name: 'task_generation_marks_recurring_fk',
      columns: [t.workspaceId, t.recurringTaskId],
      foreignColumns: [recurringTasks.workspaceId, recurringTasks.id],
    }).onDelete('cascade'),
    check('task_generation_marks_competence_chk', sql`${t.competence} ~ ${sql.raw(MONTH_KEY_PATTERN)}`),
  ],
);

/** Clients chosen by hand for a recurring task (`include`) and the exceptions of its regimes (`exclude`). */
export const recurringTaskClients = pgTable(
  'recurring_task_clients',
  {
    workspaceId: workspaceRef().notNull(),
    recurringTaskId: uuid().notNull(),
    clientId: uuid().notNull(),
    /** Always 'client' (generated): the foreign key only accepts clients. */
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    mode: text().$type<'include' | 'exclude'>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'recurring_task_clients_pk', columns: [t.workspaceId, t.recurringTaskId, t.clientId] }),
    index('recurring_task_clients_client_idx').on(t.workspaceId, t.clientId),
    check('recurring_task_clients_mode_chk', sql`${t.mode} in ('include', 'exclude')`),
    foreignKey({
      name: 'recurring_task_clients_task_fk',
      columns: [t.workspaceId, t.recurringTaskId],
      foreignColumns: [recurringTasks.workspaceId, recurringTasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'recurring_task_clients_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * Catalog items an office removed from a regime's group (migration 0023): listed apart, not counted as
 * missing and never recreated by "Aplicar grupo"; restoring deletes the row.
 */
export const regimeGroupExclusions = pgTable(
  'regime_group_exclusions',
  {
    workspaceId: workspaceRef().notNull(),
    regime: text().$type<RegimeGroupRegime>().notNull(),
    catalogKey: text().notNull(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'regime_group_exclusions_pk', columns: [t.workspaceId, t.regime, t.catalogKey] }),
    check('regime_group_exclusions_regime_chk', sql`${t.regime} in ('simples_nacional', 'mei', 'presumed_profit', 'real_profit')`),
    check('regime_group_exclusions_catalog_key_chk', sql`${t.catalogKey} ~ '^[a-z0-9_]{1,60}$'`),
    index('regime_group_exclusions_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
  ],
);

/** Template of a process ("modelo de processo"): relative deadlines, no client. */
export const taskFlowTemplates = pgTable(
  'task_flow_templates',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    title: text().notNull(),
    /** Encrypted with the workspace key. */
    description: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_flow_templates', t),
    index('task_flow_templates_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('task_flow_templates_title_chk', sql`length(${t.title}) between 1 and 200`),
    check('task_flow_templates_created_by_name_chk', sql`length(${t.createdByName}) between 1 and 120`),
    encryptedCheck('task_flow_templates_description_chk', t.description, ENCRYPTED_TEXT_MAX),
  ],
);

export const taskFlowTemplateSteps = pgTable(
  'task_flow_template_steps',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    templateId: uuid().notNull(),
    position: integer().notNull(),
    title: text().notNull(),
    /** Encrypted with the workspace key. */
    description: text(),
    departmentId: uuid(),
    categoryId: uuid(),
    assigneeId: uuid(),
    priority: text().$type<TaskPriority>().notNull().default('medium'),
    relativeDays: integer().notNull().default(0),
  },
  (t) => [
    tenantUnique('task_flow_template_steps', t),
    unique('task_flow_template_steps_position_uq').on(t.workspaceId, t.templateId, t.position),
    index('task_flow_template_steps_department_idx').on(t.workspaceId, t.departmentId),
    index('task_flow_template_steps_category_idx').on(t.workspaceId, t.categoryId),
    index('task_flow_template_steps_assignee_idx').on(t.workspaceId, t.assigneeId),
    check('task_flow_template_steps_title_chk', sql`length(${t.title}) between 1 and 200`),
    check('task_flow_template_steps_position_chk', sql`${t.position} between 1 and 30`),
    check('task_flow_template_steps_days_chk', sql`${t.relativeDays} between 0 and 365`),
    check('task_flow_template_steps_priority_chk', sql`${t.priority} in ('low', 'medium', 'high', 'urgent')`),
    encryptedCheck('task_flow_template_steps_description_chk', t.description, ENCRYPTED_TEXT_MAX),
    foreignKey({
      name: 'task_flow_template_steps_template_fk',
      columns: [t.workspaceId, t.templateId],
      foreignColumns: [taskFlowTemplates.workspaceId, taskFlowTemplates.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'task_flow_template_steps_department_fk',
      columns: [t.workspaceId, t.departmentId],
      foreignColumns: [taskDepartments.workspaceId, taskDepartments.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'task_flow_template_steps_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }).onDelete('set null'),
    memberFk('task_flow_template_steps_assignee_fk', [t.workspaceId, t.assigneeId]).onDelete('set null'),
  ],
);

/** A process ("processo", Effy's TaskFlow): only the active step is a real task. */
export const taskFlows = pgTable(
  'task_flows',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    title: text().notNull(),
    clientId: uuid(),
    /** Always 'client' (generated): the foreign key only accepts clients. */
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    templateId: uuid(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_flows', t),
    index('task_flows_client_idx').on(t.workspaceId, t.clientId),
    index('task_flows_template_idx').on(t.workspaceId, t.templateId),
    index('task_flows_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('task_flows_title_chk', sql`length(${t.title}) between 1 and 200`),
    check('task_flows_created_by_name_chk', sql`length(${t.createdByName}) between 1 and 120`),
    foreignKey({
      name: 'task_flows_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }),
    foreignKey({
      name: 'task_flows_template_fk',
      columns: [t.workspaceId, t.templateId],
      foreignColumns: [taskFlowTemplates.workspaceId, taskFlowTemplates.id],
    }).onDelete('set null'),
  ],
);

export const taskFlowSteps = pgTable(
  'task_flow_steps',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    flowId: uuid().notNull(),
    position: integer().notNull(),
    title: text().notNull(),
    /** Encrypted with the workspace key. */
    description: text(),
    clientId: uuid(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    departmentId: uuid(),
    categoryId: uuid(),
    assigneeId: uuid(),
    priority: text().$type<TaskPriority>().notNull().default('medium'),
    /** Absolute deadline (built by hand) or, once activated, the computed one. */
    dueDate: calendarDate(),
    relativeDays: integer(),
    /** The task created when the step was activated (once). */
    taskId: uuid(),
    activatedAt: timestamptz(),
    /** When its task was first concluded: recorded once (the base of the next step's deadline). */
    completedAt: timestamptz(),
  },
  (t) => [
    tenantUnique('task_flow_steps', t),
    unique('task_flow_steps_position_uq').on(t.workspaceId, t.flowId, t.position),
    unique('task_flow_steps_task_uq').on(t.workspaceId, t.taskId),
    index('task_flow_steps_client_idx').on(t.workspaceId, t.clientId),
    index('task_flow_steps_department_idx').on(t.workspaceId, t.departmentId),
    index('task_flow_steps_category_idx').on(t.workspaceId, t.categoryId),
    index('task_flow_steps_assignee_idx').on(t.workspaceId, t.assigneeId),
    check('task_flow_steps_title_chk', sql`length(${t.title}) between 1 and 200`),
    check('task_flow_steps_position_chk', sql`${t.position} between 1 and 30`),
    check('task_flow_steps_days_chk', sql`${t.relativeDays} is null or ${t.relativeDays} between 0 and 365`),
    check('task_flow_steps_priority_chk', sql`${t.priority} in ('low', 'medium', 'high', 'urgent')`),
    check('task_flow_steps_activation_chk', sql`(${t.taskId} is null or ${t.activatedAt} is not null) and (${t.completedAt} is null or ${t.activatedAt} is not null)`),
    encryptedCheck('task_flow_steps_description_chk', t.description, ENCRYPTED_TEXT_MAX),
    foreignKey({
      name: 'task_flow_steps_flow_fk',
      columns: [t.workspaceId, t.flowId],
      foreignColumns: [taskFlows.workspaceId, taskFlows.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'task_flow_steps_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }),
    foreignKey({
      name: 'task_flow_steps_department_fk',
      columns: [t.workspaceId, t.departmentId],
      foreignColumns: [taskDepartments.workspaceId, taskDepartments.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'task_flow_steps_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }).onDelete('set null'),
    memberFk('task_flow_steps_assignee_fk', [t.workspaceId, t.assigneeId]).onDelete('set null'),
    foreignKey({
      name: 'task_flow_steps_task_fk',
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete('set null'),
  ],
);

/**
 * History of a task ("linha do tempo"), written by the services. `data` holds only structured,
 * non-sensitive facts (field names, statuses, member ids and names as recorded); free text (a reopening
 * reason, a file name) goes encrypted in `note`.
 */
export const taskEvents = pgTable(
  'task_events',
  {
    id: id(),
    /** Order of the entries (several are written in the same instant, e.g. "created" + "flow_step"). */
    seq: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    kind: text().$type<TaskEventKind>().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Name of the actor at the time; null = the system. */
    actorName: text(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** Encrypted with the workspace key. */
    note: text(),
    /**
     * Migration 0016 (LGPD): ids of `data.fromAssignee`/`data.toAssignee`, filled by a trigger from `data`
     * (the API writes only `data`). Deleting the account clears them and a trigger replaces that side of
     * `data` with "Usuário excluído".
     */
    fromAssigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    toAssigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('task_events', t),
    index('task_events_task_idx').on(t.workspaceId, t.taskId, t.seq),
    index('task_events_actor_idx').on(t.actorId).where(sql`${t.actorId} is not null`),
    index('task_events_from_assignee_idx').on(t.fromAssigneeId).where(sql`${t.fromAssigneeId} is not null`),
    index('task_events_to_assignee_idx').on(t.toAssigneeId).where(sql`${t.toAssigneeId} is not null`),
    check(
      'task_events_kind_chk',
      sql`${t.kind} in ('created', 'updated', 'assigned', 'status', 'reopened', 'commented', 'comment_removed', 'attachment_added', 'attachment_removed', 'flow_step')`,
    ),
    check('task_events_actor_name_chk', sql`length(${t.actorName}) between 1 and 120`),
    check('task_events_data_chk', sql`jsonb_typeof(${t.data}) = 'object' and length(${t.data}::text) <= 4000`),
    encryptedCheck('task_events_note_chk', t.note, ENCRYPTED_TEXT_MAX),
    foreignKey({
      name: 'task_events_task_fk',
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete('cascade'),
  ],
);

/** Binary column (bytea): postgres-js returns a Buffer, PGlite a Uint8Array — both are Uint8Array. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => 'bytea' });

/**
 * Attachment of a task, stored in the database (no file storage to run): the content encrypted with
 * the workspace key (AES-256-GCM: 12-byte IV + ciphertext + 16-byte tag, AAD bound to the workspace,
 * the table and the attachment id), the name encrypted like any free text.
 */
export const taskAttachments = pgTable(
  'task_attachments',
  {
    id: uuid().primaryKey(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    /** Encrypted with the workspace key. */
    fileName: text().notNull(),
    contentType: text().$type<TaskAttachmentType>().notNull(),
    sizeBytes: integer().notNull(),
    content: bytea().notNull(),
    uploadedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    uploadedByName: text().notNull(),
    /** Copy in the office's Google Drive (migration 0035): its file id once uploaded. */
    driveFileId: text(),
    driveSyncedAt: timestamptz(),
    /** Failed uploads so far (retried by the daily job up to a limit) and the last reason. */
    driveAttempts: integer().notNull().default(0),
    driveError: text(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('task_attachments', t),
    index('task_attachments_drive_pending_idx').on(t.workspaceId, t.createdAt).where(sql`${t.driveFileId} is null`),
    check('task_attachments_drive_chk', sql`length(${t.driveFileId}) <= 200 and length(${t.driveError}) <= 300 and ${t.driveAttempts} between 0 and 100`),
    index('task_attachments_task_idx').on(t.workspaceId, t.taskId, t.createdAt),
    index('task_attachments_uploaded_by_idx').on(t.uploadedBy).where(sql`${t.uploadedBy} is not null`),
    encryptedCheck('task_attachments_file_name_chk', t.fileName, 2000),
    check(
      'task_attachments_type_chk',
      sql`${t.contentType} in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/xml', 'text/plain', 'text/csv', 'application/zip')`,
    ),
    check('task_attachments_size_chk', sql`${t.sizeBytes} between 1 and 10485760 and octet_length(${t.content}) = ${t.sizeBytes} + 28`),
    check('task_attachments_uploaded_by_name_chk', sql`length(${t.uploadedByName}) between 1 and 120`),
    foreignKey({
      name: 'task_attachments_task_fk',
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete('cascade'),
  ],
);

/** Personal note ("Minhas anotações", Effy's UserNote): private to its author, title and text encrypted. */
export const taskNotes = pgTable(
  'task_notes',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    userId: uuid().notNull(),
    /** Encrypted with the workspace key. */
    title: text().notNull(),
    /** Encrypted with the workspace key. */
    content: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('task_notes', t),
    index('task_notes_user_idx').on(t.workspaceId, t.userId, t.updatedAt),
    encryptedCheck('task_notes_title_chk', t.title, 2000),
    // 20000 UTF-16 units are at most 60000 UTF-8 bytes: ~80 thousand characters of ciphertext.
    encryptedCheck('task_notes_content_chk', t.content, 81000),
    memberFk('task_notes_member_fk', [t.workspaceId, t.userId]).onDelete('cascade'),
  ],
);

// ---------------------------------------------------------------------------
// Phase 3 (migration 0015): clients' documents, unions and collective agreements, the office, profile
// photos. Same tenant pattern as 0004–0014 (photos are identity data, outside RLS).
// ---------------------------------------------------------------------------

/** Document with expiry date of a client (Effy's CompanyReport); the note encrypted like free text. */
export const clientDocuments = pgTable(
  'client_documents',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    /** Always 'client' (generated): the foreign key only accepts clients. */
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    kind: text().$type<ClientDocumentKind>().notNull(),
    /** Name of an "Outro…" document (null for the catalog kinds). */
    customName: text(),
    expiresAt: calendarDate(),
    /** Encrypted with the workspace key. */
    note: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedByName: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('client_documents', t),
    index('client_documents_client_idx').on(t.workspaceId, t.clientId),
    index('client_documents_expires_idx').on(t.workspaceId, t.expiresAt).where(sql`${t.expiresAt} is not null`),
    index('client_documents_updated_by_idx').on(t.updatedBy).where(sql`${t.updatedBy} is not null`),
    check(
      'client_documents_kind_chk',
      sql`${t.kind} in ('digital_certificate', 'ecac_power_of_attorney', 'cnd_federal', 'cnd_state', 'cnd_municipal', 'crf_fgts', 'cndt', 'operating_license', 'sanitary_license', 'fire_certificate', 'environmental_license', 'pcmso', 'pgr', 'ltcat', 'professional_registration', 'other')`,
    ),
    check(
      'client_documents_name_chk',
      sql`(${t.kind} = 'other') = (${t.customName} is not null) and length(${t.customName}) between 1 and 80`,
    ),
    encryptedCheck('client_documents_note_chk', t.note, 2000),
    check('client_documents_updated_by_name_chk', sql`length(${t.updatedByName}) between 1 and 120`),
    foreignKey({
      name: 'client_documents_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * Union (sindicato, Effy's Union): public data of the entity in clear (searchable); the responsible
 * person's contact and the notes encrypted. The base month (1–12) renews the agreement every year.
 */
export const unions = pgTable(
  'unions',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    /** CNPJ, digits (public, unique in the workspace). */
    document: text().notNull(),
    acronym: text(),
    category: text(),
    territory: text(),
    zipCode: text(),
    street: text(),
    number: text(),
    complement: text(),
    district: text(),
    city: text(),
    state: text(),
    phone: text(),
    email: text(),
    website: text(),
    /** Encrypted. */
    responsibleName: text(),
    responsibleRole: text(),
    /** Encrypted. */
    responsibleEmail: text(),
    /** Encrypted. */
    responsiblePhone: text(),
    baseMonth: integer(),
    /** Encrypted. */
    notes: text(),
    active: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('unions', t),
    uniqueIndex('unions_document_uq').on(t.workspaceId, t.document),
    index('unions_name_idx').on(t.workspaceId, t.active, t.name),
    check('unions_name_chk', sql`length(${t.name}) between 1 and 200`),
    check('unions_document_chk', sql`${t.document} ~ '^[0-9]{14}$'`),
    check('unions_base_month_chk', sql`${t.baseMonth} between 1 and 12`),
    check(
      'unions_lengths_chk',
      sql`length(${t.acronym}) <= 30 and length(${t.category}) <= 120 and length(${t.territory}) <= 300 and length(${t.responsibleRole}) <= 120 and length(${t.website}) <= 300`,
    ),
    check('unions_state_chk', sql`${t.state} ~ '^[A-Z]{2}$'`),
    encryptedCheck('unions_responsible_name_chk', t.responsibleName, 2000),
    encryptedCheck('unions_responsible_email_chk', t.responsibleEmail, 2000),
    encryptedCheck('unions_responsible_phone_chk', t.responsiblePhone, 2000),
    encryptedCheck('unions_notes_chk', t.notes, 28000),
  ],
);

/** One collective agreement cycle per year ("Convenção Coletiva 2026/2027"), marked as published. */
export const unionConventions = pgTable(
  'union_conventions',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    unionId: uuid().notNull(),
    year: integer().notNull(),
    published: boolean().notNull().default(false),
    publishedAt: timestamptz(),
    publishedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    publishedByName: text(),
    /** Encrypted. */
    note: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('union_conventions', t),
    uniqueIndex('union_conventions_year_uq').on(t.workspaceId, t.unionId, t.year),
    index('union_conventions_published_by_idx').on(t.publishedBy).where(sql`${t.publishedBy} is not null`),
    check('union_conventions_year_chk', sql`${t.year} between 2000 and 2100`),
    check(
      'union_conventions_published_chk',
      sql`${t.published} = (${t.publishedAt} is not null) and (${t.publishedByName} is null or length(${t.publishedByName}) between 1 and 120) and (${t.published} or ${t.publishedByName} is null)`,
    ),
    encryptedCheck('union_conventions_note_chk', t.note, 4000),
    foreignKey({
      name: 'union_conventions_union_fk',
      columns: [t.workspaceId, t.unionId],
      foreignColumns: [unions.workspaceId, unions.id],
    }).onDelete('cascade'),
  ],
);

/** Clients whose employees follow the union's agreement (N:N). */
export const unionClients = pgTable(
  'union_clients',
  {
    workspaceId: workspaceRef().notNull(),
    unionId: uuid().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'union_clients_pk', columns: [t.workspaceId, t.unionId, t.clientId] }),
    index('union_clients_client_idx').on(t.workspaceId, t.clientId),
    foreignKey({
      name: 'union_clients_union_fk',
      columns: [t.workspaceId, t.unionId],
      foreignColumns: [unions.workspaceId, unions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'union_clients_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * Groups of companies (migration 0045, owner 14/12/2026): a name and its clients. Recurring tasks target
 * them like tax regimes (`recurringTaskGroups`), resolved at every generation.
 */
export const clientGroups = pgTable(
  'client_groups',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    name: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [tenantUnique('client_groups', t), uniqueIndex('client_groups_name_uq').on(t.workspaceId, sql`lower(${t.name})`)],
);

export const clientGroupMembers = pgTable(
  'client_group_members',
  {
    workspaceId: workspaceRef().notNull(),
    groupId: uuid().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'client_group_members_pk', columns: [t.workspaceId, t.groupId, t.clientId] }),
    index('client_group_members_client_idx').on(t.workspaceId, t.clientId),
    foreignKey({
      name: 'client_group_members_group_fk',
      columns: [t.workspaceId, t.groupId],
      foreignColumns: [clientGroups.workspaceId, clientGroups.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'client_group_members_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

export const recurringTaskGroups = pgTable(
  'recurring_task_groups',
  {
    workspaceId: workspaceRef().notNull(),
    recurringTaskId: uuid().notNull(),
    groupId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'recurring_task_groups_pk', columns: [t.workspaceId, t.recurringTaskId, t.groupId] }),
    index('recurring_task_groups_group_idx').on(t.workspaceId, t.groupId),
    foreignKey({
      name: 'recurring_task_groups_task_fk',
      columns: [t.workspaceId, t.recurringTaskId],
      foreignColumns: [recurringTasks.workspaceId, recurringTasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'recurring_task_groups_group_fk',
      columns: [t.workspaceId, t.groupId],
      foreignColumns: [clientGroups.workspaceId, clientGroups.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Boletos Bradesco em lote (migration 0046, CNAB 400). `billing_settings`: the office's collection
 * agreement, one row per workspace (`next_*` counters advance with each remessa).
 */
export const billingSettings = pgTable(
  'billing_settings',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    agency: text().notNull(),
    agencyDv: text(),
    account: text().notNull(),
    accountDv: text().notNull(),
    carteira: text().notNull().default('09'),
    companyCode: text().notNull(),
    issuer: text().$type<'company' | 'bank'>().notNull().default('company'),
    accountId: uuid().notNull(),
    nextNossoNumero: bigint({ mode: 'number' }).notNull().default(1),
    nextRemessaSeq: integer().notNull().default(1),
    fineBps: integer().notNull().default(200),
    interestMonthlyBps: integer().notNull().default(100),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('billing_settings', t),
    unique('billing_settings_workspace_uq').on(t.workspaceId),
    foreignKey({
      name: 'billing_settings_account_fk',
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [accounts.workspaceId, accounts.id],
    }).onDelete('restrict'),
    // Agency, account, DVs and convênio are FieldCipher ciphertext (0048, audit 15/12/2026 M1; formats checked by
    // the API). NOT VALID: rows saved before stay in clear until their next write (boletos/settings.ts).
    check(
      'billing_settings_bank_fields_chk',
      sql`${t.agency} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)} and (${t.agencyDv} is null or ${t.agencyDv} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)}) and ${t.account} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)} and ${t.accountDv} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)} and ${t.companyCode} ~ ${sql.raw(`'${ENCRYPTED_FIELD_PATTERN}'`)}`,
    ),
    check('billing_settings_carteira_chk', sql`${t.carteira} ~ '^[0-9]{2}$'`),
    check('billing_settings_issuer_chk', sql`${t.issuer} in ('company', 'bank')`),
    check('billing_settings_nosso_numero_chk', sql`${t.nextNossoNumero} between 1 and 99999999999`),
    check('billing_settings_remessa_seq_chk', sql`${t.nextRemessaSeq} >= 1`),
    check('billing_settings_fine_chk', sql`${t.fineBps} between 0 and 2000`),
    check('billing_settings_interest_chk', sql`${t.interestMonthlyBps} between 0 and 1000`),
  ],
);

/** Remessa and retorno files of the collection (the CNAB text itself lives in `content`). */
export const boletoFiles = pgTable(
  'boleto_files',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    kind: text().$type<'remessa' | 'retorno'>().notNull(),
    name: text().notNull(),
    sequence: integer(),
    content: text().notNull(),
    sha256: text().notNull(),
    summary: jsonb().$type<Record<string, unknown>>(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('boleto_files', t),
    unique('boleto_files_sha256_uq').on(t.workspaceId, t.kind, t.sha256),
    index('boleto_files_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('boleto_files_kind_chk', sql`${t.kind} in ('remessa', 'retorno')`),
  ],
);

export const boletos = pgTable(
  'boletos',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    nossoNumero: bigint({ mode: 'number' }).notNull(),
    dueDate: calendarDate().notNull(),
    amount: money().notNull(),
    discount: money().notNull().default(0),
    status: text().$type<BoletoStatus>().notNull(),
    remessaId: uuid(),
    /** Baixa asked (pending until a remessa carries the occurrence 02: `cancelSentFileId`). Each new request clears the file. */
    cancelRequestedAt: timestamptz(),
    cancelSentFileId: uuid(),
    reasons: text().array(),
    paidAt: calendarDate(),
    paidAmount: money(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('boletos', t),
    unique('boletos_nosso_numero_uq').on(t.workspaceId, t.nossoNumero),
    index('boletos_client_idx').on(t.workspaceId, t.clientId),
    index('boletos_remessa_idx').on(t.workspaceId, t.remessaId),
    foreignKey({
      name: 'boletos_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('restrict'),
    foreignKey({
      name: 'boletos_remessa_fk',
      columns: [t.workspaceId, t.remessaId],
      foreignColumns: [boletoFiles.workspaceId, boletoFiles.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'boletos_cancel_file_fk',
      columns: [t.workspaceId, t.cancelSentFileId],
      foreignColumns: [boletoFiles.workspaceId, boletoFiles.id],
    }).onDelete('restrict'),
    check('boletos_amount_chk', sql`${t.amount} > 0`),
    check('boletos_discount_chk', sql`${t.discount} >= 0`),
    check(
      'boletos_status_chk',
      sql`${t.status} in ('sent', 'registered', 'rejected', 'paid', 'paid_divergent', 'cancel_requested', 'canceled')`,
    ),
  ],
);

/** The receivables a boleto charges; `active` goes false when the boleto is rejected/canceled (frees them). */
export const boletoItems = pgTable(
  'boleto_items',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    boletoId: uuid().notNull(),
    /** Null once the transaction is deleted after the baixa (migration: ON DELETE SET NULL (transaction_id)); the line keeps description and amount. */
    transactionId: uuid(),
    amount: money().notNull(),
    description: text().notNull(),
    active: boolean().notNull().default(true),
  },
  (t) => [
    index('boleto_items_boleto_idx').on(t.workspaceId, t.boletoId),
    uniqueIndex('boleto_items_active_tx_uq')
      .on(t.workspaceId, t.transactionId)
      .where(sql`${t.active}`),
    foreignKey({
      name: 'boleto_items_boleto_fk',
      columns: [t.workspaceId, t.boletoId],
      foreignColumns: [boletos.workspaceId, boletos.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'boleto_items_transaction_fk',
      columns: [t.workspaceId, t.transactionId],
      foreignColumns: [transactions.workspaceId, transactions.id],
      // Written by hand in 0046 as ON DELETE SET NULL ("transaction_id") (only the column, never workspace_id).
    }).onDelete('set null'),
    check('boleto_items_amount_chk', sql`${t.amount} > 0`),
  ],
);

/**
 * The office that runs the workspace (Effy's Office): one row per workspace. The responsible's CPF,
 * e-mail and phone and the Pix key are encrypted; logo and watermark are images checked by signature.
 * `contract_blocks` null = the factory template; `contract_watermark` null = the factory watermark.
 */
export const offices = pgTable(
  'offices',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    document: text(),
    legalName: text(),
    tradeName: text(),
    stateRegistration: text(),
    municipalRegistration: text(),
    zipCode: text(),
    street: text(),
    number: text(),
    complement: text(),
    district: text(),
    city: text(),
    state: text(),
    phone: text(),
    email: text(),
    website: text(),
    instagram: text(),
    responsibleName: text(),
    /** Encrypted. */
    responsibleDocument: text(),
    /** Encrypted. */
    responsibleEmail: text(),
    /** Encrypted. */
    responsiblePhone: text(),
    pixKeyType: text().$type<PixKeyType>(),
    /** Encrypted. */
    pixKey: text(),
    logo: bytea(),
    logoType: text().$type<OfficeImageContentType>(),
    contractBlocks: jsonb().$type<ContractBlock[]>(),
    contractWatermark: bytea(),
    contractWatermarkType: text().$type<OfficeImageContentType>(),
    contractWatermarkEnabled: boolean().notNull().default(true),
    contractUpdatedAt: timestamptz(),
    contractUpdatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    contractUpdatedByName: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedByName: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('offices', t),
    uniqueIndex('offices_workspace_uq').on(t.workspaceId),
    index('offices_updated_by_idx').on(t.updatedBy).where(sql`${t.updatedBy} is not null`),
    index('offices_contract_updated_by_idx').on(t.contractUpdatedBy).where(sql`${t.contractUpdatedBy} is not null`),
    check('offices_document_chk', sql`${t.document} ~ '^[0-9]{14}$'`),
    check('offices_names_chk', sql`length(${t.legalName}) between 1 and 200 and length(${t.tradeName}) <= 200 and length(${t.responsibleName}) <= 200`),
    check('offices_state_chk', sql`${t.state} ~ '^[A-Z]{2}$'`),
    check('offices_instagram_chk', sql`${t.instagram} ~ '^[A-Za-z0-9._]{1,30}$'`),
    check('offices_pix_chk', sql`${t.pixKeyType} in ('cnpj', 'cpf', 'email', 'phone', 'random') and (${t.pixKey} is null) = (${t.pixKeyType} is null)`),
    encryptedCheck('offices_responsible_document_chk', t.responsibleDocument, 2000),
    encryptedCheck('offices_responsible_email_chk', t.responsibleEmail, 2000),
    encryptedCheck('offices_responsible_phone_chk', t.responsiblePhone, 2000),
    encryptedCheck('offices_pix_key_chk', t.pixKey, 2000),
    check(
      'offices_logo_chk',
      sql`(${t.logo} is null) = (${t.logoType} is null) and ${t.logoType} in ('image/png', 'image/jpeg', 'image/webp') and octet_length(${t.logo}) between 1 and 512000`,
    ),
    check(
      'offices_watermark_chk',
      sql`(${t.contractWatermark} is null) = (${t.contractWatermarkType} is null) and ${t.contractWatermarkType} in ('image/png', 'image/jpeg', 'image/webp') and octet_length(${t.contractWatermark}) between 1 and 512000`,
    ),
    // 500 blocks of up to 20 000 characters, 400 000 in total (checked by the API): the JSON stays under ~1 MB.
    check(
      'offices_contract_chk',
      sql`jsonb_typeof(${t.contractBlocks}) = 'array' and jsonb_array_length(${t.contractBlocks}) <= 500 and length(${t.contractBlocks}::text) <= 1200000`,
    ),
    // Migration 0016: each block as the contract says (type/rule from the catalogs, 20 000 characters per
    // block, 400 000 in total; nothing else in the object). `contract_blocks_valid` is in the SQL file.
    check('offices_contract_blocks_chk', sql`public.contract_blocks_valid(${t.contractBlocks})`),
    check('offices_recorded_names_chk', sql`length(${t.updatedByName}) between 1 and 120 and length(${t.contractUpdatedByName}) between 1 and 120`),
  ],
);

/**
 * Profile photo of a user (identity data, outside RLS: one photo across workspaces), encrypted with a
 * platform key (12-byte IV + ciphertext + 16-byte tag, AAD bound to the user). Goes with the account.
 */
export const userPhotos = pgTable(
  'user_photos',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    contentType: text().$type<ProfilePhotoContentType>().notNull(),
    sizeBytes: integer().notNull(),
    content: bytea().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('user_photos_type_chk', sql`${t.contentType} in ('image/png', 'image/jpeg', 'image/webp')`),
    check('user_photos_size_chk', sql`${t.sizeBytes} between 1 and 102400 and octet_length(${t.content}) = ${t.sizeBytes} + 28`),
  ],
);

// ---------------------------------------------------------------------------
// Client onboarding (migration 0025, docs/onboarding-cliente.md). Tenant tables (RLS, composite keys).
// The public page finds its link by the SHA-256 of the token through a second, SELECT-only policy of
// `onboarding_links` (`onboarding_links_public_token`, in the SQL file): the tenant role sees the one row
// whose hash equals `app.onboarding_token`, set only by that route; since migration 0027 only while the link is
// usable (not revoked, not expired).
// ---------------------------------------------------------------------------

/** The office's onboarding template (one per workspace): what differs from the factory content. */
export const onboardingTemplates = pgTable(
  'onboarding_templates',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    content: jsonb().$type<OnboardingTemplateStored>().notNull(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedByName: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('onboarding_templates', t),
    uniqueIndex('onboarding_templates_workspace_uq').on(t.workspaceId),
    index('onboarding_templates_updated_by_idx').on(t.updatedBy).where(sql`${t.updatedBy} is not null`),
    check('onboarding_templates_content_chk', sql`jsonb_typeof(${t.content}) = 'object' and length(${t.content}::text) <= 400000`),
    check('onboarding_templates_name_chk', sql`length(${t.updatedByName}) between 1 and 120`),
  ],
);

/** A client's adjustment of the onboarding (texts, hidden items, number of employees). */
export const onboardingClientOverrides = pgTable(
  'onboarding_client_overrides',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    content: jsonb().$type<OnboardingOverridesStored>().notNull(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedByName: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('onboarding_client_overrides', t),
    uniqueIndex('onboarding_client_overrides_client_uq').on(t.workspaceId, t.clientId),
    index('onboarding_client_overrides_updated_by_idx').on(t.updatedBy).where(sql`${t.updatedBy} is not null`),
    check('onboarding_client_overrides_content_chk', sql`jsonb_typeof(${t.content}) = 'object' and length(${t.content}::text) <= 400000`),
    check('onboarding_client_overrides_name_chk', sql`length(${t.updatedByName}) between 1 and 120`),
    foreignKey({
      name: 'onboarding_client_overrides_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * A link sent to the client (valid 30 days). The token is never stored, only its SHA-256. Recipient and
 * confirmation (name, CPF) are encrypted with the workspace key.
 */
export const onboardingLinks = pgTable(
  'onboarding_links',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    /** SHA-256 (hex) of the token in the public URL. */
    tokenHash: text().notNull(),
    channel: text().$type<OnboardingLinkChannel>().notNull(),
    /** Which contact of the registry (`company`/`responsible`), null when typed. */
    recipientContact: text().$type<OnboardingContact>(),
    /** Encrypted. */
    recipientName: text(),
    /** Encrypted: phone digits (WhatsApp) or e-mail. */
    recipientTo: text().notNull(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz().notNull(),
    revokedAt: timestamptz(),
    revokedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    revokedByName: text(),
    confirmedAt: timestamptz(),
    /** Encrypted. */
    confirmedName: text(),
    /** Encrypted (digits). */
    confirmedCpf: text(),
    /** Truncated (/24 or /48). */
    confirmedIp: text(),
  },
  (t) => [
    tenantUnique('onboarding_links', t),
    uniqueIndex('onboarding_links_token_hash_uq').on(t.tokenHash),
    check('onboarding_links_token_hash_chk', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    index('onboarding_links_client_idx').on(t.workspaceId, t.clientId, t.createdAt),
    index('onboarding_links_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    index('onboarding_links_revoked_by_idx').on(t.revokedBy).where(sql`${t.revokedBy} is not null`),
    check('onboarding_links_channel_chk', sql`${t.channel} in ('whatsapp', 'email')`),
    check('onboarding_links_contact_chk', sql`${t.recipientContact} in ('company', 'responsible')`),
    check('onboarding_links_expiry_chk', sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      'onboarding_links_names_chk',
      sql`length(${t.createdByName}) between 1 and 120 and length(${t.revokedByName}) between 1 and 120 and (${t.revokedAt} is not null or ${t.revokedByName} is null)`,
    ),
    check(
      'onboarding_links_confirmation_chk',
      sql`(${t.confirmedAt} is null) = (${t.confirmedName} is null) and (${t.confirmedAt} is null) = (${t.confirmedCpf} is null) and length(${t.confirmedIp}) <= 60`,
    ),
    encryptedCheck('onboarding_links_recipient_name_chk', t.recipientName, 2000),
    encryptedCheck('onboarding_links_recipient_to_chk', t.recipientTo, 2000),
    encryptedCheck('onboarding_links_confirmed_name_chk', t.confirmedName, 2000),
    encryptedCheck('onboarding_links_confirmed_cpf_chk', t.confirmedCpf, 2000),
    foreignKey({
      name: 'onboarding_links_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/** Each opening of a link: when, device/browser (from the user agent) and the truncated IP. */
export const onboardingAccesses = pgTable(
  'onboarding_accesses',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    linkId: uuid().notNull(),
    accessedAt: timestamptz().notNull().defaultNow(),
    device: text().$type<OnboardingAccessView['device']>().notNull(),
    browser: text(),
    os: text(),
    /** Truncated (/24 or /48), e.g. `189.6.12.x`. */
    ip: text(),
    /** Approximate city: not collected yet. */
    city: text(),
  },
  (t) => [
    tenantUnique('onboarding_accesses', t),
    index('onboarding_accesses_link_idx').on(t.workspaceId, t.linkId, t.accessedAt),
    check('onboarding_accesses_device_chk', sql`${t.device} in ('mobile', 'tablet', 'desktop', 'unknown')`),
    check(
      'onboarding_accesses_lengths_chk',
      sql`length(${t.browser}) <= 40 and length(${t.os}) <= 40 and length(${t.ip}) <= 60 and length(${t.city}) <= 120`,
    ),
    foreignKey({
      name: 'onboarding_accesses_link_fk',
      columns: [t.workspaceId, t.linkId],
      foreignColumns: [onboardingLinks.workspaceId, onboardingLinks.id],
    }).onDelete('cascade'),
  ],
);

/** Messages of the deliveries to clients (Configurações → Envios), one row per workspace (migration 0034). */
export const deliveryTemplates = pgTable(
  'delivery_templates',
  {
    workspaceId: workspaceRef().primaryKey(),
    emailSubject: text().notNull(),
    emailBody: text().notNull(),
    whatsappText: text().notNull(),
    signature: text().notNull().default(''),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('delivery_templates_updated_by_idx').on(t.updatedBy).where(sql`${t.updatedBy} is not null`),
    check(
      'delivery_templates_lengths_chk',
      sql`length(${t.emailSubject}) between 1 and 200 and length(${t.emailBody}) between 1 and 5000 and length(${t.whatsappText}) between 1 and 2000 and length(${t.signature}) <= 1000`,
    ),
  ],
);

/**
 * Files of a task delivered to the client by e-mail or WhatsApp as a link valid for 30 days (migration
 * 0034). The token travels only in the URL (`/d/<token>`); the database keeps its SHA-256.
 */
export const taskDeliveries = pgTable(
  'task_deliveries',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    clientId: uuid().notNull(),
    clientKind: text()
      .$type<'client'>()
      .generatedAlwaysAs(sql`'client'`),
    tokenHash: text().notNull(),
    channel: text().$type<DeliveryChannel>().notNull(),
    recipient: text().$type<DeliveryRecipient>().notNull(),
    /** Encrypted. */
    recipientName: text(),
    /** Encrypted: e-mail, phone digits or the group's invite link. */
    recipientTo: text().notNull(),
    /** The files delivered (attachments of the task at the time; a file removed since is skipped). */
    attachmentIds: uuid().array().notNull(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz().notNull(),
    revokedAt: timestamptz(),
    revokedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    revokedByName: text(),
  },
  (t) => [
    tenantUnique('task_deliveries', t),
    uniqueIndex('task_deliveries_token_hash_uq').on(t.tokenHash),
    check('task_deliveries_token_hash_chk', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    index('task_deliveries_task_idx').on(t.workspaceId, t.taskId, t.createdAt),
    index('task_deliveries_client_idx').on(t.workspaceId, t.clientId),
    index('task_deliveries_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    index('task_deliveries_revoked_by_idx').on(t.revokedBy).where(sql`${t.revokedBy} is not null`),
    check('task_deliveries_channel_chk', sql`${t.channel} in ('email', 'whatsapp')`),
    check('task_deliveries_recipient_chk', sql`${t.recipient} in ('company', 'responsible', 'group') and (${t.recipient} <> 'group' or ${t.channel} = 'whatsapp')`),
    check('task_deliveries_files_chk', sql`cardinality(${t.attachmentIds}) between 1 and 50`),
    check('task_deliveries_expiry_chk', sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      'task_deliveries_names_chk',
      sql`length(${t.createdByName}) between 1 and 120 and length(${t.revokedByName}) between 1 and 120 and (${t.revokedAt} is not null or ${t.revokedByName} is null)`,
    ),
    encryptedCheck('task_deliveries_recipient_name_chk', t.recipientName, 2000),
    encryptedCheck('task_deliveries_recipient_to_chk', t.recipientTo, 2000),
    foreignKey({
      name: 'task_deliveries_task_fk',
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'task_deliveries_client_fk',
      columns: [t.workspaceId, t.clientId, t.clientKind],
      foreignColumns: [contacts.workspaceId, contacts.id, contacts.kind],
    }).onDelete('cascade'),
  ],
);

/** The protocol of a delivery: each opening of the page and each download (device, browser, truncated IP). */
export const taskDeliveryEvents = pgTable(
  'task_delivery_events',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    deliveryId: uuid().notNull(),
    kind: text().$type<'opened' | 'downloaded'>().notNull(),
    /** The file downloaded (no foreign key: the protocol outlives a removed file). */
    attachmentId: uuid(),
    at: timestamptz().notNull().defaultNow(),
    device: text().$type<DeliveryEventView['device']>().notNull(),
    browser: text(),
    os: text(),
    ip: text(),
  },
  (t) => [
    tenantUnique('task_delivery_events', t),
    index('task_delivery_events_delivery_idx').on(t.workspaceId, t.deliveryId, t.at),
    check('task_delivery_events_kind_chk', sql`${t.kind} in ('opened', 'downloaded') and (${t.kind} = 'downloaded') = (${t.attachmentId} is not null)`),
    check('task_delivery_events_device_chk', sql`${t.device} in ('mobile', 'tablet', 'desktop', 'unknown')`),
    check('task_delivery_events_lengths_chk', sql`length(${t.browser}) <= 40 and length(${t.os}) <= 40 and length(${t.ip}) <= 60`),
    foreignKey({
      name: 'task_delivery_events_delivery_fk',
      columns: [t.workspaceId, t.deliveryId],
      foreignColumns: [taskDeliveries.workspaceId, taskDeliveries.id],
    }).onDelete('cascade'),
  ],
);

/**
 * The office's Google Drive (migration 0035): one connection per workspace, made by the owner. The refresh
 * token and the account's e-mail are encrypted with the workspace key.
 */
export const driveConnections = pgTable(
  'drive_connections',
  {
    workspaceId: workspaceRef().primaryKey(),
    provider: text().$type<'google' | 'fake'>().notNull(),
    /** Encrypted. */
    accountEmail: text(),
    /** Encrypted. */
    refreshToken: text().notNull(),
    connectedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    connectedByName: text().notNull(),
    connectedAt: timestamptz().notNull().defaultNow(),
    lastError: text(),
    lastErrorAt: timestamptz(),
  },
  (t) => [
    index('drive_connections_connected_by_idx').on(t.connectedBy).where(sql`${t.connectedBy} is not null`),
    check('drive_connections_provider_chk', sql`${t.provider} in ('google', 'fake')`),
    check('drive_connections_lengths_chk', sql`length(${t.connectedByName}) between 1 and 120 and length(${t.lastError}) <= 300`),
    encryptedCheck('drive_connections_account_email_chk', t.accountEmail, 2000),
    encryptedCheck('drive_connections_refresh_token_chk', t.refreshToken, 4000),
  ],
);

/** Folders the app created in the Drive, by path (`EFFICIO CONTABILIDADE/Cliente/Fiscal/2026/10 - OUTUBRO`). */
export const driveFolders = pgTable(
  'drive_folders',
  {
    workspaceId: workspaceRef().notNull(),
    path: text().notNull(),
    folderId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.path] }),
    check('drive_folders_lengths_chk', sql`length(${t.path}) between 1 and 1000 and length(${t.folderId}) between 1 and 200`),
  ],
);

export type TaskDeliveryRow = typeof taskDeliveries.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type CategoryRow = typeof categories.$inferSelect;
export type AccountRow = typeof accounts.$inferSelect;
export type CreditCardRow = typeof creditCards.$inferSelect;
export type GoalRow = typeof goals.$inferSelect;
export type GoalContributionRow = typeof goalContributions.$inferSelect;
export type ContactRow = typeof contacts.$inferSelect;
export type ClientFeeRow = typeof clientFees.$inferSelect;
export type FeeAdjustmentRow = typeof feeAdjustments.$inferSelect;
export type FeeAdjustmentItemRow = typeof feeAdjustmentItems.$inferSelect;
export type RecurrenceRow = typeof recurrences.$inferSelect;
export type TransactionRow = typeof transactions.$inferSelect;
export type NewTransactionRow = typeof transactions.$inferInsert;
export type ImportBatchRow = typeof importBatches.$inferSelect;
export type BankConnectionRow = typeof bankConnections.$inferSelect;
export type BankConnectionAccountRow = typeof bankConnectionAccounts.$inferSelect;
export type TaskDepartmentRow = typeof taskDepartments.$inferSelect;
export type TaskCategoryRow = typeof taskCategories.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type RecurringTaskRow = typeof recurringTasks.$inferSelect;
export type TaskFlowRow = typeof taskFlows.$inferSelect;
export type TaskFlowStepRow = typeof taskFlowSteps.$inferSelect;
export type TaskFlowTemplateRow = typeof taskFlowTemplates.$inferSelect;
export type TaskFlowTemplateStepRow = typeof taskFlowTemplateSteps.$inferSelect;
export type TaskEventRow = typeof taskEvents.$inferSelect;
export type TaskNoteRow = typeof taskNotes.$inferSelect;
// ---------------------------------------------------------------------------
// Service billing (migration 0042, owner 08/12/2026): a price per task category ("Tabela de serviços");
// concluding a task of a priced category bills its client once (task_charges). The digital certificate
// of a client gets its renewal task 10 days before it expires (certificate_renewals: one per expiry).
// ---------------------------------------------------------------------------

export const servicePrices = pgTable(
  'service_prices',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    categoryId: uuid().notNull(),
    /** Price charged to the client when a task of the category is concluded within the period (cents). */
    amount: money().notNull(),
    /** Validity (migration 0043): 12 months by default, editable; periods of a category do not overlap. */
    startDate: date({ mode: 'string' }).notNull(),
    endDate: date({ mode: 'string' }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantUnique('service_prices', t),
    uniqueIndex('service_prices_category_start_uq').on(t.workspaceId, t.categoryId, t.startDate),
    check('service_prices_amount_chk', sql`${t.amount} > 0 and ${t.amount} <= 100000000000`),
    check('service_prices_dates_chk', sql`${t.endDate} >= ${t.startDate}`),
    foreignKey({
      name: 'service_prices_category_fk',
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }).onDelete('cascade'),
  ],
);

/** The charge a concluded task generated (one per task: reopening and concluding again does not bill twice). */
export const taskCharges = pgTable(
  'task_charges',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    taskId: uuid().notNull(),
    /** The receivable created (kept as a plain id: the finance may delete it). */
    transactionId: uuid(),
    amount: money().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('task_charges', t),
    uniqueIndex('task_charges_task_uq').on(t.workspaceId, t.taskId),
    foreignKey({
      name: 'task_charges_task_fk',
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete('cascade'),
  ],
);

/** The renewal task created for a client's digital certificate expiring on `expiresAt` (one per expiry). */
export const certificateRenewals = pgTable(
  'certificate_renewals',
  {
    id: id(),
    workspaceId: workspaceRef().notNull(),
    clientId: uuid().notNull(),
    expiresAt: calendarDate().notNull(),
    /** The task created (plain id: deleting the task does not bring it back). */
    taskId: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantUnique('certificate_renewals', t),
    uniqueIndex('certificate_renewals_expiry_uq').on(t.workspaceId, t.clientId, t.expiresAt),
    foreignKey({
      name: 'certificate_renewals_client_fk',
      columns: [t.workspaceId, t.clientId],
      foreignColumns: [contacts.workspaceId, contacts.id],
    }).onDelete('cascade'),
  ],
);

export type ClientDocumentRow = typeof clientDocuments.$inferSelect;
export type UnionRow = typeof unions.$inferSelect;
export type UnionConventionRow = typeof unionConventions.$inferSelect;
export type OfficeRow = typeof offices.$inferSelect;
export type OnboardingLinkRow = typeof onboardingLinks.$inferSelect;
