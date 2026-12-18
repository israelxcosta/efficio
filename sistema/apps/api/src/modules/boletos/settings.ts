// The office's Bradesco collection agreement (billing_settings, one row per workspace). No Node-only imports:
// the browser demo runs this module.
//
// Agency, account, their DVs and the company code (convênio) decide where the money of every boleto goes:
// they are stored encrypted with the workspace key (AES-GCM, AAD workspace:table:field — audit 15/12/2026,
// M1/DADOS15-2), so a value swapped straight in the database does not decrypt. Rows saved before 0048 hold
// them in clear: read as long as they keep their plain format, and sealed at the next write.

import { and, eq, max } from 'drizzle-orm';
import type { BillingSettings, BillingSettingsInput } from '@effinance/shared';
import { billingSettingsInputSchema } from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { accounts, billingSettings, boletos } from '../../db/schema';
import { isEncrypted, type FieldCipher } from '../../lib/crypto/field-cipher';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors';

type Parsed = ReturnType<typeof billingSettingsInputSchema.parse>;
type Row = typeof billingSettings.$inferSelect;
type Cipher = Pick<FieldCipher, 'encrypt' | 'decrypt'>;

const TABLE = 'billing_settings';
/** The encrypted columns and the format a legacy (clear) value must keep to be read. */
const BANK_FIELDS = {
  agency: /^\d{4}$/,
  agencyDv: /^[0-9X]$/,
  account: /^\d{1,7}$/,
  accountDv: /^[0-9P]$/,
  companyCode: /^\d{20}$/,
} as const;
type BankField = keyof typeof BANK_FIELDS;
const BANK_FIELD_NAMES = Object.keys(BANK_FIELDS) as BankField[];

/** Fields whose change is told to the office owners by e-mail (names only). */
export const BANK_NOTICE_FIELDS: readonly BankField[] = ['agency', 'agencyDv', 'account', 'accountDv', 'companyCode'];

/** The settings row with the bank fields in clear. */
export type BillingRow = Omit<Row, BankField> & { agency: string; agencyDv: string | null; account: string; accountDv: string; companyCode: string };

/** A stored bank field that does not decrypt (changed outside the system) or a legacy value out of format. */
export class BillingSettingsTamperedError extends AppError {
  constructor() {
    super(
      409,
      'billing_settings_unreadable',
      'Os dados bancários da cobrança não puderam ser conferidos (foram alterados fora do sistema). Confira e salve de novo em Configurações › Cobrança.',
    );
  }
}

const DEFAULTS: BillingSettings = {
  configured: false,
  agency: null,
  agencyDv: null,
  account: null,
  accountDv: null,
  carteira: '09',
  companyCode: null,
  issuer: 'company',
  accountId: null,
  nextNossoNumero: 1,
  nextRemessaSeq: 1,
  fineBps: 200,
  interestMonthlyBps: 100,
};

async function openField(cipher: Cipher, field: BankField, value: string | null): Promise<string | null> {
  if (value === null) return null;
  if (isEncrypted(value)) {
    try {
      return await cipher.decrypt(TABLE, field, value);
    } catch {
      throw new BillingSettingsTamperedError();
    }
  }
  if (BANK_FIELDS[field].test(value)) return value; // legacy row (before 0048)
  throw new BillingSettingsTamperedError();
}

/** The row with the bank fields decrypted; throws {@link BillingSettingsTamperedError} when one does not decrypt. */
export async function openBillingRow(cipher: Cipher, row: Row): Promise<BillingRow> {
  const out: Record<string, unknown> = { ...row };
  for (const f of BANK_FIELD_NAMES) out[f] = await openField(cipher, f, row[f]);
  return out as BillingRow;
}

/** The bank fields encrypted for a write (legacy rows are sealed this way at their next write). */
export async function sealBankFields(cipher: Cipher, plain: Pick<BillingRow, BankField>): Promise<Pick<Row, BankField>> {
  return {
    agency: (await cipher.encrypt(TABLE, 'agency', plain.agency))!,
    agencyDv: plain.agencyDv === null ? null : await cipher.encrypt(TABLE, 'agencyDv', plain.agencyDv),
    account: (await cipher.encrypt(TABLE, 'account', plain.account))!,
    accountDv: (await cipher.encrypt(TABLE, 'accountDv', plain.accountDv))!,
    companyCode: (await cipher.encrypt(TABLE, 'companyCode', plain.companyCode))!,
  };
}

/** The settings with the bank fields in clear (null = nothing saved); `lock` holds the row until COMMIT. */
export async function loadBillingRow(db: DbExecutor, cipher: Cipher, workspaceId: string, lock = false): Promise<BillingRow | null> {
  const query = db.select().from(billingSettings).where(eq(billingSettings.workspaceId, workspaceId)).limit(1);
  const [row] = lock ? await query.for('update') : await query;
  return row ? openBillingRow(cipher, row) : null;
}

function present(row: BillingRow): BillingSettings {
  return {
    configured: true,
    agency: row.agency,
    agencyDv: row.agencyDv,
    account: row.account,
    accountDv: row.accountDv,
    carteira: row.carteira,
    companyCode: row.companyCode,
    issuer: row.issuer,
    accountId: row.accountId,
    nextNossoNumero: row.nextNossoNumero,
    nextRemessaSeq: row.nextRemessaSeq,
    fineBps: row.fineBps,
    interestMonthlyBps: row.interestMonthlyBps,
  };
}

/**
 * What the settings screen shows. A bank field that does not decrypt comes back empty (null) instead of
 * failing, so the owner can see the problem and save the right values again.
 */
export async function getBillingSettings(db: DbExecutor, cipher: Cipher, workspaceId: string): Promise<BillingSettings> {
  const [row] = await db.select().from(billingSettings).where(eq(billingSettings.workspaceId, workspaceId)).limit(1);
  if (!row) return { ...DEFAULTS };
  const out: Record<string, unknown> = { ...row };
  for (const f of BANK_FIELD_NAMES) out[f] = await openField(cipher, f, row[f]).catch(() => null);
  return present(out as BillingRow);
}

export async function saveBillingSettings(
  db: DbExecutor,
  cipher: Cipher,
  workspaceId: string,
  input: Parsed | BillingSettingsInput,
): Promise<BillingSettings> {
  const data = billingSettingsInputSchema.parse(input);
  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, data.accountId)))
    .limit(1);
  if (!account) throw new NotFoundError('Conta não encontrada');
  // Locked until COMMIT (like a remessa generation): a concurrent generation cannot be rewound by this save.
  await db.select({ id: billingSettings.workspaceId }).from(billingSettings).where(eq(billingSettings.workspaceId, workspaceId)).for('update');
  // The counter never goes back: a stale form or a race would reissue a nosso número already sent to the bank.
  const [maxRow] = await db.select({ highest: max(boletos.nossoNumero) }).from(boletos).where(eq(boletos.workspaceId, workspaceId));
  const highest = maxRow?.highest ?? null;
  if (highest !== null && data.nextNossoNumero <= Number(highest)) {
    throw new ValidationError(`O próximo nosso número deve ser maior que ${Number(highest)}`);
  }
  const values = { ...data, ...(await sealBankFields(cipher, data)) };
  await db
    .insert(billingSettings)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: billingSettings.workspaceId, set: { ...values, updatedAt: new Date() } });
  return getBillingSettings(db, cipher, workspaceId);
}

/** Names (never values) of the fields a save changed: what the audit trail records. */
export function changedSettingsFields(before: BillingSettings, after: BillingSettings): string[] {
  const keys = Object.keys(after).filter((k) => k !== 'configured' && k !== 'nextRemessaSeq') as (keyof BillingSettings)[];
  return keys.filter((k) => before[k] !== after[k]);
}
