import { describe, expect, it } from 'vitest';
import type { CategoryAmount, MonthSummary } from '@effinance/shared';
import { categoryRanking, changeText, expenseContext, expenseSituation, shortMonthLabel, trendPoints } from './overview-logic';

const month = (m: string, income: number, expense: number): MonthSummary => ({
  month: m,
  income,
  expense,
  net: income - expense,
  savingsRate: income ? (income - expense) / income : null,
  paidIncome: income,
  paidExpense: expense,
  pendingIncome: 0,
  pendingExpense: 0,
});

describe('changeText', () => {
  it('drops the sign of a percentage (the triangle says it) and keeps it, with a real minus, on money and points', () => {
    expect(changeText('+59,4%')).toBe('59,4%');
    expect(changeText('-10,0%')).toBe('10,0%');
    expect(changeText('+R$ 4.138,40')).toBe('+R$ 4.138,40');
    expect(changeText('-R$ 87,40')).toBe('−R$ 87,40');
    expect(changeText('+24,2 p.p.')).toBe('+24,2 p.p.');
    expect(changeText('-3,0 p.p.')).toBe('−3,0 p.p.');
  });
});

describe('trendPoints', () => {
  it('labels the months "Jul/26" and drops the leading empty ones', () => {
    const points = trendPoints([month('2026-07', 0, 0), month('2026-08', 0, 0), month('2026-09', 500, 200), month('2026-10', 100, 300)]);
    expect(points.map((p) => [p.label, p.receitas, p.despesas, p.resultado])).toEqual([
      ['Set/26', 500, 200, 300],
      ['Out/26', 100, 300, -200],
    ]);
    expect(shortMonthLabel('2026-12')).toBe('Dez/26');
  });

  it('keeps at least the last two months and is empty without movement', () => {
    expect(trendPoints([month('2026-10', 0, 0), month('2026-11', 0, 0), month('2026-12', 0, 900)]).map((p) => p.label)).toEqual(['Nov/26', 'Dez/26']);
    expect(trendPoints([month('2026-11', 0, 0), month('2026-12', 0, 0)])).toEqual([]);
    expect(trendPoints(undefined)).toEqual([]);
  });
});

describe('categoryRanking', () => {
  const cat = (categoryId: string | null, name: string, amount: number): CategoryAmount => ({ categoryId, name, amount, share: 0, icon: 'tag', color: '#000' });

  it('puts every bar on the scale of the largest and adds "Outras" with the rest of the total', () => {
    const rows = categoryRanking([cat('a', 'Pessoal', 9100), cat(null, 'Sem categoria', 3174)], 13000);
    expect(rows.map((r) => [r.name, r.uncategorized, r.others])).toEqual([
      ['Pessoal', false, false],
      ['Sem categoria', true, false],
      ['Outras', false, true],
    ]);
    expect(rows[0]!.width).toBe(1);
    expect(rows[1]!.width).toBeCloseTo(3174 / 9100);
    expect(rows[2]!.amount).toBe(13000 - 9100 - 3174);
    expect(rows.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1);
  });

  it('has no "Outras" when the listed categories make the total', () => {
    expect(categoryRanking([cat('a', 'Pessoal', 100)], 100).map((r) => r.name)).toEqual(['Pessoal']);
    expect(categoryRanking([], 0)).toEqual([]);
  });
});

describe('expenseSituation', () => {
  const today = '2026-12-15';
  it('says paid, overdue for N days, due today or in N days', () => {
    expect(expenseSituation({ paid: true, date: '2026-12-01' }, today)).toEqual({ label: 'Pago', tone: 'paid' });
    expect(expenseSituation({ paid: false, date: '2026-12-10' }, today)).toEqual({ label: 'Vencido há 5 dias', tone: 'overdue' });
    expect(expenseSituation({ paid: false, date: '2026-12-14' }, today).label).toBe('Vencido há 1 dia');
    expect(expenseSituation({ paid: false, date: '2026-12-15' }, today)).toEqual({ label: 'Vence hoje', tone: 'today' });
    expect(expenseSituation({ paid: false, date: '2026-12-20' }, today)).toEqual({ label: 'Vence em 5 dias', tone: 'open' });
    expect(expenseSituation({ paid: false, date: '2027-01-20' }, today)).toEqual({ label: 'A vencer', tone: 'open' });
  });
});

describe('expenseContext', () => {
  const ref = (name: string) => ({ id: name, name, icon: 'tag' as const, color: '#000' });
  it('writes the category path and the supplier by company name', () => {
    const name = (n: string) => n.toUpperCase();
    expect(expenseContext({ category: ref('Pessoal'), subcategory: ref('Salários'), contact: null }, name)).toBe('Pessoal › Salários');
    expect(expenseContext({ category: null, subcategory: null, contact: { id: 'x', name: 'Barão Imóveis Ltda' } }, name)).toBe('Sem categoria · BARÃO IMÓVEIS LTDA');
  });
});
