// Deliveries to clients on the web (owner, 02/12/2026): the keys go where the caret is, the protocol reads
// in plain words, the public page refuses a malformed link without calling the API.

import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AUDIT_LABELS } from '@/features/settings/audit-labels';
import { insertAt } from './components/delivery-templates-tab';
import { eventLine } from './components/delivery-history';
import PublicDeliveryPage from './pages/public-delivery';

describe('deliveries', () => {
  it('inserts a key at the caret, replacing the selection', () => {
    expect(insertAt('Olá, !', '{cliente}', 5, 5)).toEqual({ value: 'Olá, {cliente}!', caret: 14 });
    expect(insertAt('abc', '{link}', 1, 2)).toEqual({ value: 'a{link}c', caret: 7 });
    expect(insertAt('abc', '{link}', null, null)).toEqual({ value: 'abc{link}', caret: 9 });
  });

  it('reads the protocol in plain words', () => {
    expect(eventLine({ kind: 'opened', fileName: null, at: '', device: 'mobile', browser: 'Safari', os: 'iOS', ip: null })).toBe('Abriu o link · celular · iOS · Safari');
    expect(eventLine({ kind: 'downloaded', fileName: 'holerite.pdf', at: '', device: 'desktop', browser: null, os: 'Windows', ip: null })).toBe(
      'Baixou holerite.pdf · computador · Windows',
    );
    expect(eventLine({ kind: 'downloaded', fileName: null, at: '', device: 'unknown', browser: null, os: null, ip: null })).toBe('Baixou um arquivo removido');
  });

  it('the public page refuses a malformed link', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/d/curto']}>
          <Routes>
            <Route path="/d/:token" element={<PublicDeliveryPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(html).toContain('Não foi possível abrir o link');
    expect(html).toContain('noindex');
  });

  it('the audit trail names the delivery actions', () => {
    for (const action of ['delivery.created', 'delivery.revoked', 'delivery.templates_updated']) expect(AUDIT_LABELS[action], action).toBeTruthy();
  });
});
