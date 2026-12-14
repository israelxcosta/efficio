import type { ClientGroup, ClientGroupInput } from '@effinance/shared';
import { pluralize } from '@/lib/utils';

/** "3 empresas · 2 recorrentes" (the recurring tasks only when there are any). */
export function groupRowText(g: Pick<ClientGroup, 'clientCount' | 'recurringCount'>): string {
  const parts = [pluralize(g.clientCount, 'empresa', 'empresas')];
  if (g.recurringCount > 0) parts.push(pluralize(g.recurringCount, 'recorrente', 'recorrentes'));
  return parts.join(' · ');
}

export function clientGroupPayload(form: { name: string; clientIds: string[] }): Required<ClientGroupInput> {
  return { name: form.name.trim(), clientIds: [...new Set(form.clientIds)] };
}
