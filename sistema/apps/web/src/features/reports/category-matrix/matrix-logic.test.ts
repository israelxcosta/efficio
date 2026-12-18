import { describe, expect, it } from 'vitest';
import { buildCategoryMatrix, emptyMonthsLabel, firstActiveMonth, heatOf, matrixColumns, matrixCsv, matrixKpis, peakColumns, rankCategories, sliceReport, subcategoryRows } from './matrix-logic';
import { EXPENSE, INCOME, PERIODS, report, series, TODAY } from './test-fixtures';


describe('evolução por categoria', () => {
  it('columns by month, quarter and year; the current one is partial', () => {
    expect(matrixColumns(PERIODS, 'month', TODAY).map((c) => [c.label, c.partial])).toEqual([
      ['Out/26', false],
      ['Nov/26', false],
      ['Dez/26', true],
    ]);
    expect(matrixColumns(PERIODS, 'quarter', TODAY).map((c) => [c.label, c.indexes])).toEqual([['4º tri/26', [0, 1, 2]]]);
    expect(matrixColumns(PERIODS, 'year', TODAY).map((c) => c.label)).toEqual(['2026']);
    expect(matrixColumns(PERIODS, 'month', '2026-09-15').every((c) => c.projected)).toBe(true);
  });

  it('totals, averages over the months with movement, shares of the income and the result', () => {
    const m = buildCategoryMatrix(INCOME, EXPENSE, 'month', TODAY);
    expect(m.activeColumns).toBe(3);
    expect(m.income).toMatchObject({ values: [0, 800000, 800000], total: 1600000, average: 533333, share: 1 });
    expect(m.expense).toMatchObject({ values: [21203, 411371, 447384], total: 879958, average: 293319 });
    expect(m.expense.shares.map((s) => (s === null ? null : Number(s.toFixed(3))))).toEqual([null, 0.514, 0.559]);
    const home = m.expense.rows[0]!;
    expect(home).toMatchObject({ name: 'Moradia', total: 520813, average: 173604 });
    expect(Number(home.share!.toFixed(3))).toBe(0.326);
    expect(m.result).toMatchObject({ values: [-21203, 388629, 352616], total: 720042, average: 240014 });
    expect(Number(m.result.margin!.toFixed(2))).toBe(0.45);
    expect(m.maxExpense).toBe(252503);
    expect(heatOf(252503, m.maxExpense)).toBe(1);
    expect(heatOf(0, m.maxExpense)).toBe(0);
  });

  it('a quarter adds its months', () => {
    const q = buildCategoryMatrix(INCOME, EXPENSE, 'quarter', TODAY);
    expect(q.columns).toHaveLength(1);
    expect(q.income.values).toEqual([1600000]);
    expect(q.expense.rows.find((r) => r.name === 'Financeiro')!.values).toEqual([289145]);
    expect(q.result.average).toBe(720042);
  });

  it('indicators: monthly averages and positive months', () => {
    const k = matrixKpis(buildCategoryMatrix(INCOME, EXPENSE, 'month', TODAY));
    expect(k).toMatchObject({ income: 1600000, expense: 879958, result: 720042, incomeAverage: 533333, activeMonths: 3, positiveMonths: 2 });
  });

  it('subcategories share the same columns and income; empty ones are left out', () => {
    const m = buildCategoryMatrix(INCOME, EXPENSE, 'month', TODAY);
    const subs = subcategoryRows(
      report('expense', [series('rent', 'Aluguel', [21203, 200000, 200000]), series('gas', 'Gás', [0, 0, 0]), series(null, 'Moradia (sem subcategoria)', [0, 47107, 52503])]),
      m,
    );
    expect(subs.map((s) => s.name)).toEqual(['Aluguel', 'Moradia (sem subcategoria)']);
    expect(subs[0]!.shares[1]).toBe(0.25);
  });

  it('CSV with the groups, the categories and the result', () => {
    const csv = matrixCsv(buildCategoryMatrix(INCOME, EXPENSE, 'month', TODAY), true).replace(/^﻿/, '');
    const [head, first, , despesas] = csv.trim().split('\r\n');
    expect(head).toBe('"Categoria";"Out/26";"Out/26 %";"Nov/26";"Nov/26 %";"Dez/26";"Dez/26 %";"Média";"Total"');
    expect(first).toBe('"Receitas";"0,00";"";"8000,00";"100,0%";"8000,00";"100,0%";"5333,33";"16000,00"');
    expect(despesas).toMatch(/^"Despesas";"212,03";"";"4113,71";"51,4%"/);
    // A negative amount stays a number (only formulas are neutralised).
    expect(csv).toContain('"Resultado";"-212,03";"";"3886,29"');
  });
});

describe('redesign 18/12/2026', () => {
  it('peak columns: the largest month, ties included; none when every month is the same', () => {
    expect([...peakColumns([590, 590, 770, 770])]).toEqual([2, 3]);
    expect([...peakColumns([9100, 9100, 9100])]).toEqual([]);
    expect([...peakColumns([0, 0, 3174])]).toEqual([]);
    expect([...peakColumns([0, 0, 0])]).toEqual([]);
    expect([...peakColumns([-5, 10, 0, 4])]).toEqual([1]);
  });

  it('leaves the leading months without movement out, keeping at least 4', () => {
    const empty = report('income', [series('svc', 'Serviços', [0, 0, 0])]);
    expect(firstActiveMonth(INCOME, EXPENSE)).toBe(0);
    expect(firstActiveMonth(INCOME, EXPENSE, 1)).toBe(0);
    expect(firstActiveMonth(INCOME, report('expense', [series('a', 'A', [0, 0, 5])]), 1)).toBe(1);
    expect(firstActiveMonth(empty, { ...empty, type: 'expense' }, 1)).toBe(0);
    const cut = sliceReport(EXPENSE, 1);
    expect(cut.periods.map((p) => p.key)).toEqual(['2026-11', '2026-12']);
    expect(cut.totals).toEqual([411371, 447384]);
    expect(cut.total).toBe(858755);
    expect(cut.series.find((s) => s.name === 'Moradia')!.total).toBe(499610);
  });

  it('names the months left out', () => {
    expect(emptyMonthsLabel([])).toBeNull();
    expect(emptyMonthsLabel(['Jan/26'])).toBe('Jan/26 sem lançamentos');
    expect(emptyMonthsLabel(['Jan/26', 'Fev/26'])).toBe('Jan e Fev/26 sem lançamentos');
    expect(emptyMonthsLabel(['Jan/26', 'Fev/26', 'Mar/26'])).toBe('Jan a Mar/26 sem lançamentos');
    expect(emptyMonthsLabel(['Nov/25', 'Dez/25', 'Jan/26'])).toBe('Nov/25 a Jan/26 sem lançamentos');
  });

  it('ranks the categories of the period and joins the tail as "Outras"', () => {
    const rows = rankCategories(EXPENSE, 2);
    expect(rows.map((r) => [r.name, r.total])).toEqual([
      ['Moradia', 520813],
      ['Financeiro', 289145],
      ['Outras', 70000],
    ]);
    expect(rows[2]!.values).toEqual([0, 35000, 35000]);
    expect(rows.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1);
  });
});
