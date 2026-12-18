import { describe, expect, it } from 'vitest';
import { comparisonBridge, comparisonCsv, overviewChanges, previousRange, rangeNames, variationText } from './period-compare';
import type { ComparisonReportResponse } from '@effinance/shared';

describe('previousRange', () => {
  it('takes the same number of whole months before', () => {
    expect(previousRange('2026-11-01', '2026-11-30')).toEqual({ from: '2026-10-01', to: '2026-10-31', label: 'vs outubro' });
    expect(previousRange('2026-01-01', '2026-03-31')).toEqual({ from: '2025-10-01', to: '2025-12-31', label: 'vs 3 meses anteriores' });
  });

  it('takes the same number of days before any other range', () => {
    expect(previousRange('2026-11-05', '2026-11-14')).toEqual({ from: '2026-10-26', to: '2026-11-04', label: 'vs 10 dias anteriores' });
  });
});

describe('overviewChanges', () => {
  const now = { income: 120_000, expense: 90_000, net: 30_000, savingsRate: 0.25, averageDailyExpense: 3_000 };
  const before = { income: 100_000, expense: 100_000, net: 0, savingsRate: 0, averageDailyExpense: 3_333 };

  it('compares each figure, an expense rise being bad and the margin in points', () => {
    const c = overviewChanges(now, before);
    expect(c.income).toMatchObject({ text: '+20,0%', tone: 'success' });
    expect(c.expense).toMatchObject({ text: '-10,0%', tone: 'success' });
    expect(c.net).toMatchObject({ text: '+R$ 300,00', tone: 'success' });
    expect(c.savingsRate).toMatchObject({ text: '+25,0 p.p.', tone: 'success' });
    expect(c.averageDailyExpense?.tone).toBe('success');
  });

  it('has nothing to compare without the previous period', () => {
    expect(overviewChanges(now, undefined)).toEqual({ income: null, expense: null, net: null, savingsRate: null, averageDailyExpense: null });
    expect(overviewChanges(now, { ...before, income: 0, savingsRate: null }).income).toBeNull();
  });
});

describe('comparação (redesign)', () => {
  it('names the periods as months, with the year when both are the same month', () => {
    const nov = { from: '2026-11-01', to: '2026-11-30' };
    const dec = { from: '2026-12-01', to: '2026-12-31' };
    expect(rangeNames(nov, dec)).toEqual({
      a: { name: 'Novembro', lower: 'novembro', dates: '01/11/2026 – 30/11/2026' },
      b: { name: 'Dezembro', lower: 'dezembro', dates: '01/12/2026 – 31/12/2026' },
    });
    const n = rangeNames({ from: '2025-12-01', to: '2025-12-31' }, dec);
    expect([n.a.name, n.a.lower, n.b.name]).toEqual(['Dezembro de 2025', 'dezembro de 2025', 'Dezembro de 2026']);
    const q = rangeNames({ from: '2026-01-01', to: '2026-06-30' }, { from: '2025-11-01', to: '2026-04-30' });
    expect([q.a.name, q.b.name]).toEqual(['Jan a Jun/26', 'Nov/25 a Abr/26']);
    expect(rangeNames({ from: '2026-11-03', to: '2026-11-15' }, dec).a).toMatchObject({ name: '03/11 a 15/11/2026', lower: '03/11 a 15/11/2026' });
  });

  const report: ComparisonReportResponse = {
    type: 'expense',
    a: { from: '2026-11-01', to: '2026-11-30', income: 1_226_680, expense: 1_325_740, net: -99_060, count: 0 },
    b: { from: '2026-12-01', to: '2026-12-31', income: 1_955_733, expense: 1_640_953, net: 314_780, count: 0 },
    rows: [
      { categoryId: 'p', name: 'Pessoal', icon: 'tag', color: '#000', a: 910_000, b: 910_000, diff: 0, diffPercent: 0 },
      { categoryId: null, name: 'Sem categoria', icon: 'tag', color: '#000', a: 0, b: 317_403, diff: 317_403, diffPercent: null },
      { categoryId: 'o', name: 'Ocupação', icon: 'tag', color: '#000', a: 227_990, b: 227_990, diff: 0, diffPercent: 0 },
      { categoryId: 'f', name: 'Despesas financeiras', icon: 'tag', color: '#000', a: 15_750, b: 13_560, diff: -2_190, diffPercent: -0.139 },
      { categoryId: 'x', name: 'Antiga', icon: 'tag', color: '#000', a: 0, b: 0, diff: 0, diffPercent: null },
    ],
  };

  it('bridges the first total to the second through what changed', () => {
    const steps = comparisonBridge(report, 'expense', { a: 'Novembro', b: 'Dezembro' });
    expect(steps.map((s) => [s.label, s.kind, s.amount, s.badge])).toEqual([
      ['Novembro', 'base', 1_325_740, undefined],
      ['Sem categoria', 'change', 317_403, 'novo'],
      ['Despesas financeiras', 'change', -2_190, undefined],
      ['2 categorias sem mudança', 'same', 0, undefined],
      ['Dezembro', 'base', 1_640_953, undefined],
    ]);
    const joined = comparisonBridge(report, 'expense', { a: 'A', b: 'B' }, 1);
    expect(joined.find((s) => s.key === 'rest')).toMatchObject({ label: '1 outra categoria', amount: -2_190 });
    expect(comparisonBridge(report, 'income', { a: 'A', b: 'B' })[0]!.amount).toBe(1_226_680);
  });

  it('writes the variation with a real minus, "novo" when there was nothing before', () => {
    expect(variationText({ a: 15_750, b: 13_560 })).toBe('−13,9%');
    expect(variationText({ a: 1_325_740, b: 1_640_953 })).toBe('+23,8%');
    expect(variationText({ a: 100, b: 100 })).toBe('0,0%');
    expect(variationText({ a: 0, b: 100 })).toBeNull();
    expect(variationText({ a: 0, b: 0 })).toBe('0,0%');
  });

  it('exports the table with the names of the periods', () => {
    const [head, , second] = comparisonCsv(report, { a: 'Novembro', b: 'Dezembro' }).replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(head).toBe('"Categoria";"Novembro";"Dezembro";"Diferença";"Variação"');
    expect(second).toBe('"Sem categoria";"0,00";"3174,03";"3174,03";"novo"');
  });
});
