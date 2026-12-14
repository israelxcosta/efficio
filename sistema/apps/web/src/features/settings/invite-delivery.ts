import type { Invite } from '@effinance/shared';

/**
 * How the invite e-mail went, as a state notice on the invite row (owner, 14/12/2026: "o usuário disse que
 * não recebeu o convite"). Sent, or no record (older invites): nothing to show.
 */
export function inviteDeliveryBadge(
  delivery: Invite['delivery'],
): { label: string; tone: 'danger' | 'warning' | 'neutral'; title: string | undefined } | null {
  if (!delivery || delivery.status === 'sent') return null;
  if (delivery.status === 'failed') return { label: 'Falha no envio', tone: 'danger', title: delivery.error ?? undefined };
  if (delivery.status === 'retrying') return { label: 'Tentando de novo', tone: 'warning', title: delivery.error ?? undefined };
  return { label: 'Enviando', tone: 'neutral', title: undefined };
}
