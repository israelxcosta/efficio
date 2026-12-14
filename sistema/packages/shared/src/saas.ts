// SaaS contract: workspaces (tenants), members, plans/subscriptions (Mercado Pago), hardened auth
// (sessions, MFA, password reset) and LGPD (export / delete).
//
// Tenancy model: every financial record belongs to a WORKSPACE (the subscriber). A user can belong
// to several workspaces (their personal one plus family/business ones) with a role. Isolation is
// enforced by PostgreSQL Row Level Security on `workspace_id`, and sensitive fields are encrypted
// with a per-workspace data key (envelope encryption, AWS KMS in production).

import { z } from 'zod';
import { COMMON_PASSWORD_MESSAGE, isCommonPassword } from './utils/common-passwords';
import { isISODate } from './utils/dates';
import { sanitizePermissionOverrides, type PermissionMap, type PermissionOverrides } from './permissions';
import type { User } from './types';

// ---------------------------------------------------------------------------
// Catalogs
// ---------------------------------------------------------------------------

export const WORKSPACE_KINDS = ['personal', 'family', 'business'] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];

export const WORKSPACE_KIND_LABELS: Record<WorkspaceKind, string> = {
  personal: 'Pessoal',
  family: 'Família',
  business: 'Empresa',
};

/** `partner` = Sócio (02/12/2026); `editor` = Administrador; `viewer` = Colaborador. */
export const MEMBER_ROLES = ['owner', 'partner', 'editor', 'viewer'] as const;
/** Roles the owner gives (invite, role change). */
export const ASSIGNABLE_ROLES = ['partner', 'editor', 'viewer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/**
 * Names of the roles on screen (spec §2.6). The roles stay `owner`, `editor` and `viewer` in the
 * database and the API; administrators are owner and editor (finances and the task registries), the
 * collaborator (`viewer`) uses the whole task area. Same texts as `apps/web/src/features/auth/roles.ts`.
 */
export const MEMBER_ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Proprietário',
  partner: 'Sócio',
  editor: 'Administrador',
  viewer: 'Colaborador',
};

export const MEMBER_ROLE_HINTS: Record<MemberRole, string> = {
  owner: 'Administrador com controle da assinatura, dos membros e do espaço',
  partner: 'Acessa tudo, menos membros e permissões',
  editor: 'Acessa o financeiro e mantém clientes e cadastros da gestão',
  viewer: 'Usa toda a gestão de tarefas; não vê o financeiro nem honorários',
};

export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'pending',
  'active',
  'past_due',
  'canceled',
  'expired',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  trialing: 'Período de teste',
  pending: 'Aguardando pagamento',
  active: 'Ativa',
  past_due: 'Pagamento pendente',
  canceled: 'Cancelada',
  expired: 'Expirada',
};

/** Days of free trial for a new workspace (no card required). */
export const TRIAL_DAYS = 14;
/** Days a `past_due` subscription keeps write access while the payment is retried. */
export const GRACE_DAYS = 7;

/**
 * Paid subscriptions (future rollout). While false every workspace works as with an active plan (no
 * 402, no trial expiry), checkout/webhook/cancel answer 404 and the web hides the subscription screens.
 */
export const BILLING_ENABLED: boolean = false;

/**
 * Public sign-up switched off (`SIGNUP_ENABLED=false`, the production default): `POST /auth/register`
 * without an invite answers 403 with this code and message, and creates nothing. An invite link still
 * creates the account (`registerSchema.inviteToken`), straight into the inviting workspace.
 */
export const SIGNUP_DISABLED_ERROR = 'signup_disabled';
export const SIGNUP_DISABLED_MESSAGE = 'O cadastro é feito por convite do escritório.';

/**
 * Two-step verification required (`REQUIRE_MFA`, on by default in production): a session of someone
 * without it may only read `GET /auth/me`, enroll (`POST /auth/mfa/setup` and `/auth/mfa/enable`) and
 * sign out; every other authenticated route answers 403 with this code until the enrollment is done.
 */
export const MFA_ENROLLMENT_REQUIRED_ERROR = 'mfa_enrollment_required';
export const MFA_ENROLLMENT_REQUIRED_MESSAGE = 'Ative a verificação em duas etapas para continuar.';

/**
 * Step-up re-authentication: exporting the workspace, deleting it, turning 2FA off, changing the
 * password, deleting the account and new recovery codes need the current password (plus a 2FA code when
 * it is on) in the request itself, or a re-authentication of the same session at most
 * `REAUTH_WINDOW_MINUTES` old (`POST /auth/reauthenticate`, or the login itself). Otherwise: 422 with this
 * code and `details: { reauthRequired: true, mfa: boolean }` (whether a code is asked too).
 */
export const REAUTH_REQUIRED_ERROR = 'reauth_required';
export const REAUTH_REQUIRED_MESSAGE = 'Por segurança, confirme sua senha para continuar.';
export const REAUTH_WINDOW_MINUTES = 5;

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const PLAN_CODES = ['individual_monthly', 'individual_yearly', 'family_monthly', 'business_monthly'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export interface Plan {
  code: PlanCode;
  name: string;
  description: string;
  /** Price per interval in cents (BRL). */
  priceCents: number;
  interval: BillingInterval;
  maxMembers: number;
  /** Workspace kinds this plan can be used for. */
  workspaceKinds: readonly WorkspaceKind[];
  highlights: readonly string[];
}

/** Prices are placeholders — adjust before launch (they are also sent to Mercado Pago). */
export const PLANS: readonly Plan[] = [
  {
    code: 'individual_monthly',
    name: 'Individual',
    description: 'Para organizar as finanças de uma pessoa.',
    priceCents: 1990,
    interval: 'month',
    maxMembers: 1,
    workspaceKinds: ['personal'],
    highlights: ['Contas, cartões e metas ilimitados', 'Relatórios e insights', 'Criptografia dos seus dados'],
  },
  {
    code: 'individual_yearly',
    name: 'Individual anual',
    description: 'O plano Individual com 2 meses grátis.',
    priceCents: 19900,
    interval: 'year',
    maxMembers: 1,
    workspaceKinds: ['personal'],
    highlights: ['Tudo do Individual', '2 meses grátis'],
  },
  {
    code: 'family_monthly',
    name: 'Família',
    description: 'Finanças da casa compartilhadas com quem mora com você.',
    priceCents: 3490,
    interval: 'month',
    maxMembers: 5,
    workspaceKinds: ['personal', 'family'],
    highlights: ['Até 5 membros', 'Permissões por membro', 'Tudo do Individual'],
  },
  {
    code: 'business_monthly',
    name: 'Empresa',
    description: 'Contas a pagar e receber da empresa com a equipe.',
    priceCents: 7990,
    interval: 'month',
    maxMembers: 15,
    workspaceKinds: ['business'],
    highlights: ['Até 15 membros', 'Log de auditoria', 'Tudo do Família'],
  },
];

export function getPlan(code: string | null | undefined): Plan | undefined {
  return PLANS.find((p) => p.code === code);
}

// ---------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------

export interface SubscriptionSummary {
  planCode: PlanCode | null;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Whether the workspace can create/edit data now (trialing, active, or past_due within grace). */
  canWrite: boolean;
}

export interface Subscription extends SubscriptionSummary {
  provider: 'mercadopago' | 'fake' | null;
  plan: Plan | null;
  memberCount: number;
  maxMembers: number;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  kind: WorkspaceKind;
  /** Role of the current user in this workspace. */
  role: MemberRole;
  /**
   * Effective permissions of the current user in this workspace (phase 3, spec §13.10): the role's
   * defaults plus the adjustments of the person. The web's `can(key)` reads this map.
   */
  permissions: PermissionMap;
  subscription: SubscriptionSummary;
}

export interface MeUser extends User {
  mfaEnabled: boolean;
  /** When the profile photo was last changed (null without photo): `GET /profile/photos/:userId?v=`. */
  photoUpdatedAt: string | null;
}

/** GET /auth/me — the signed-in user and the active workspace. */
export interface MeResponse {
  user: MeUser;
  workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  /**
   * The server requires two-step verification (`REQUIRE_MFA`). With `user.mfaEnabled` false the
   * session is limited to the enrollment (`MFA_ENROLLMENT_REQUIRED_ERROR`). Absent = not required.
   */
  mfaRequired?: boolean;
}

/** POST /auth/login when the account has two-factor authentication enabled. */
export interface MfaChallengeResponse {
  mfaRequired: true;
  /** Short-lived token to send with the TOTP code to /auth/mfa/verify. */
  mfaToken: string;
}

export interface SessionInfo {
  id: string;
  userAgent: string | null;
  /** IP with the last octet masked (e.g. 189.6.12.x). */
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

export interface MfaSetupResponse {
  /** Base32 secret (show for manual entry). */
  secret: string;
  /** otpauth:// URL to render as a QR code. */
  otpauthUrl: string;
}

export interface MfaEnableResponse {
  /** One-time recovery codes, shown once. */
  recoveryCodes: string[];
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: MemberRole;
  /** Adjustments of the person over the role's defaults ("Colaborador · 2 ajustes"); `{}` for the owner. */
  permissionOverrides: PermissionOverrides;
  /** When the profile photo was last changed (null without photo): `GET /profile/photos/:userId?v=`. */
  photoUpdatedAt: string | null;
  /** Receives the e-mail of pending tasks at 08:00 on business days: the owner decides (02/12/2026). */
  dailyDigest: boolean;
  joinedAt: string;
  isYou: boolean;
}

/** PUT /workspaces/current/members/:userId/daily-digest — owner only (the person cannot opt out). */
export const memberDailyDigestSchema = z.object({ dailyDigest: z.boolean() });

export interface Invite {
  id: string;
  name: string | null;
  email: string;
  role: Exclude<MemberRole, 'owner'>;
  createdAt: string;
  expiresAt: string;
  /** Present in development / when e-mail delivery is disabled, so the link can be shared manually. */
  inviteUrl?: string;
  /**
   * How the last invite e-mail went (email_log, owner 14/12/2026): `sent`, `retrying`, `failed` (with the
   * reason) or `sending`. Null when no e-mail was recorded (older invites).
   */
  delivery?: { status: import('./email-log').EmailStatus; error: string | null; at: string } | null;
}

export interface InvitePreview {
  workspaceName: string;
  workspaceKind: WorkspaceKind;
  invitedBy: string;
  /** Name given by whoever invited (null on older invites). */
  name: string | null;
  email: string;
  role: Exclude<MemberRole, 'owner'>;
  expired: boolean;
  /**
   * The invited e-mail already has an account (e.g. someone removed from the team and invited again):
   * the page offers only "Entrar". Shown only to whoever holds the invite for that e-mail (03/12/2026).
   */
  hasAccount: boolean;
  /** Already used (e.g. accepted when signing in from this invite): the page says "você já faz parte". */
  accepted: boolean;
}

export interface CheckoutResponse {
  /** Mercado Pago checkout (init_point) — redirect the browser here. */
  checkoutUrl: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  userName: string | null;
  ip: string | null;
  createdAt: string;
}

/** Audit trail kept this long by default (`AUDIT_LOG_RETENTION_MONTHS`), never less than the minimum. */
export const AUDIT_LOG_RETENTION_MONTHS_DEFAULT = 24;
export const AUDIT_LOG_RETENTION_MONTHS_MIN = 6;
/** Members with the `members` permission are warned this many days before records are deleted. */
export const AUDIT_RETENTION_NOTICE_DAYS = 30;

/**
 * GET /workspaces/current/audit/retention (`members` permission): what the daily clean-up of the audit
 * trail deletes and when. `pending` lists the records that go within `AUDIT_RETENTION_NOTICE_DAYS`
 * (download them first: GET /workspaces/current/audit/export, by default that same period).
 */
export interface AuditRetentionResponse {
  retentionMonths: number;
  /** Records created before this day are deleted by the clean-up (today − `retentionMonths`). */
  cutoff: string;
  pending: {
    count: number;
    /** Days (America/Sao_Paulo) of the oldest and newest record that will be deleted. */
    from: string;
    to: string;
    /** When the clean-up starts deleting them (the oldest one turns `retentionMonths` old; today at the latest). */
    purgeDate: string;
  } | null;
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

/** New passwords: 10+ chars with letters and numbers, not a common one (audit 30/11/2026, A3). */
export const newPasswordSchema = z
  .string()
  .min(10, { message: 'A senha deve ter ao menos 10 caracteres' })
  .max(128, { message: 'Senha muito longa' })
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), { message: 'Use letras e números' })
  .refine((v) => !isCommonPassword(v), { message: COMMON_PASSWORD_MESSAGE });

/**
 * A password typed to prove who one is (login, re-authentication): no strength rule (accounts may
 * predate the current policy), but bounded — the hash must not run over a megabyte of input.
 */
export const currentPasswordSchema = (message = 'Informe a senha') =>
  z.string().min(1, { message }).max(1024, { message: 'Senha muito longa' });

const totpCode = z
  .string()
  .max(64, { message: 'Código inválido' })
  .trim()
  .regex(/^(\d{6}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4})$/, { message: 'Código inválido' });

export const mfaVerifySchema = z.object({
  mfaToken: z.string().min(10).max(2048),
  /** 6-digit TOTP code or a recovery code (xxxx-xxxx). */
  code: totpCode,
  /** The invite of the login page (see `loginSchema.inviteToken`): accepted only after the code (audit 08/12/2026). */
  inviteToken: z.string().trim().min(20).max(200).optional(),
});
export type MfaVerifyInput = z.infer<typeof mfaVerifySchema>;

export const mfaCodeSchema = z.object({
  code: totpCode,
  /**
   * Current password. Enabling 2FA requires it unless the session logged in a few minutes ago
   * (re-authentication before adding a factor); /mfa/disable requires it too unless the session
   * re-authenticated within `REAUTH_WINDOW_MINUTES` (step-up; the code is always checked).
   */
  password: z.string().min(1).max(1024).optional(),
});
export type MfaCodeInput = z.infer<typeof mfaCodeSchema>;

/** Optional 2FA code of a step-up (required when 2FA is on and the session did not re-authenticate recently). */
const stepUpCode = totpCode.optional();

/** `POST /auth/reauthenticate` and the optional step-up fields of the sensitive actions. */
export const reauthenticateSchema = z.object({
  password: currentPasswordSchema('Informe sua senha'),
  code: stepUpCode,
});
export type ReauthenticateInput = z.infer<typeof reauthenticateSchema>;

/** `POST /auth/mfa/recovery-codes`: new recovery codes (the old ones stop working). */
export const recoveryCodesSchema = z.object({
  password: currentPasswordSchema('Informe sua senha').optional(),
  code: stepUpCode,
});
export type RecoveryCodesInput = z.infer<typeof recoveryCodesSchema>;

export const changePasswordSchema = z.object({
  currentPassword: currentPasswordSchema('Informe a senha atual'),
  newPassword: newPasswordSchema,
  code: stepUpCode,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const forgotPasswordSchema = z.object({
  email: z.email({ message: 'E-mail inválido' }).trim().toLowerCase().max(254, { message: 'E-mail inválido' }),
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: newPasswordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const deleteAccountSchema = z.object({
  password: currentPasswordSchema('Informe sua senha'),
  code: stepUpCode,
});
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

export const switchWorkspaceSchema = z.object({
  workspaceId: z.uuid(),
});

/** Name of a workspace: it goes to e-mail subjects, so no line breaks or control characters (pentest 30/11). */
const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, { message: 'Informe o nome' })
  .max(60)
  .refine((v) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v), { message: 'Nome inválido' });

export const workspaceInputSchema = z.object({
  name: workspaceNameSchema,
  /** Companies only in the interface; 'family' stays accepted for compatibility with older clients. */
  kind: z.enum(['family', 'business']).default('business'),
});
export type WorkspaceInput = z.input<typeof workspaceInputSchema>;

export const workspaceUpdateSchema = z.object({
  name: workspaceNameSchema,
});

export const deleteWorkspaceSchema = z.object({
  /** Must match the workspace name (typed confirmation). */
  confirmName: z.string().trim().min(1).max(200),
  /** Step-up: current password (and 2FA code), unless the session re-authenticated recently. */
  password: currentPasswordSchema('Informe sua senha').optional(),
  code: stepUpCode,
});

export const inviteInputSchema = z.object({
  /** Name of the person invited: the invite greets them ("Olá, Ana") and pre-fills the sign-up. */
  name: z
    .string()
    .trim()
    .max(80, { message: 'Máximo de 80 caracteres' })
    .refine((v) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v), { message: 'Nome inválido' })
    .optional()
    .transform((v) => (v ? v : null)),
  email: z.email({ message: 'E-mail inválido' }).trim().toLowerCase().max(254, { message: 'E-mail inválido' }),
  role: z.enum(ASSIGNABLE_ROLES),
  /** Access to the modules chosen in "Incluir pessoa" (only what differs from the role is kept). */
  overrides: z
    .record(z.string().max(60), z.unknown())
    .refine((v) => Object.keys(v).length <= 100, { message: 'Ajustes demais' })
    .transform((v): PermissionOverrides => sanitizePermissionOverrides(v))
    .optional(),
  /** Daily e-mail of pending tasks once a member (default on). */
  dailyDigest: z.boolean().optional(),
});
export type InviteInput = z.infer<typeof inviteInputSchema>;

export const memberRoleSchema = z.object({
  role: z.enum(ASSIGNABLE_ROLES),
});

/**
 * DELETE /workspaces/current/members/:userId (removing a member or leaving). `replacementId`: the member
 * who takes over the open tasks, the recurring tasks (default responsible) and the waiting process steps
 * of the one leaving. Required when there is any of those: without it the API answers 409 with
 * `details: MemberHandoverCounts`.
 */
export const memberRemovalQuerySchema = z.object({
  replacementId: z.uuid({ message: 'ID inválido' }).optional(),
});
export type MemberRemovalQuery = z.infer<typeof memberRemovalQuerySchema>;

/** What a member still answers for in the task module (the 409 of a removal without replacement). */
export interface MemberHandoverCounts {
  openTasks: number;
  recurringTasks: number;
  flowSteps: number;
}

export const checkoutSchema = z.object({
  planCode: z.enum(PLAN_CODES),
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const auditDay = z.string().refine(isISODate, { message: 'Data inválida' });

/**
 * GET /workspaces/current/audit/export: the audit trail of a period (days, America/Sao_Paulo,
 * inclusive) as CSV. Without `from`/`to`: the period about to be deleted (`AuditRetentionResponse.pending`).
 */
export const auditExportQuerySchema = z
  .object({ from: auditDay.optional(), to: auditDay.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'O início deve ser antes do fim', path: ['to'] });
export type AuditExportQuery = z.infer<typeof auditExportQuerySchema>;

// ---------------------------------------------------------------------------
// Profile photo (phase 3, spec §15.3)
// ---------------------------------------------------------------------------

/** Image types accepted for the profile photo (never SVG). */
export const PROFILE_PHOTO_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ProfilePhotoContentType = (typeof PROFILE_PHOTO_CONTENT_TYPES)[number];
/** The browser resizes to 256×256 (WebP) before sending: 100 KB is plenty. */
export const MAX_PROFILE_PHOTO_BYTES = 100 * 1024;

/**
 * `data:image/(png|jpeg|webp);base64,…` — the API decodes it, checks the size and that the bytes
 * carry the signature of the declared type.
 */
export const profilePhotoInputSchema = z.object({
  photo: z
    .string()
    .max(Math.ceil(MAX_PROFILE_PHOTO_BYTES / 3) * 4 + 64, { message: 'A imagem passa de 100 KB.' })
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, { message: 'Use PNG, JPG ou WebP.' }),
});
export type ProfilePhotoInput = z.infer<typeof profilePhotoInputSchema>;

export interface ProfilePhotoResponse {
  photoUpdatedAt: string;
}
