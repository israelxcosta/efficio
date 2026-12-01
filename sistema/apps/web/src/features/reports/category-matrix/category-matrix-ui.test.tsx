// Relatórios › Categorias › "Evolução por categoria": the table renders the groups, the categories, the
// shares of the income, the result and the links to the month's transactions.
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CategoryMatrixCard } from './category-matrix-card';
import { EXPENSE, INCOME } from './test-fixtures';

vi.mock('@/lib/theme', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/theme')>()), useTone: () => (color: string) => color }));

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>{node}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('evolução por categoria (tabela)', () => {
  it('shows months, groups, categories, shares, average, total and the result', () => {
    const html = wrap(<CategoryMatrixCard income={INCOME} expense={EXPENSE} pending={false} from="2026-10-01" to="2026-12-31" />);
    for (const text of ['Evolução por categoria', 'Out/26 – Dez/26', 'Out/26', 'Nov/26', 'Dez/26', 'Média', 'Total', 'Receitas', 'Despesas', 'Resultado']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('Serviços prestados');
    expect(html).toContain('Moradia');
    expect(html).toContain('8.000,00');
    expect(html).toContain('16.000,00');
    expect(html).toContain('5.333,33'); // average over the 3 months with movement
    expect(html).toContain('51,4%'); // November's expenses as a share of its income
    expect(html).toContain('32,6%'); // Moradia's total as a share of the income
    expect(html).toContain('−212,03'); // October's result, true minus
    expect(html).toContain('+7.200,42');
    // A value opens the month's transactions of the category.
    expect(html).toContain('href="/contas-a-pagar?categoria=home&amp;data=2026-11-01"');
    expect(html).toContain('href="/contas-a-receber?categoria=svc&amp;data=2026-12-01"');
  });

  it('says so when the period has no movement', () => {
    const none = { ...INCOME, series: [], totals: [0, 0, 0], total: 0 };
    const html = wrap(<CategoryMatrixCard income={none} expense={{ ...none, type: 'expense' }} pending={false} from="2026-10-01" to="2026-12-31" />);
    expect(html).toContain('Sem lançamentos no período');
  });
});
