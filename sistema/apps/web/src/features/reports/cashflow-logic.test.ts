import { describe, expect, it } from 'vitest';
import type { CashflowPeriod } from '@effinance/shared';
import { cashflowRow, cashflowTitles, currentPeriod, idleRangeLabel, periodCount, periodsWith, splitIdle, statementHref } from './cashflow-logic';

function period(label: string, start: string, end: string, inflow = 0, outflow = 0, pendingIn = 0, pendingOut = 0, balance = 0): CashflowPeriod {
  return {
    key: start.slice(0, 7), label, start, end, projected: false,
    inflow, outflow, net: inflow - outflow, balance,
    realizedInflow: inflow - pendingIn, realizedOutflow: outflow - pendingOut, pendingInflow: pendingIn, pendingOutflow: pendingOut,
  };
}
const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun'].map((m, i) => {
  const mm = String(i + 1).padStart(2, '0');
  return period(`${m}/26`, `2026-${mm}-01`, `2026-${mm}-28`, i < 2 ? 0 : 1_000_00 * i, i < 2 ? 0 : 500_00, 0, i === 5 ? 200_00 : 0, 10_000_00);
});

describe('fluxo de caixa: linhas do gráfico', () => {
  it('entradas e a receber para cima, saídas e a pagar para baixo, resultado e saldo', () => {
    expect(cashflowRow(period('Dez/26', '2026-12-01', '2026-12-31', 1_136_733, 1_640_953, 0, 262_990, 6_298_009))).toEqual({
      key: '2026-12', label: 'Dez/26', start: '2026-12-01', end: '2026-12-31', projected: false,
      entradas: 1_136_733, areceber: 0, saidas: -1_377_963, apagar: -262_990, resultado: -504_220, saldo: 6_298_009,
    });
  });
});

describe('fluxo de caixa: meses sem movimento no começo', () => {
  it('saem do gráfico e viram uma linha só', () => {
    const { idle, shown } = splitIdle(months);
    expect(idle.map((p) => p.label)).toEqual(['Jan/26', 'Fev/26']);
    expect(shown.map((p) => p.label)).toEqual(['Mar/26', 'Abr/26', 'Mai/26', 'Jun/26']);
    expect(idleRangeLabel(idle.map((p) => p.label))).toBe('Jan e Fev/26');
  });

  it('mantém ao menos 4 períodos no gráfico', () => {
    const quiet = months.map((p, i) => (i < 5 ? { ...p, inflow: 0, outflow: 0 } : p));
    expect(splitIdle(quiet).shown).toHaveLength(4);
  });

  it('rótulos do intervalo', () => {
    expect(idleRangeLabel(['Jan/26'])).toBe('Jan/26');
    expect(idleRangeLabel(['Jan/26', 'Fev/26', 'Mar/26'])).toBe('Jan a Mar/26');
    expect(idleRangeLabel(['Nov/25', 'Dez/25', 'Jan/26'])).toBe('Nov/25 a Jan/26');
    expect(idleRangeLabel(['01/12', '02/12'])).toBe('01/12 e 02/12');
    expect(idleRangeLabel([])).toBe('');
  });
});

describe('fluxo de caixa: números e textos', () => {
  it('período em curso, quantos períodos com entradas e as palavras', () => {
    expect(currentPeriod(months, '2026-03-15')?.label).toBe('Mar/26');
    expect(currentPeriod(months, '2027-01-01')).toBeUndefined();
    expect(periodsWith(months, 'in')).toBe(4);
    expect(periodCount(10, 'month')).toBe('10 meses');
    expect(periodCount(1, 'month')).toBe('1 mês');
    expect(periodCount(3, 'week')).toBe('3 semanas');
    expect(cashflowTitles('month')).toEqual({ chart: 'Entradas e saídas por mês', table: 'Mês a mês', column: 'Mês' });
    expect(cashflowTitles('day').table).toBe('Dia a dia');
  });

  it('link para os lançamentos do período no extrato', () => {
    expect(statementHref({ start: '2026-08-01' }, 'month')).toBe('/extrato?data=2026-08-01');
    expect(statementHref({ start: '2026-08-03' }, 'week', 'acc1')).toBe('/extrato?data=2026-08-03&modo=week&conta=acc1');
  });
});
