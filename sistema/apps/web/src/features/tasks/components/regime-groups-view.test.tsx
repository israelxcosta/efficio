// Grupos por regime: the office's own tasks in the table and the collapsed "Removidas" with "Restaurar".
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RegimeGroupOwnTask } from '@effinance/shared';
import { TooltipProvider } from '@/components/ui/tooltip';
import { OwnTaskRow } from './regime-groups-view';

const wrap = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

const own: RegimeGroupOwnTask = {
  id: 'r9',
  name: 'Alvará',
  period: 'annual',
  department: { id: 'f', name: 'Fiscal' },
  active: true,
  regimes: ['simples_nacional'],
  catalogKey: null,
  dueDay: 31,
  dueMonth: 3,
  months: [3],
  targetDaysBefore: 0,
  nonBusinessDayRule: 'anticipate',
};

/** Every element of a (hook-free) tree, to reach the buttons' handlers. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

describe('own tasks of the group', () => {
  it('shows "Do escritório", "Em uso" and the "Excluir do regime" menu only for who can edit', () => {
    const html = wrap(<OwnTaskRow task={own} usesDepartments onOpenRecurring={() => {}} onExclude={() => {}} />);
    expect(html).toContain('Do escritório');
    expect(html).toContain('Em uso');
    expect(html).toContain('Fiscal');
    expect(html).toContain('aria-label="Ações de “Alvará”"');
    expect(wrap(<OwnTaskRow task={own} usesDepartments onOpenRecurring={() => {}} />)).not.toContain('Ações de');
  });
});
