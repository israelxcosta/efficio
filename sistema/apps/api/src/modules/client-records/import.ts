// Importação do cadastro de clientes por CNPJ (dono, 13/12/2026). A planilha é lida por
// `parseClientImport` (packages/shared); aqui cada linha casa com um cliente do escritório pelo índice
// cego do CNPJ, os campos passam pelas regras do formulário (`clientRegistrationInputSchema`) e só o que
// difere do cadastro atual vira mudança. Os vencimentos atualizam o documento do mesmo tipo (o primeiro;
// observação e nome mantidos) ou criam um novo. Sem imports do Node (o demo roda este módulo).

import { and, eq, inArray } from 'drizzle-orm';
import {
  CLIENT_IMPORT_COLUMNS,
  clientRegistrationInputSchema,
  formatDateBR,
  MAX_CLIENT_DOCUMENTS,
  parseClientImport,
  TAX_REGIME_LABELS,
  type Client,
  type ClientImportPreviewResponse,
  type ClientImportPreviewRow,
  type TaxRegime,
} from '@effinance/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../db/client';
import { contacts } from '../../db/schema';
import type { FieldCipher } from '../../lib/crypto/field-cipher';
import { ValidationError } from '../../lib/errors';
import { getClient } from '../clients/service';
import { documentIndex } from '../contacts/service';

type RegistrationPatch = z.output<typeof clientRegistrationInputSchema>;
type RegistrationField = keyof RegistrationPatch;
type DocumentItem = { id?: string; kind: Client['documents'][number]['kind']; customName: string | null; expiresAt: string | null; note: string | null };

/** What the import does to one client (only lines without errors, with something to change). */
export interface ClientImportPlan {
  line: number;
  cnpj: string;
  clientId: string;
  clientName: string;
  /** Only the fields that change; null when the registration stays as it is. */
  registration: RegistrationPatch | null;
  /** The full list of documents after the import; null when no document changes. */
  documents: DocumentItem[] | null;
}

const headerOf = new Map(CLIENT_IMPORT_COLUMNS.flatMap((c) => (c.target === 'registration' ? [[c.field as string, c.header] as const] : [])));
const docHeader = new Map(CLIENT_IMPORT_COLUMNS.flatMap((c) => (c.target === 'document' ? [[c.kind as string, c.header] as const] : [])));

/** How a value shows in the preview. */
function shown(field: RegistrationField, value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length ? value.join(', ') : null;
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (field === 'taxRegime') return TAX_REGIME_LABELS[value as TaxRegime];
  if (field === 'openedAt') return formatDateBR(value as string);
  return String(value);
}

const same = (a: unknown, b: unknown) => (shown('name', a) ?? '') === (shown('name', b) ?? '');

export async function analyzeClientImport(
  db: DbExecutor,
  cipher: FieldCipher,
  workspaceId: string,
  content: string,
): Promise<{ preview: ClientImportPreviewResponse; plans: ClientImportPlan[] }> {
  let parsed: ReturnType<typeof parseClientImport>;
  try {
    parsed = parseClientImport(content);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Arquivo inválido');
  }

  // The office's clients of the CNPJs in the file (blind index: the CNPJ is stored encrypted).
  const valid = [...new Set(parsed.rows.filter((r) => r.cnpj.length === 14).map((r) => r.cnpj))];
  const hashes = new Map<string, string>();
  for (const cnpj of valid) hashes.set(await documentIndex(cipher, cnpj), cnpj);
  const found = hashes.size
    ? await db
        .select({ id: contacts.id, hash: contacts.documentHash })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.kind, 'client'), inArray(contacts.documentHash, [...hashes.keys()])))
    : [];
  const clientIdOf = new Map(found.map((r) => [hashes.get(r.hash!)!, r.id]));
  const loaded = new Map<string, Client>();

  const firstLine = new Map<string, number>();
  const rows: ClientImportPreviewRow[] = [];
  const plans: ClientImportPlan[] = [];
  for (const row of parsed.rows) {
    const errors = [...row.errors];
    // The CNPJ column comes first, so its errors lead the list; a repeated CNPJ joins them.
    if (row.cnpj && firstLine.has(row.cnpj)) errors.splice(errors.filter((e) => e.startsWith('CNPJ')).length, 0, `CNPJ: repetido na linha ${firstLine.get(row.cnpj)}`);
    else if (row.cnpj) firstLine.set(row.cnpj, row.line);

    const clientId = clientIdOf.get(row.cnpj);
    let client: Client | undefined;
    if (clientId) {
      client = loaded.get(clientId) ?? (await getClient(db, workspaceId, clientId, { fees: false }));
      loaded.set(clientId, client);
    }

    // The same rules as the client form, field by field.
    const checked = clientRegistrationInputSchema.safeParse(row.registration);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const field = String(issue.path[0] ?? '');
        errors.push(`${headerOf.get(field) ?? field}: ${issue.message}`);
      }
    }

    const changes: ClientImportPreviewRow['changes'] = [];
    let registration: RegistrationPatch | null = null;
    let documents: DocumentItem[] | null = null;
    if (client && checked.success) {
      const patch: Partial<Record<RegistrationField, unknown>> = {};
      for (const [field, value] of Object.entries(checked.data) as [RegistrationField, unknown][]) {
        if (value === undefined || field === 'document') continue;
        const current = (client as unknown as Record<string, unknown>)[field];
        if (same(current, value)) continue;
        patch[field] = value;
        changes.push({ column: headerOf.get(field) ?? field, from: shown(field, current), to: field === 'phone' || field === 'responsiblePhone' ? String(row.registration[field]) : shown(field, value)! });
      }
      // Rules that depend on what is stored (the PATCH of the registration checks them too).
      const regime = (patch.taxRegime as TaxRegime | undefined) ?? client.taxRegime;
      const annex = patch.simplesAnnex !== undefined ? patch.simplesAnnex : client.simplesAnnex;
      if (regime === 'simples_nacional' && !annex) errors.push('Anexo do Simples: informe o anexo para o regime Simples Nacional');
      const exempt = (patch.stateRegistrationExempt as boolean | undefined) ?? client.stateRegistrationExempt;
      if (exempt && patch.stateRegistration) errors.push('Inscrição estadual: a empresa está marcada como isenta');
      if (Object.keys(patch).length) registration = patch as RegistrationPatch;

      const list: DocumentItem[] = client.documents.map((d) => ({ id: d.id, kind: d.kind, customName: d.customName, expiresAt: d.expiresAt, note: d.note }));
      let touched = false;
      for (const doc of row.documents) {
        const existing = list.find((d) => d.kind === doc.kind);
        if (existing?.expiresAt === doc.expiresAt) continue;
        changes.push({ column: docHeader.get(doc.kind) ?? doc.kind, from: existing?.expiresAt ? formatDateBR(existing.expiresAt) : null, to: formatDateBR(doc.expiresAt) });
        if (existing) existing.expiresAt = doc.expiresAt;
        else list.push({ kind: doc.kind, customName: null, expiresAt: doc.expiresAt, note: null });
        touched = true;
      }
      if (list.length > MAX_CLIENT_DOCUMENTS) errors.push(`Documentos: máximo de ${MAX_CLIENT_DOCUMENTS} por empresa`);
      if (touched) documents = list;
    } else if (checked.success) {
      for (const doc of row.documents) changes.push({ column: docHeader.get(doc.kind) ?? doc.kind, from: null, to: formatDateBR(doc.expiresAt) });
    }

    rows.push({ line: row.line, cnpj: row.cnpj, client: client ? { id: client.id, name: client.name } : null, changes: client ? changes : [], errors });
    if (client && errors.length === 0 && (registration || documents)) {
      plans.push({ line: row.line, cnpj: row.cnpj, clientId: client.id, clientName: client.name, registration, documents });
    }
  }

  const summary = { ready: 0, unchanged: 0, notFound: 0, withErrors: 0 };
  for (const r of rows) {
    if (r.errors.length) summary.withErrors += 1;
    else if (!r.client) summary.notFound += 1;
    else if (r.changes.length === 0) summary.unchanged += 1;
    else summary.ready += 1;
  }
  return { preview: { rows, unknownHeaders: parsed.unknownHeaders, summary }, plans };
}
