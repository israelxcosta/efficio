// "Anexo obrigatório para concluir" (owner, 19/12/2026): the task sheet holds "Concluir tarefa" while an
// occurrence that requires an attachment has none; the recurring task's switch is the owner's alone.
import type { RecurringTask, TaskAttachment, TaskOccurrenceRef } from '@effinance/shared';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_REQUIRED_NOTICE, conclusionBlockedReason } from './actions';
import { emptyRecurringForm, recurringFormOf, recurringInputFromForm } from './components/recurring-sheet';
import { makeDetail } from './test-fixtures';

const occurrence = { recurringTaskId: 'r', origin: 'registry' } as TaskOccurrenceRef;
const file = { id: 'a', fileName: 'guia.pdf' } as TaskAttachment;

describe('conclusionBlockedReason', () => {
  it('holds an open task that requires an attachment and has none', () => {
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: true, status: 'todo' }))).toBe(ATTACHMENT_REQUIRED_NOTICE);
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: true, status: 'waiting_client' }))).toBe(ATTACHMENT_REQUIRED_NOTICE);
    expect(ATTACHMENT_REQUIRED_NOTICE).toBe('Anexe um documento para concluir');
  });

  it('frees it with an attachment, without the rule, or once it is not open', () => {
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: true, attachments: [file], attachmentCount: 1 }))).toBeNull();
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: false }))).toBeNull();
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: true, status: 'done' }))).toBeNull();
    expect(conclusionBlockedReason(makeDetail({ occurrence, requiresAttachment: true, status: 'canceled' }))).toBeNull();
  });
});

describe('recurring form: requireAttachment', () => {
  const recurring = {
    name: 'DAS',
    description: null,
    department: { id: 'd', name: 'Fiscal' },
    category: null,
    assignee: { id: 'u', name: 'Ana' },
    period: 'monthly',
    dueDay: 20,
    dueMonth: null,
    targetDaysBefore: 3,
    nonBusinessDayRule: 'anticipate',
    referenceOffset: 1,
    startCompetence: '2026-10',
    endCompetence: null,
    regimes: ['simples_nacional'],
    groupIds: [],
    clientIds: [],
    excludedClientIds: [],
    requireAttachment: true,
  } as unknown as RecurringTask;

  it('starts off and is sent as chosen', () => {
    expect(emptyRecurringForm('2026-10').requireAttachment).toBe(false);
    expect(recurringInputFromForm({ ...emptyRecurringForm('2026-10'), requireAttachment: true }).requireAttachment).toBe(true);
  });

  it('keeps the stored value when editing; a copy keeps it only for the owner', () => {
    expect(recurringFormOf(recurring).requireAttachment).toBe(true);
    expect(recurringFormOf(recurring, false, false).requireAttachment).toBe(true);
    expect(recurringFormOf(recurring, true, true).requireAttachment).toBe(true);
    expect(recurringFormOf(recurring, true, false).requireAttachment).toBe(false);
  });
});
