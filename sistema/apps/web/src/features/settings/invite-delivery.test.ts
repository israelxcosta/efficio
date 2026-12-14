import { describe, expect, it } from 'vitest';
import { inviteDeliveryBadge } from './invite-delivery';

describe('situação do envio do convite (dono, 14/12/2026)', () => {
  it('falhou: aviso com o motivo', () => {
    expect(inviteDeliveryBadge({ status: 'failed', error: '550 5.1.1 caixa inexistente', at: '2026-12-14T12:00:00Z' })).toEqual({
      label: 'Falha no envio',
      tone: 'danger',
      title: '550 5.1.1 caixa inexistente',
    });
  });

  it('tentando de novo e enviando', () => {
    expect(inviteDeliveryBadge({ status: 'retrying', error: 'timeout', at: '2026-12-14T12:00:00Z' })).toMatchObject({ label: 'Tentando de novo', tone: 'warning' });
    expect(inviteDeliveryBadge({ status: 'sending', error: null, at: '2026-12-14T12:00:00Z' })).toMatchObject({ label: 'Enviando', tone: 'neutral' });
  });

  it('enviado ou sem registro: sem aviso', () => {
    expect(inviteDeliveryBadge({ status: 'sent', error: null, at: '2026-12-14T12:00:00Z' })).toBeNull();
    expect(inviteDeliveryBadge(null)).toBeNull();
    expect(inviteDeliveryBadge(undefined)).toBeNull();
  });
});
