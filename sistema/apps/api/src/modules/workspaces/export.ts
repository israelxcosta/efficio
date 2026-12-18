// LGPD data portability: every record of the workspace, decrypted, as JSON.

import { and, asc, eq, getTableColumns } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client';
import {
  accounts,
  categories,
  clientDocuments,
  clientFees,
  feeAdjustmentItems,
  feeAdjustments,
  contacts,
  creditCards,
  goalContributions,
  goals,
  recurrences,
  recurringTaskClients,
  billingSettings,
  boletoFiles,
  boletoItems,
  boletos,
  clientGroups,
  clientGroupMembers,
  recurringTaskGroups,
  recurringTasks,
  taskAttachments,
  taskCategories,
  taskComments,
  taskDepartmentMembers,
  taskDepartments,
  taskEvents,
  taskFlowSteps,
  taskFlowTemplateSteps,
  taskFlowTemplates,
  taskFlows,
  taskNotes,
  taskSubtasks,
  tasks,
  transactions,
  offices,
  onboardingAccesses,
  onboardingClientOverrides,
  onboardingLinks,
  deliveryTemplates,
  taskDeliveries,
  taskDeliveryEvents,
  driveConnections,
  driveFolders,
  onboardingTemplates,
  unionClients,
  unionConventions,
  unions,
  userPhotos,
  workspaces,
  servicePrices,
  taskCharges,
  certificateRenewals,
} from '../../db/schema';
import { platformDecryptBytes } from '../../lib/crypto/platform-keys';
import { toDataUri } from '../../lib/images';
import { PHOTO_KEY } from '../profile/service';
import { getCipher } from '../../lib/crypto/keyring';
import { withTenant } from '../../lib/tenant';
import { CONTACT_ALL_ENCRYPTED_FIELDS } from '../contacts/service';
import { openBillingRow } from '../boletos/settings';
import { exportOpenFinance } from '../open-finance/service';
import {
  ATTACHMENT_NAME,
  decryptTaskText,
  EVENT_NOTE,
  FLOW_STEP_DESCRIPTION,
  NOTE_CONTENT,
  NOTE_TITLE,
  RECURRING_DESCRIPTION,
  TASK_COMMENT_TEXT,
  TASK_DESCRIPTION,
  TEMPLATE_DESCRIPTION,
  TEMPLATE_STEP_DESCRIPTION,
} from '../tasks/encrypted-text';
import { getSubscriptionRow, listMembers } from './service';
import { summarizeSubscription } from '../billing/entitlements';
import type { Access } from './access';

/**
 * Encrypted columns of `contacts` added in phase 3: the responsible's CPF and the clients' accesses.
 * Decision (spec §13.8, documented in docs/api.md): the owner's export carries them decrypted — it is
 * the portability of the workspace's own data, owner-only, rate-limited and audited (`data.exported`
 * with `includesCredentials`); leaving them out would make the export useless to migrate the office.
 */
const CONTACT_PHASE3_ENCRYPTED = ['responsibleDocument', 'simplesAccessCode', 'accountantPassword'] as const;
const UNION_ENCRYPTED = ['responsibleName', 'responsibleEmail', 'responsiblePhone', 'notes'] as const;
const OFFICE_ENCRYPTED = ['responsibleDocument', 'responsibleEmail', 'responsiblePhone', 'pixKey'] as const;
/**
 * Client onboarding (migration 0025): the reading confirmation's name and CPF are decrypted like the
 * other personal data of the export (the responsible's CPF above); the token hash never leaves.
 */
const ONBOARDING_LINK_ENCRYPTED = ['recipientName', 'recipientTo', 'confirmedName', 'confirmedCpf'] as const;
const DELIVERY_ENCRYPTED = ['recipientName', 'recipientTo'] as const;
/** History entries without `seq` (a sequence shared by every workspace). */
const { seq: _seq, ...eventColumns } = getTableColumns(taskEvents);

export async function exportWorkspace(db: DbExecutor, access: Access, billingEnabled: boolean) {
  const cipher = await getCipher(access.workspaceId);
  // The requester's own profile photo (others' photos are theirs: never in someone else's export).
  const [photo] = await db.select().from(userPhotos).where(eq(userPhotos.userId, access.userId));
  const profilePhoto = photo
    ? {
        contentType: photo.contentType,
        updatedAt: photo.updatedAt,
        dataUri: toDataUri(photo.contentType, await platformDecryptBytes(db, PHOTO_KEY, access.userId, photo.content), null),
      }
    : null;
  const [[workspace], members, subscription] = await Promise.all([
    db
      .select({ id: workspaces.id, name: workspaces.name, kind: workspaces.kind, createdAt: workspaces.createdAt })
      .from(workspaces)
      .where(eq(workspaces.id, access.workspaceId)),
    listMembers(db, access),
    getSubscriptionRow(db, access.workspaceId),
  ]);

  const data = await withTenant(db, access.workspaceId, async (tx) => {
    const [cats, accs, cards, goalRows, contributionRows, contactRows, feeRows, seriesRows, txRows, adjustmentRows, adjustmentItemRows, priceRows, chargeRows, renewalRows] = await Promise.all([
      tx.select().from(categories).orderBy(asc(categories.createdAt)),
      tx.select().from(accounts).orderBy(asc(accounts.createdAt)),
      tx.select().from(creditCards).orderBy(asc(creditCards.createdAt)),
      tx.select().from(goals).orderBy(asc(goals.createdAt)),
      tx.select().from(goalContributions).orderBy(asc(goalContributions.date)),
      tx.select().from(contacts).orderBy(asc(contacts.name)),
      tx.select().from(clientFees).orderBy(asc(clientFees.clientId), asc(clientFees.periodIndex)),
      tx.select().from(recurrences).orderBy(asc(recurrences.createdAt)),
      tx.select().from(transactions).orderBy(asc(transactions.date), asc(transactions.createdAt)),
      // Fee adjustment batches and their per-client items (audit 30/11/2026, D6).
      tx.select().from(feeAdjustments).orderBy(asc(feeAdjustments.createdAt)),
      tx.select().from(feeAdjustmentItems).orderBy(asc(feeAdjustmentItems.adjustmentId), asc(feeAdjustmentItems.createdAt)),
      // Migration 0042 (audit 08/12/2026, B1): Tabela de serviços, the charges of concluded tasks, certificate renewals.
      tx.select().from(servicePrices).orderBy(asc(servicePrices.createdAt)),
      tx.select().from(taskCharges).orderBy(asc(taskCharges.createdAt)),
      tx.select().from(certificateRenewals).orderBy(asc(certificateRenewals.createdAt)),
    ]);
    const decrypt = (table: string, column: string, value: string | null) => cipher.decrypt(table, column, value);
    // Connections and import batches: metadata only (no aggregator ids, blind indexes or cursors).
    const integrations = await exportOpenFinance(tx);
    // Task module (migration 0011): registries, tasks with their subtasks and comments (authorship as
    // recorded: user id and the name at the time; descriptions and comments decrypted, migration 0013).
    const [departments, departmentMembers, taskCats, taskRows, subtaskRows, commentRows] =
      await Promise.all([
        tx.select().from(taskDepartments).orderBy(asc(taskDepartments.createdAt)),
        tx.select().from(taskDepartmentMembers).orderBy(asc(taskDepartmentMembers.createdAt)),
        tx.select().from(taskCategories).orderBy(asc(taskCategories.createdAt)),
        tx.select().from(tasks).orderBy(asc(tasks.createdAt), asc(tasks.id)),
        tx.select().from(taskSubtasks).orderBy(asc(taskSubtasks.createdAt), asc(taskSubtasks.id)),
        tx.select().from(taskComments).orderBy(asc(taskComments.createdAt), asc(taskComments.id)),
      ]);
    // Phase 3 (migration 0015): clients' documents, unions with their agreements and clients, the office
    // (images as data URIs, the template blocks as stored; null = factory).
    const [documentRows, unionRows, cycleRows, unionClientRows, [officeRow]] = await Promise.all([
      tx.select().from(clientDocuments).orderBy(asc(clientDocuments.clientId), asc(clientDocuments.createdAt)),
      tx.select().from(unions).orderBy(asc(unions.name)),
      tx.select().from(unionConventions).orderBy(asc(unionConventions.unionId), asc(unionConventions.year)),
      tx.select().from(unionClients).orderBy(asc(unionClients.unionId), asc(unionClients.clientId)),
      tx.select().from(offices),
    ]);
    // Client onboarding (migration 0025): the office's template, each client's adjustment, the links sent
    // (without the token hash), their accesses (IP already truncated, device) and reading confirmations.
    const [onboardingTemplateRows, onboardingOverrideRows, onboardingLinkRows, onboardingAccessRows] = await Promise.all([
      tx.select().from(onboardingTemplates),
      tx.select().from(onboardingClientOverrides).orderBy(asc(onboardingClientOverrides.clientId)),
      tx.select().from(onboardingLinks).orderBy(asc(onboardingLinks.clientId), asc(onboardingLinks.createdAt)),
      tx.select().from(onboardingAccesses).orderBy(asc(onboardingAccesses.linkId), asc(onboardingAccesses.accessedAt)),
    ]);
    const onboarding = {
      onboardingTemplate: onboardingTemplateRows[0] ?? null,
      onboardingClientOverrides: onboardingOverrideRows,
      onboardingLinks: await Promise.all(
        onboardingLinkRows.map(({ tokenHash: _token, ...r }) => cipher.decryptFields('onboarding_links', r, ONBOARDING_LINK_ENCRYPTED)),
      ),
      onboardingAccesses: onboardingAccessRows,
    };
    // Deliveries to clients (migration 0034): the templates, each delivery (without the token hash) and
    // its protocol of openings and downloads (IP already truncated).
    const [deliveryTemplateRows, deliveryRows, deliveryEventRows] = await Promise.all([
      tx.select().from(deliveryTemplates),
      tx.select().from(taskDeliveries).orderBy(asc(taskDeliveries.taskId), asc(taskDeliveries.createdAt)),
      tx.select().from(taskDeliveryEvents).orderBy(asc(taskDeliveryEvents.deliveryId), asc(taskDeliveryEvents.at)),
    ]);
    // The Google Drive connection (never the refresh token) and the folders the app created.
    const [driveRows, driveFolderRows] = await Promise.all([tx.select().from(driveConnections), tx.select().from(driveFolders).orderBy(asc(driveFolders.path))]);
    const drive = {
      driveConnection: driveRows[0]
        ? await (async () => {
            const { refreshToken: _token, ...r } = driveRows[0]!;
            return { ...r, accountEmail: await decrypt('drive_connections', 'accountEmail', r.accountEmail) };
          })()
        : null,
      driveFolders: driveFolderRows,
    };
    const deliveries = {
      deliveryTemplates: deliveryTemplateRows[0] ?? null,
      taskDeliveries: await Promise.all(deliveryRows.map(({ tokenHash: _token, ...r }) => cipher.decryptFields('task_deliveries', r, DELIVERY_ENCRYPTED))),
      taskDeliveryEvents: deliveryEventRows,
    };
    const phase3 = {
      clientDocuments: await Promise.all(
        documentRows.map(async (r) => ({ ...r, note: await decrypt('client_documents', 'note', r.note) })),
      ),
      unions: await Promise.all(unionRows.map((r) => cipher.decryptFields('unions', r, UNION_ENCRYPTED))),
      unionConventions: await Promise.all(cycleRows.map(async (r) => ({ ...r, note: await decrypt('union_conventions', 'note', r.note) }))),
      unionClients: unionClientRows,
      office: officeRow
        ? await (async () => {
            const { logo, contractWatermark, ...rest } = await cipher.decryptFields('offices', officeRow, OFFICE_ENCRYPTED);
            return {
              ...rest,
              logo: logo && officeRow.logoType ? toDataUri(officeRow.logoType, logo, null) : null,
              contractWatermark: contractWatermark && officeRow.contractWatermarkType ? toDataUri(officeRow.contractWatermarkType, contractWatermark, null) : null,
            };
          })()
        : null,
    };
    // Phase 2 (migration 0014): recurring tasks, processes and templates, the history of each task,
    // attachment metadata (the files are downloaded one by one: a JSON with every file in base64 could
    // reach gigabytes) and the requester's own notes (notes are private: never someone else's).
    const [recurringRows, recurringClientRows, templateRows, templateStepRows, flowRows, flowStepRows, eventRows, attachmentRows, noteRows] =
      await Promise.all([
        tx.select().from(recurringTasks).orderBy(asc(recurringTasks.createdAt)),
        tx.select().from(recurringTaskClients).orderBy(asc(recurringTaskClients.recurringTaskId), asc(recurringTaskClients.clientId)),
        tx.select().from(taskFlowTemplates).orderBy(asc(taskFlowTemplates.createdAt)),
        tx.select().from(taskFlowTemplateSteps).orderBy(asc(taskFlowTemplateSteps.templateId), asc(taskFlowTemplateSteps.position)),
        tx.select().from(taskFlows).orderBy(asc(taskFlows.createdAt)),
        tx.select().from(taskFlowSteps).orderBy(asc(taskFlowSteps.flowId), asc(taskFlowSteps.position)),
        // In order, without `seq`: it is a global sequence (it would tell how many events every office wrote).
        tx.select(eventColumns).from(taskEvents).orderBy(asc(taskEvents.seq)),
        tx
          .select({
            id: taskAttachments.id,
            taskId: taskAttachments.taskId,
            fileName: taskAttachments.fileName,
            contentType: taskAttachments.contentType,
            sizeBytes: taskAttachments.sizeBytes,
            uploadedBy: taskAttachments.uploadedBy,
            uploadedByName: taskAttachments.uploadedByName,
            createdAt: taskAttachments.createdAt,
          })
          .from(taskAttachments)
          .orderBy(asc(taskAttachments.createdAt)),
        tx
          .select()
          .from(taskNotes)
          .where(and(eq(taskNotes.workspaceId, access.workspaceId), eq(taskNotes.userId, access.userId)))
          .orderBy(asc(taskNotes.createdAt)),
      ]);
    // Groups of companies (migration 0045): the groups, their clients and the recurring tasks that target them.
    const [groupRows, groupMemberRows, recurringGroupRows] = await Promise.all([
      tx.select().from(clientGroups).orderBy(asc(clientGroups.name)),
      tx.select().from(clientGroupMembers).orderBy(asc(clientGroupMembers.groupId), asc(clientGroupMembers.clientId)),
      tx.select().from(recurringTaskGroups).orderBy(asc(recurringTaskGroups.recurringTaskId), asc(recurringTaskGroups.groupId)),
    ]);
    // Boletos (migration 0046): the settings, boletos and their items, and the files without their CNAB `content`.
    const [billingRows, boletoRows, boletoItemRows, boletoFileRows] = await Promise.all([
      tx.select().from(billingSettings),
      tx.select().from(boletos).orderBy(asc(boletos.nossoNumero)),
      tx.select().from(boletoItems).orderBy(asc(boletoItems.boletoId), asc(boletoItems.id)),
      tx
        .select({
          id: boletoFiles.id,
          kind: boletoFiles.kind,
          name: boletoFiles.name,
          sequence: boletoFiles.sequence,
          sha256: boletoFiles.sha256,
          summary: boletoFiles.summary,
          createdByName: boletoFiles.createdByName,
          createdAt: boletoFiles.createdAt,
        })
        .from(boletoFiles)
        .orderBy(asc(boletoFiles.createdAt)),
    ]);
    return {
      categories: cats,
      accounts: accs,
      creditCards: cards,
      goals: await Promise.all(goalRows.map(async (g) => ({ ...g, notes: await decrypt('goals', 'notes', g.notes) }))),
      goalContributions: await Promise.all(
        contributionRows.map(async (c) => ({ ...c, note: await decrypt('goal_contributions', 'note', c.note) })),
      ),
      contacts: await Promise.all(
        contactRows.map(async ({ documentHash: _hash, responsibleNameHash: _nameHash, ...c }) =>
          cipher.decryptFields('contacts', c, [...CONTACT_ALL_ENCRYPTED_FIELDS, ...CONTACT_PHASE3_ENCRYPTED]),
        ),
      ),
      // Fee periods (honorários): dates derive from the client's contract start + period index.
      clientFees: feeRows,
      feeAdjustments: adjustmentRows.map((a) => ({ ...a, items: adjustmentItemRows.filter((i) => i.adjustmentId === a.id) })),
      servicePrices: priceRows,
      taskCharges: chargeRows,
      certificateRenewals: renewalRows,
      recurrences: await Promise.all(
        seriesRows.map(async (r) => ({
          ...r,
          template: { ...r.template, notes: await decrypt('transactions', 'notes', r.template.notes) },
        })),
      ),
      // externalId is the source's identifier (FITID / aggregator transaction id): not exported.
      transactions: await Promise.all(
        txRows.map(async ({ externalId: _external, ...t }) => ({ ...t, notes: await decrypt('transactions', 'notes', t.notes) })),
      ),
      ...integrations,
      taskDepartments: departments,
      taskDepartmentMembers: departmentMembers,
      taskCategories: taskCats,
      tasks: await Promise.all(
        taskRows.map(async (t) => ({ ...t, description: await decryptTaskText(cipher, TASK_DESCRIPTION, t.description) })),
      ),
      taskSubtasks: subtaskRows,
      taskComments: await Promise.all(
        commentRows.map(async (c) => ({ ...c, text: await decryptTaskText(cipher, TASK_COMMENT_TEXT, c.text) })),
      ),
      recurringTasks: await Promise.all(
        recurringRows.map(async (r) => ({ ...r, description: await decryptTaskText(cipher, RECURRING_DESCRIPTION, r.description) })),
      ),
      recurringTaskClients: recurringClientRows,
      // Agency/account/convênio decrypted like the other fields (boletos/settings.ts, audit 15/12 M1).
      billingSettings: await Promise.all(billingRows.map((r) => openBillingRow(cipher, r))),
      boletos: boletoRows,
      boletoItems: boletoItemRows,
      boletoFiles: boletoFileRows,
      clientGroups: groupRows,
      clientGroupMembers: groupMemberRows,
      recurringTaskGroups: recurringGroupRows,
      taskFlowTemplates: await Promise.all(
        templateRows.map(async (r) => ({ ...r, description: await decryptTaskText(cipher, TEMPLATE_DESCRIPTION, r.description) })),
      ),
      taskFlowTemplateSteps: await Promise.all(
        templateStepRows.map(async (r) => ({ ...r, description: await decryptTaskText(cipher, TEMPLATE_STEP_DESCRIPTION, r.description) })),
      ),
      taskFlows: flowRows,
      taskFlowSteps: await Promise.all(
        flowStepRows.map(async (r) => ({ ...r, description: await decryptTaskText(cipher, FLOW_STEP_DESCRIPTION, r.description) })),
      ),
      taskEvents: await Promise.all(eventRows.map(async (r) => ({ ...r, note: await decryptTaskText(cipher, EVENT_NOTE, r.note) }))),
      taskAttachments: await Promise.all(
        attachmentRows.map(async (r) => ({ ...r, fileName: await decryptTaskText(cipher, ATTACHMENT_NAME, r.fileName) })),
      ),
      ...phase3,
      ...onboarding,
      ...deliveries,
      ...drive,
      taskNotes: await Promise.all(
        noteRows.map(async (r) => ({
          ...r,
          title: await decryptTaskText(cipher, NOTE_TITLE, r.title),
          content: await decryptTaskText(cipher, NOTE_CONTENT, r.content),
        })),
      ),
    };
  });

  return {
    format: 'effinance-export/v1',
    exportedAt: new Date().toISOString(),
    workspace,
    subscription: summarizeSubscription(subscription, billingEnabled),
    members: members.map(({ isYou: _you, ...m }) => m),
    profilePhoto,
    ...data,
  };
}
