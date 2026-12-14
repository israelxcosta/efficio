// The office's Bradesco collection agreement (billing_settings, one row per workspace). No Node-only imports:
// the browser demo runs this module.

import { and, eq } from 'drizzle-orm';
import type { BillingSettings, BillingSettingsInput } from '@effinance/shared';
import { billingSettingsInputSchema } from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { accounts, billingSettings } from '../../db/schema';
import { NotFoundError } from '../../lib/errors';

type Parsed = ReturnType<typeof billingSettingsInputSchema.parse>;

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

function present(row: typeof billingSettings.$inferSelect): BillingSettings {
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

export async function getBillingSettings(db: DbExecutor, workspaceId: string): Promise<BillingSettings> {
  const [row] = await db.select().from(billingSettings).where(eq(billingSettings.workspaceId, workspaceId)).limit(1);
  return row ? present(row) : { ...DEFAULTS };
}

export async function saveBillingSettings(db: DbExecutor, workspaceId: string, input: Parsed | BillingSettingsInput): Promise<BillingSettings> {
  const data = billingSettingsInputSchema.parse(input);
  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, data.accountId)))
    .limit(1);
  if (!account) throw new NotFoundError('Conta não encontrada');
  const values = { ...data };
  await db
    .insert(billingSettings)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: billingSettings.workspaceId, set: { ...values, updatedAt: new Date() } });
  return getBillingSettings(db, workspaceId);
}
