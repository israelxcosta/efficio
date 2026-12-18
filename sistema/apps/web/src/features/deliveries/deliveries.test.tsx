// Deliveries to clients on the web (owner, 02/12/2026): the keys go where the caret is, the protocol reads
// in plain words, the public page refuses a malformed link without calling the API.

import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AUDIT_LABELS } from '@/features/settings/audit-labels';
import { insertAt } from './components/delivery-templates-tab';
import { eventLine, reachedStep } from './components/delivery-history';
import PublicDeliveryPage from './pages/public-delivery';
import { allowedUrl, GOOGLE_CONSENT_HOSTS, WHATSAPP_HOSTS } from '@/lib/safe-url';

describe('deliveries', () => {
  it('inserts a key at the caret, replacing the selection', () => {
    expect(insertAt('Olá, !', '{cliente}', 5, 5)).toEqual({ value: 'Olá, {cliente}!', caret: 14 });
    expect(insertAt('abc', '{link}', 1, 2)).toEqual({ value: 'a{link}c', caret: 7 });
    expect(insertAt('abc', '{link}', null, null)).toEqual({ value: 'abc{link}', caret: 9 });
  });

  it('reads the protocol in plain words', () => {
    expect(
      eventLine({
        kind: 'opened',
        fileName: null,
        fileId: null,
        at: '',
        device: 'mobile',
        browser: 'Safari',
        os: 'iOS',
        ip: null,
      }),
    ).toBe('Abriu o link · celular · iOS · Safari');
    expect(
      eventLine({
        kind: 'downloaded',
        fileName: 'holerite.pdf',
        fileId: 'f1',
        at: '',
        device: 'desktop',
        browser: null,
        os: 'Windows',
        ip: null,
      }),
    ).toBe('Baixou holerite.pdf · computador · Windows');
    expect(
      eventLine({
        kind: 'downloaded',
        fileName: null,
        fileId: null,
        at: '',
        device: 'unknown',
        browser: null,
        os: null,
        ip: null,
      }),
    ).toBe('Baixou um arquivo removido');
  });

  it('shows the furthest step reached by the client', () => {
    const ev = (kind: 'opened' | 'downloaded', fileId: string | null) => ({
      kind,
      fileName: null,
      fileId,
      at: '',
      device: 'desktop' as const,
      browser: null,
      os: null,
      ip: null,
    });
    const files = [
      { id: 'a', name: 'a.pdf' },
      { id: 'b', name: 'b.pdf' },
      { id: 'c', name: 'c.pdf' },
    ];
    expect(reachedStep({ files, events: [] })).toBe('Enviado');
    expect(reachedStep({ files, events: [ev('opened', null)] })).toBe('Aberto');
    expect(
      reachedStep({
        files,
        events: [
          ev('downloaded', 'a'),
          ev('downloaded', 'a'),
          ev('downloaded', 'b'),
          ev('opened', null),
        ],
      }),
    ).toBe('Baixado 2 de 3');
    expect(reachedStep({ files, events: ['a', 'b', 'c'].map((id) => ev('downloaded', id)) })).toBe(
      'Baixado',
    );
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
    for (const action of ['delivery.created', 'delivery.revoked', 'delivery.templates_updated'])
      expect(AUDIT_LABELS[action], action).toBeTruthy();
  });

  it('only opens HTTPS addresses of WhatsApp and Google (audit 02/12/2026, W4)', () => {
    expect(allowedUrl('https://wa.me/5519996859637?text=oi', WHATSAPP_HOSTS)).toBe(
      'https://wa.me/5519996859637?text=oi',
    );
    expect(allowedUrl('https://chat.whatsapp.com/AbCdEf1234567890', WHATSAPP_HOSTS)).toBeTruthy();
    for (const bad of [
      'javascript:alert(1)',
      'http://wa.me/1',
      'https://wa.me.evil.com/1',
      'https://evil.com/wa.me',
      'https://u:p@wa.me/1',
      '',
      null,
    ]) {
      expect(allowedUrl(bad, WHATSAPP_HOSTS), String(bad)).toBeNull();
    }
    expect(
      allowedUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1', GOOGLE_CONSENT_HOSTS),
    ).toBeTruthy();
    expect(allowedUrl('https://accounts.google.com.evil.io/', GOOGLE_CONSENT_HOSTS)).toBeNull();
  });
});
