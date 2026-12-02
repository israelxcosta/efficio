import { createHmac } from 'node:crypto';
// Builds the external services from the environment (API server, migrations, seed). The browser
// demo builds its own (src/demo/server.ts in apps/web).

import { BILLING_ENABLED } from '@effinance/shared';
import { createAwsKmsKeyProvider } from './lib/crypto/aws-kms';
import { fromBase64, sha256Hex, type Bytes } from './lib/crypto/encoding';
import { LocalKeyProvider, type KeyProvider } from './lib/crypto/key-provider';
import type { DriveSetup } from './modules/drive/service';
import { GoogleDriveProvider } from './modules/drive/provider';
import { ConsoleMailer, MemoryMailer, WebhookMailer, type Mailer } from './lib/mailer';
import { createSesMailer } from './lib/mailer-ses';
import { createSmtpMailer } from './lib/mailer-smtp';
import type { Platform } from './lib/platform';
import { FakeBillingProvider } from './modules/billing/providers/fake';
import { BrasilApiCnpjProvider } from './modules/clients/providers/brasilapi';
import { FakeCnpjProvider } from './modules/clients/providers/fake';
import { ChainCnpjProvider, CnpjaOpenProvider, ReceitaWsProvider } from './modules/clients/providers/fallbacks';
import type { CnpjProvider } from './modules/clients/providers/types';
import { FakeCepProvider, PublicCepProvider, type CepProvider } from './modules/cep/provider';
import { FakeCnaeProvider, IbgeCnaeProvider, type CnaeProvider } from './modules/cnae/provider';
import { MercadoPagoProvider } from './modules/billing/providers/mercadopago';
import { FakeOpenFinanceProvider } from './modules/open-finance/providers/fake';
import { PluggyProvider } from './modules/open-finance/providers/pluggy';
import type { OpenFinanceSetup } from './modules/open-finance/providers/types';
import { openFinanceProviderOf, requireMfaOf, signupEnabledOf, type Env } from './env';

/** Development/test only: a fixed, public key. Never used when NODE_ENV=production. */
async function insecureDevMasterKey(): Promise<Bytes> {
  const hex = await sha256Hex('effinance-insecure-development-master-key');
  return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
}

export async function createKeyProvider(env: Env, warn: (msg: string) => void = console.warn): Promise<KeyProvider> {
  if (env.KEY_PROVIDER === 'aws') return createAwsKmsKeyProvider({ keyId: env.KMS_KEY_ID!, region: env.AWS_REGION });
  if (env.ENCRYPTION_MASTER_KEY) {
    // Production on a single VPS (env.ts validates the key). No rotation for the local provider:
    // the key must never change, and an offline copy is the only way back after losing the server.
    if (env.NODE_ENV === 'production') {
      warn('KEY_PROVIDER=local: a chave mestra está no ambiente do servidor; mantenha uma cópia offline (sem ela os dados cifrados se perdem).');
    }
    return LocalKeyProvider.create(fromBase64(env.ENCRYPTION_MASTER_KEY));
  }
  if (env.NODE_ENV === 'production') throw new Error('ENCRYPTION_MASTER_KEY is required in production');
  // The public development key only when the environment SAYS development/test: a deploy that
  // forgot NODE_ENV (default "development") must not silently encrypt real data with it.
  if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
    throw new Error('ENCRYPTION_MASTER_KEY (or KEY_PROVIDER=aws) is required unless NODE_ENV is explicitly development or test');
  }
  if (env.NODE_ENV !== 'test') {
    warn('⚠ ENCRYPTION_MASTER_KEY não definida: usando a chave de desenvolvimento (insegura). Não use em produção.');
  }
  return LocalKeyProvider.create(await insecureDevMasterKey());
}

export async function createMailer(env: Env): Promise<Mailer> {
  const kind = env.MAILER ?? (env.NODE_ENV === 'test' ? 'memory' : 'console');
  switch (kind) {
    case 'memory':
      return new MemoryMailer();
    case 'webhook':
      return new WebhookMailer(env.MAIL_WEBHOOK_URL!, env.MAIL_WEBHOOK_SECRET, env.MAIL_FROM);
    case 'ses':
      return createSesMailer({ from: env.MAIL_FROM, region: env.AWS_REGION });
    case 'smtp':
      return createSmtpMailer({
        from: env.MAIL_FROM,
        host: env.SMTP_HOST!,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER!,
        password: env.SMTP_PASSWORD!,
      });
    default:
      return new ConsoleMailer();
  }
}

/**
 * Open Finance wiring. The webhook URL carries the secret as its last path segment (logs mask it);
 * the aggregator only calls https URLs, so local http setups simply get no webhooks.
 */
export function createOpenFinance(env: Env): OpenFinanceSetup | null {
  const kind = openFinanceProviderOf(env);
  if (kind === 'disabled') return null;
  if (kind === 'fake') {
    return { provider: new FakeOpenFinanceProvider(), webhookUrl: null, webhookSecret: env.OPEN_FINANCE_WEBHOOK_SECRET ?? null };
  }
  const secret = env.OPEN_FINANCE_WEBHOOK_SECRET!;
  const base = env.API_PUBLIC_URL!;
  return {
    provider: new PluggyProvider({ clientId: env.PLUGGY_CLIENT_ID!, clientSecret: env.PLUGGY_CLIENT_SECRET!, sandbox: env.PLUGGY_SANDBOX }),
    webhookUrl: base.startsWith('https://') ? `${base}/api/open-finance/webhooks/pluggy/${secret}` : null,
    webhookSecret: secret,
  };
}

/** Receita Federal lookups: the public BrasilAPI, except in tests (fictitious companies). */
export function createCnpjProvider(env: Env): CnpjProvider | null {
  const kind = env.CNPJ_PROVIDER ?? (env.NODE_ENV === 'test' ? 'fake' : 'brasilapi');
  if (kind === 'disabled') return null;
  if (kind === 'fake') return new FakeCnpjProvider();
  // BrasilAPI first; CNPJá and ReceitaWS when it refuses the server (403 to datacenter IPs) or is down.
  return new ChainCnpjProvider([new BrasilApiCnpjProvider(), new CnpjaOpenProvider(), new ReceitaWsProvider()]);
}

/** CEP lookup follows CNPJ_PROVIDER: fake in tests, disabled when the CNPJ lookup is disabled. */
export function createCepProvider(env: Env): CepProvider | null {
  const kind = env.CNPJ_PROVIDER ?? (env.NODE_ENV === 'test' ? 'fake' : 'brasilapi');
  if (kind === 'disabled') return null;
  return kind === 'fake' ? new FakeCepProvider() : new PublicCepProvider();
}

/** The office's Google Drive: with both credentials; the state of the OAuth flow is signed with JWT_SECRET. */
export function createDrive(env: Env): DriveSetup | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  return {
    provider: new GoogleDriveProvider(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
    // A key of its own (never the JWT key itself): HMAC(JWT_SECRET, purpose).
    stateSecret: createHmac('sha256', env.JWT_SECRET).update('efficio:drive-oauth-state:v1').digest('base64url'),
    secureCookie: env.NODE_ENV === 'production',
  };
}

/** CNAE descriptions from IBGE, except in tests (a small fake table), like the CNPJ lookups. */
export function createCnaeProvider(env: Env): CnaeProvider | null {
  const kind = env.CNPJ_PROVIDER ?? (env.NODE_ENV === 'test' ? 'fake' : 'brasilapi');
  if (kind === 'disabled') return null;
  return kind === 'fake' ? new FakeCnaeProvider() : new IbgeCnaeProvider();
}

export async function createPlatform(env: Env): Promise<Platform> {
  return {
    drive: createDrive(env),
    openFinance: createOpenFinance(env),
    cnpj: createCnpjProvider(env),
    cep: createCepProvider(env),
    cnae: createCnaeProvider(env),
    appUrl: env.APP_URL,
    relaxedRateLimits: env.NODE_ENV === 'test',
    mailer: await createMailer(env),
    billingEnabled: BILLING_ENABLED,
    signupEnabled: signupEnabledOf(env),
    requireMfa: requireMfaOf(env),
    auditLogRetentionMonths: env.AUDIT_LOG_RETENTION_MONTHS,
    billing:
      env.BILLING_PROVIDER === 'mercadopago'
        ? new MercadoPagoProvider({ accessToken: env.MP_ACCESS_TOKEN!, webhookSecret: env.MP_WEBHOOK_SECRET! })
        : new FakeBillingProvider(env.APP_URL),
  };
}

