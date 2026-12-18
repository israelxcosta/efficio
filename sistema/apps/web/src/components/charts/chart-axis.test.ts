import { describe, expect, it } from 'vitest';
import { countAxisFormatter, longMonthLabel, moneyAxisFormatter, monthNameOf, parseMonthLabel } from './chart-axis';

describe('money axis', () => {
  it('writes "R$ 10 mil" with a real minus, never "10k"', () => {
    expect(moneyAxisFormatter(0)).toBe('0');
    expect(moneyAxisFormatter(50_000)).toBe('R$ 500');
    expect(moneyAxisFormatter(1_000_000)).toBe('R$ 10 mil');
    expect(moneyAxisFormatter(350_000)).toBe('R$ 3,5 mil');
    expect(moneyAxisFormatter(-1_000_000)).toBe('\u2212R$ 10 mil');
    expect(moneyAxisFormatter(-250_000)).toBe('\u2212R$ 2,5 mil');
    expect(moneyAxisFormatter(120_000_000)).toBe('R$ 1,2 mi');
    expect(moneyAxisFormatter(-12_345)).toBe('\u2212R$ 123,5');
  });

  it('signs a count axis that crosses zero', () => {
    expect(countAxisFormatter(2, true)).toBe('+2');
    expect(countAxisFormatter(2)).toBe('2');
    expect(countAxisFormatter(0, true)).toBe('0');
    expect(countAxisFormatter(-1, true)).toBe('\u22121');
  });
});

describe('month labels', () => {
  it('reads the report labels ("Ago/26")', () => {
    expect(parseMonthLabel('Ago/26')).toEqual({ month: 8, year: 2026 });
    expect(parseMonthLabel('Mar/27')).toEqual({ month: 3, year: 2027 });
    expect(parseMonthLabel('05/12')).toBeNull();
    expect(parseMonthLabel(2026)).toBeNull();
  });

  it('writes the month in full for the balloon and the link', () => {
    expect(longMonthLabel('Ago/26')).toBe('Agosto de 2026');
    expect(longMonthLabel('Mar/26')).toBe('Março de 2026');
    expect(longMonthLabel('Sem 05/12')).toBe('Sem 05/12');
    expect(longMonthLabel(undefined)).toBe('');
    expect(monthNameOf('Ago/26')).toBe('agosto');
    expect(monthNameOf('2026')).toBe('2026');
  });
});
