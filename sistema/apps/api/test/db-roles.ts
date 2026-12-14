/** Superuser connection: migrations, resets and raw assertions in tests. */
export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/effinance_test';

/** Login role the app uses in tests (mirrors `effinance_api` in production; also in vitest.config.ts). */
export const API_ROLE = 'effinance_api_test';
export const API_ROLE_PASSWORD = 'effinance_api_test';

/**
 * Least privilege of the API login on the tables outside RLS (mirror of docs/deploy-aws.md).
 * Only what the code issues: sessions/subscriptions/billing events are never deleted by the API
 * (ON DELETE cascades run as the table owner), and the audit trail is append-only.
 */
export const IDENTITY_GRANTS = {
  users: ['select', 'insert', 'update', 'delete'],
  workspaces: ['select', 'insert', 'update', 'delete'],
  workspace_members: ['select', 'insert', 'update', 'delete'],
  workspace_invites: ['select', 'insert', 'update', 'delete'],
  subscriptions: ['select', 'insert', 'update'],
  billing_events: ['select', 'insert', 'update'],
  sessions: ['select', 'insert', 'update'],
  password_resets: ['select', 'insert', 'update', 'delete'],
  audit_logs: ['select', 'insert'],
  // Open Finance webhooks (migration 0005): platform keys are written once; the webhook index is
  // only inserted (rows go away with the connection, by cascade); events get `processed_at`.
  platform_keys: ['select', 'insert'],
  open_finance_items: ['select', 'insert'],
  open_finance_events: ['select', 'insert', 'update'],
  // Profile photos (migration 0015): the person's data, one photo across workspaces, encrypted with a
  // platform key; replaced and removed by the person (and in cascade with the account).
  user_photos: ['select', 'insert', 'update', 'delete'],
  // Outgoing e-mail log (migration 0039): retried (update) and purged after 90 days (delete).
  email_log: ['select', 'insert', 'update', 'delete'],
} as const satisfies Record<string, readonly ('select' | 'insert' | 'update' | 'delete')[]>;

/** Tables outside RLS that the API reads/writes with its own login role. */
export const IDENTITY_TABLES = Object.keys(IDENTITY_GRANTS) as (keyof typeof IDENTITY_GRANTS)[];

/** Financial tables: only reachable through `SET LOCAL ROLE effinance_app` (RLS). */
export const TENANT_TABLES = [
  'categories',
  'accounts',
  'credit_cards',
  'goals',
  'goal_contributions',
  'contacts',
  'recurrences',
  'transactions',
  'import_batches',
  'bank_connections',
  'bank_connection_accounts',
  'import_tombstones',
  'client_fees',
  // Task module, phase 1 (migration 0011).
  'task_departments',
  'task_department_members',
  'task_categories',
  'tasks',
  'task_subtasks',
  'task_comments',
  // Task module, phase 2 (migration 0014).
  'recurring_tasks',
  'recurring_task_clients',
  'task_flow_templates',
  'task_flow_template_steps',
  'task_flows',
  'task_flow_steps',
  'task_events',
  'task_attachments',
  'task_notes',
  // Phase 3 (migration 0015): clients' documents, unions, agreements and their clients, the office.
  'client_documents',
  'unions',
  'union_conventions',
  'union_clients',
  'offices',
  // Generation marker of the recurring occurrences (migration 0018).
  'task_generation_state',
  'task_generation_marks',
  // Yearly fee adjustment in batch (migration 0021).
  'fee_adjustments',
  'fee_adjustment_items',
  // Catalog items an office removed from a regime's group (migration 0023).
  'regime_group_exclusions',
  // Client onboarding (migration 0025).
  'onboarding_templates',
  'onboarding_client_overrides',
  'onboarding_links',
  'onboarding_accesses',
  // Deliveries to clients (migration 0034).
  'delivery_templates',
  'task_deliveries',
  // 0042: Tabela de serviços, the charge of each concluded task, certificate renewal tasks.
  'service_prices',
  'task_charges',
  // Groups of companies (migration 0045).
  'client_groups',
  'client_group_members',
  'recurring_task_groups',
  // Boletos Bradesco em lote (migration 0046).
  'billing_settings',
  'boletos',
  'boleto_items',
  'boleto_files',
  'certificate_renewals',
  'task_delivery_events',
  // The office's Google Drive (migration 0035).
  'drive_connections',
  'drive_folders',
] as const;
