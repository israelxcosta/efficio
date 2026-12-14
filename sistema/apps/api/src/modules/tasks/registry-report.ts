// "Relatório cadastral" (owner, 08/12/2026; replaces the "Cadastro incompleto" card): the active
// clients' registration, organized — what is missing and in which companies, and the companies by tax
// regime. Presence only for the encrypted fields (never their values); the CNPJ is decrypted to list.
// The state registration does not count for exempt companies; the Simples code for Simples Nacional and
// MEI, the annex only for Simples Nacional.

import { and, asc, count, eq, sql } from 'drizzle-orm';
import { REGISTRY_PENDINGS, TAX_REGIMES, type RegistryPending, type RegistryReportResponse, type TaxRegime } from '@effinance/shared';
import { clientGroupMembers, clientGroups, contacts } from '../../db/schema';
import type { TaskContext } from './access';

export async function registryReport(ctx: TaskContext): Promise<RegistryReportResponse> {
  const rows = await ctx.db
    .select({
      id: contacts.id,
      name: contacts.name,
      document: contacts.document,
      taxRegime: contacts.taxRegime,
      stateRegistration: sql<boolean>`(${contacts.stateRegistration} is not null or ${contacts.stateRegistrationExempt})`,
      municipalRegistration: sql<boolean>`(${contacts.municipalRegistration} is not null)`,
      accountantPassword: sql<boolean>`(${contacts.accountantPassword} is not null)`,
      simplesAccessCode: sql<boolean>`(${contacts.simplesAccessCode} is not null)`,
      simplesAnnex: sql<boolean>`(${contacts.simplesAnnex} is not null)`,
      contacts: sql<boolean>`(coalesce(${contacts.email}, ${contacts.phone}, ${contacts.responsibleEmail}, ${contacts.responsiblePhone}, ${contacts.whatsappGroup}) is not null)`,
      hasCertificate: sql<boolean>`exists (select 1 from client_documents d where d.workspace_id = contacts.workspace_id and d.client_id = contacts.id and d.kind = 'digital_certificate')`,
      validCertificate: sql<boolean>`exists (select 1 from client_documents d where d.workspace_id = contacts.workspace_id and d.client_id = contacts.id and d.kind = 'digital_certificate' and (d.expires_at is null or d.expires_at >= ${ctx.today}::date))`,
    })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspaceId), eq(contacts.kind, 'client'), eq(contacts.status, 'active')))
    .orderBy(sql`lower(${contacts.name})`, asc(contacts.id));
  const items: RegistryReportResponse['items'] = [];
  const counts = new Map<RegistryPending, number>(REGISTRY_PENDINGS.map((k) => [k, 0]));
  const regimes = new Map<TaxRegime, number>(TAX_REGIMES.map((r) => [r, 0]));
  for (const r of rows) {
    const regime = (r.taxRegime ?? 'other') as TaxRegime;
    regimes.set(regime, (regimes.get(regime) ?? 0) + 1);
    const simples = regime === 'simples_nacional' || regime === 'mei';
    const missing: RegistryPending[] = [];
    if (!r.hasCertificate) missing.push('certificate_missing');
    else if (!r.validCertificate) missing.push('certificate_expired');
    if (!r.contacts) missing.push('contacts_missing');
    if (!r.stateRegistration) missing.push('state_registration_missing');
    if (!r.municipalRegistration) missing.push('municipal_registration_missing');
    if (!r.accountantPassword) missing.push('accountant_password_missing');
    if (simples && !r.simplesAccessCode) missing.push('simples_code_missing');
    if (regime === 'simples_nacional' && !r.simplesAnnex) missing.push('simples_annex_missing');
    for (const k of missing) counts.set(k, (counts.get(k) ?? 0) + 1);
    if (missing.length === 0) continue;
    const document = await ctx.cipher.decrypt('contacts', 'document', r.document).catch(() => null);
    items.push({ client: { id: r.id, name: r.name, document, taxRegime: regime }, missing });
  }
  // Active clients per group of companies (migration 0045), every group of the office.
  const groupRows = await ctx.db
    .select({ id: clientGroups.id, name: clientGroups.name, count: count(contacts.id) })
    .from(clientGroups)
    .leftJoin(
      clientGroupMembers,
      and(eq(clientGroupMembers.workspaceId, clientGroups.workspaceId), eq(clientGroupMembers.groupId, clientGroups.id)),
    )
    .leftJoin(
      contacts,
      and(eq(contacts.workspaceId, clientGroupMembers.workspaceId), eq(contacts.id, clientGroupMembers.clientId), eq(contacts.status, 'active')),
    )
    .where(eq(clientGroups.workspaceId, ctx.workspaceId))
    .groupBy(clientGroups.id, clientGroups.name)
    .orderBy(sql`lower(${clientGroups.name})`, asc(clientGroups.id));
  return {
    byGroup: groupRows.map((g) => ({ id: g.id, name: g.name, count: Number(g.count) })),
    active: rows.length,
    complete: rows.length - items.length,
    pendings: REGISTRY_PENDINGS.map((key) => ({ key, count: counts.get(key) ?? 0 })),
    byRegime: TAX_REGIMES.map((regime) => ({ regime, count: regimes.get(regime) ?? 0 })),
    items,
  };
}
