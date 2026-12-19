// The audit's balloon over the client name: the lines (label, what shows, what a click copies) and the
// rendered card with the summary already in the cache.
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { TaskClientSummary } from '@effinance/shared';
import { qk } from '@/lib/query-keys';
import { clientInfoLines, documentLabel, EMPTY_VALUE } from './client-info';
import { ClientInfoBody } from './components/client-info-card';

const ID = '0b9f3c1e-2a4d-4c55-8e21-7d3a9b1c2e4f';
const seed = { legalName: 'Padaria Pão Dourado Ltda', document: '11222333000181', taxRegime: 'simples_nacional' as const };
const summary: TaskClientSummary = {
  id: ID,
  name: 'Padaria Pão Dourado Ltda',
  legalName: 'Padaria Pão Dourado Ltda',
  document: '11222333000181',
  taxRegime: 'simples_nacional',
  simplesAnnex: 'III',
  stateRegistration: '110.042.490.114',
  stateRegistrationExempt: false,
  municipalRegistration: ' 4.567.890-1 ',
};

describe('clientInfoLines', () => {
  it('shows the numbers formatted and copies only their digits; regime and annex as text', () => {
    const lines = clientInfoLines(seed, summary);
    expect(lines.map((l) => [l.label, l.value, l.copy])).toEqual([
      ['CNPJ', '11.222.333/0001-81', '11222333000181'],
      ['Regime', 'Simples Nacional', 'Simples Nacional'],
      ['Anexo', 'III (Serviços)', 'Anexo III'],
      ['Inscrição estadual', '110.042.490.114', '110042490114'],
      ['Inscrição municipal', '4.567.890-1', '45678901'],
    ]);
  });

  it('a CPF is labelled and formatted as such', () => {
    expect(documentLabel('52998224725')).toBe('CPF');
    const [doc] = clientInfoLines({ ...seed, document: '52998224725' }, null);
    expect(doc).toMatchObject({ label: 'CPF', value: '529.982.247-25', copy: '52998224725' });
  });

  it('empty fields show a dash and copy nothing; exempt shows "Isenta"; no annex line outside the Simples', () => {
    const lines = clientInfoLines(seed, {
      ...summary,
      taxRegime: 'presumed_profit',
      simplesAnnex: null,
      stateRegistration: null,
      stateRegistrationExempt: true,
      municipalRegistration: '  ',
    });
    expect(lines.map((l) => l.key)).toEqual(['document', 'regime', 'state', 'municipal']);
    expect(lines[1]).toMatchObject({ value: 'Lucro Presumido' });
    expect(lines[2]).toMatchObject({ value: 'Isenta', copy: null });
    expect(lines[3]).toMatchObject({ value: EMPTY_VALUE, copy: null });
    // A registration typed without any digit shows as typed and copies nothing.
    expect(clientInfoLines(seed, { ...summary, municipalRegistration: 'Não possui' }).at(-1)).toMatchObject({ value: 'Não possui', copy: null });
    // Simples without an annex: the line stays, empty.
    expect(clientInfoLines(seed, { ...summary, simplesAnnex: null }).find((l) => l.key === 'annex')).toMatchObject({ value: EMPTY_VALUE, copy: null });
  });

  it('while loading, only what the audit knows', () => {
    expect(clientInfoLines(seed, null).map((l) => l.key)).toEqual(['document', 'regime']);
    expect(clientInfoLines({ ...seed, document: '' }, null)[0]).toMatchObject({ value: EMPTY_VALUE, copy: null });
  });
});

function body(cached: TaskClientSummary | null) {
  const qc = new QueryClient();
  if (cached) qc.setQueryData(qk.taskClientSummary(ID), cached);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <ClientInfoBody client={{ id: ID, ...seed }} />
    </QueryClientProvider>,
  );
}

describe('ClientInfoBody', () => {
  it('each filled value is a copy button; an empty one is plain text', () => {
    const html = body({ ...summary, municipalRegistration: null });
    expect(html).toContain('aria-label="Copiar Razão social: Padaria Pão Dourado Ltda"');
    expect(html).toContain('aria-label="Copiar CNPJ: 11.222.333/0001-81"');
    expect(html).toContain('aria-label="Copiar Inscrição estadual: 110.042.490.114"');
    expect(html).not.toContain('Copiar Inscrição municipal');
    expect(html).toContain('Inscrição municipal');
    expect(html).not.toContain('animate-shimmer');
  });

  it('loading: the document and the regime from the audit, placeholders for the rest', () => {
    const html = body(null);
    expect(html).toContain('11.222.333/0001-81');
    expect(html).toContain('animate-shimmer');
    expect(html).toContain('aria-busy="true"');
  });
});
