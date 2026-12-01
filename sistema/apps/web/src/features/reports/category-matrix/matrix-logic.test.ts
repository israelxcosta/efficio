import { describe, expect, it } from 'vitest';
import { buildCategoryMatrix, heatOf, matrixColumns, matrixCsv, matrixKpis, subcategoryRows } from './matrix-logic';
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
