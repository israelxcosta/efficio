// Boletos Bradesco: the preview screen, the access to the tabs and the request of the preview.
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBRL, type BoletoPreview } from '@effinance/shared';
import { FINANCE_NAV_ITEMS, GESTAO_NAV_ITEMS } from '@/components/layout/nav';
import { settingsTabsFor } from '@/features/settings/pages/settings';
import { AUDIT_LABELS } from '@/features/settings/audit-labels';
import { fetchBoletoPreview, fetchClientOptions } from './api';
import { PreviewTable } from './components/generate-tab';

const item = (patch: Partial<BoletoPreview> & Pick<BoletoPreview, 'key'>): BoletoPreview => ({
  client: { id: 'c1', name: 'Padaria Pão Quente' },
  dueDate: '2027-01-10',
  amount: 150000,
  discount: 0,
  lines: [
    { transactionId: 't1', description: 'Honorário contábil 01/2027', amount: 120000 },
    { transactionId: 't2', description: 'Certificado digital', amount: 30000 },
  ],
  problems: [],
  ...patch,
});

const render = (items: BoletoPreview[], selected: string[] = [], expanded: string[] = []) =>
  renderToStaticMarkup(
    <PreviewTable items={items} selected={new Set(selected)} expanded={new Set(expanded)} onToggle={() => {}} onToggleAll={() => {}} onExpand={() => {}} />,
  );

describe('prévia dos boletos', () => {
  it('mostra o cliente, o vencimento, as descrições das linhas e o total', () => {
    const html = render([item({ key: 'c1:2027-01-10', discount: 5000 })], ['c1:2027-01-10'], ['c1:2027-01-10']);
    expect(html).toContain('Padaria Pão Quente');
    expect(html).toContain('10/01/2027');
    expect(html).toContain('Honorário contábil 01/2027');
    expect(html).toContain('Certificado digital');
    expect(html).toContain('2 itens');
    expect(html).toContain(formatBRL(150000));
    expect(html).toContain(formatBRL(5000));
  });

  it('linha com problema fica sem caixa de seleção e com o selo do problema', () => {
    const ok = item({ key: 'ok' });
    const noZip = item({ key: 'zip', client: { id: 'c2', name: 'Sem Cep Ltda' }, problems: ['no_zip'] });
    const html = render([ok, noZip]);
    expect(html).toContain('Sem CEP');
    // the header box + the ok row only
    expect(html.match(/role="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="Marcar Sem Cep Ltda');
    expect(html).toContain('aria-label="Marcar Padaria Pão Quente');
  });

  it('rotula cada problema', () => {
    const html = render([
      item({ key: 'a', problems: ['no_document', 'no_address'] }),
      item({ key: 'b', problems: ['past_due'] }),
    ]);
    for (const label of ['Sem CNPJ/CPF', 'Sem endereço', 'Vencido']) expect(html).toContain(label);
  });
});

describe('acesso', () => {
  it('a aba Cobrança só aparece para quem tem office', () => {
    expect(settingsTabsFor(true, true)).toContain('cobranca');
    expect(settingsTabsFor(true, false)).not.toContain('cobranca');
    expect(settingsTabsFor(false, false)).not.toContain('cobranca');
  });

  it('o item Boletos é do Financeiro, logo depois de Contas a receber', () => {
    const labels = FINANCE_NAV_ITEMS.map((i) => i.label);
    expect(labels[labels.indexOf('Contas a receber') + 1]).toBe('Boletos');
    expect(FINANCE_NAV_ITEMS.find((i) => i.label === 'Boletos')).toMatchObject({ to: '/boletos', keywords: 'bradesco remessa retorno cnab cobranca' });
    expect(GESTAO_NAV_ITEMS.some((i) => i.to === '/boletos')).toBe(false);
  });
});

describe('fetchBoletoPreview', () => {
  const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [], total: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('manda from, to e clientIds na query, nunca "?" no caminho', async () => {
    await fetchBoletoPreview({ from: '2027-01-01', to: '2027-01-31', clientIds: ['a', 'b'] });
    const url = new URL(fetchMock.mock.calls[0]![0], 'https://efficio.test');
    expect(url.pathname).toBe('/api/boletos/preview');
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: '2027-01-01', to: '2027-01-31', clientIds: 'a,b' });
  });

  it('sem clientes escolhidos não manda clientIds (todos)', async () => {
    await fetchBoletoPreview({ from: '2027-01-01', to: '2027-01-31', clientIds: [] });
    const url = new URL(fetchMock.mock.calls[0]![0], 'https://efficio.test');
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });
});

describe('empresas do seletor', () => {
  const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 'c1', name: 'Padaria' }], total: 1, page: 1, pageSize: 30 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('manda o texto digitado como search para a API', async () => {
    await expect(fetchClientOptions('pão')).resolves.toEqual([{ id: 'c1', name: 'Padaria' }]);
    const url = new URL(fetchMock.mock.calls[0]![0], 'https://efficio.test');
    expect(url.pathname).toBe('/api/clients');
    expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'active', pageSize: '30', search: 'pão' });
  });

  it('sem texto não manda search', async () => {
    await fetchClientOptions('');
    const url = new URL(fetchMock.mock.calls[0]![0], 'https://efficio.test');
    expect(url.searchParams.has('search')).toBe(false);
  });
});

describe('remessa recusada', () => {
  it('a ação de auditoria tem rótulo em pt-BR', () => {
    expect(AUDIT_LABELS['boletos.remessa_rejected']).toBe('Remessa recusada pelo banco');
  });
});
