// Relatórios › Evolução: the bridge of the monthly fee over the window with who came in and who left,
// the month-by-month table and the count axes of the portfolio charts.
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { formatBRL } from '@effinance/shared';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EvolutionBridgeView } from './evolution-bridge';
import { countAxis, movesAxis } from './evolution-charts';
import { evolutionRows } from './evolution-logic';
import { EvolutionTableView } from './evolution-table';
import { evolutionMonth, m, still, withLists } from './test-fixtures';

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <TooltipProvider>{node}</TooltipProvider>
    </MemoryRouter>,
  );

describe('honorário mensal no período', () => {
  it('builds the bridge of the window with who came in and who left', () => {
    const html = wrap(<EvolutionBridgeView months={[withLists.aug, withLists.sepChurn, withLists.oct]} reference="2026-10" />);
    expect(html).toContain('Honorário mensal no período');
    expect(html).toContain('Ago/26');
    expect(html).toContain('Out/26');
    expect(html).toContain('Novos (1)');
    expect(html).toContain('Encerrados (1)');
    expect(html).toContain('Quem entrou');
    expect(html).toContain('Grande Cliente');
    expect(html).toContain(`+${formatBRL(200_000)}`);
    expect(html).toContain('Quem saiu');
    expect(html).toContain('Devedora');
    expect(html).toContain(`−${formatBRL(50_000)}`);
    // Text stays in ink: the colour is on the squares.
    expect(html).not.toMatch(/text-(danger|success)/);
  });

  it('stops at the reference month and leaves out empty lists', () => {
    const html = wrap(<EvolutionBridgeView months={[withLists.aug, withLists.sepChurn, withLists.oct]} reference="2026-09" />);
    expect(html).toContain('Set/26');
    expect(html).not.toContain('Grande Cliente');
    expect(html).not.toContain('Quem entrou');
    expect(wrap(<EvolutionBridgeView months={[withLists.sep, still]} reference="2026-10" />)).not.toContain('Quem');
  });

  it('shows the first 5 of a list and says how many more', () => {
    const many = evolutionMonth({
      month: '2026-10',
      recurringFees: 800_000,
      newList: Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, name: `Cliente ${i + 1}`, fee: 100_000 - i })),
    });
    const html = wrap(<EvolutionBridgeView months={[withLists.sep, many]} reference="2026-10" />);
    expect(html).toContain('Cliente 5');
    expect(html).not.toContain('Cliente 6');
    expect(html).toContain('+ 2');
  });

  it('has no bridge for the first month of the window', () => {
    expect(wrap(<EvolutionBridgeView months={m} reference="2026-08" />)).toContain('Sem o mês anterior na janela');
  });
});

describe('mês a mês', () => {
  it('renders a semantic month-by-month table, newest first, with signs', () => {
    const html = wrap(<EvolutionTableView rows={evolutionRows(m)} active="2026-10" onPick={() => {}} />);
    expect(html).toMatch(/<table[\s\S]*<th[^>]*>Mês<\/th>/);
    expect(html.indexOf('Out/26')).toBeLessThan(html.indexOf('Set/26'));
    expect(html).toContain('−1');
    expect(html).toContain('parcial');
    expect(html).toContain(`−${formatBRL(30_000)}`);
    expect(html).toContain('aria-label="caiu"');
    // No "Variação" nor "% recebido" columns, and no coloured text.
    expect(html).not.toContain('% recebido');
    expect(html).not.toMatch(/>Variação</);
    expect(html).not.toMatch(/text-(danger|success)/);
  });

  it('marks the reference month and leaves the changes of the oldest one empty', () => {
    const html = wrap(<EvolutionTableView rows={evolutionRows(m)} active="2026-09" onPick={() => {}} />);
    expect(html).toMatch(/aria-current="true"[\s\S]*?Set\/26/);
    expect(html).toContain('(referência)');
    const august = html.slice(html.indexOf('Ago/26'), html.indexOf('</tr>', html.indexOf('Ago/26')));
    expect(august).toContain('—');
  });
});

describe('count axis of "Carteira mês a mês"', () => {
  it('uses whole steps that hold the base and the moves', () => {
    expect(countAxis([9, 8, 1, -1, 0])).toEqual({ domain: [-3, 9], ticks: [-3, 0, 3, 6, 9] });
    expect(countAxis([12, 4, -1])).toEqual({ domain: [-3, 12], ticks: [-3, 0, 3, 6, 9, 12] });
    expect(countAxis([1, 0])).toEqual({ domain: [0, 2], ticks: [0, 1, 2] });
    expect(countAxis([0])).toEqual({ domain: [0, 3], ticks: [0, 1, 2, 3] });
    expect(countAxis([7, 9, 8], 4)).toEqual({ domain: [0, 9], ticks: [0, 3, 6, 9] });
  });

  it('gives the moves a symmetric axis with room for the labels', () => {
    expect(movesAxis([1, 0, -1])).toEqual({ domain: [-2, 2], ticks: [-2, -1, 0, 1, 2] });
    expect(movesAxis([3, -1])).toEqual({ domain: [-4, 4], ticks: [-4, -2, 0, 2, 4] });
  });
});
