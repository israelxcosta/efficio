import { describe, expect, it } from 'vitest';
import type { ReceiptsDay, Transaction } from '@effinance/shared';
import { cleanDescription, dayTicks, groupByDay, labelledBars, receiptsBars } from './receipts-logic';

describe('recebimentos: descrição limpa', () => {
  it('tira o apelido do cliente que a geração de honorários põe no fim', () => {
    expect(cleanDescription('Honorários ref. 11/2026 - Tecnova', 'Tecnova Soluções em Software Ltda')).toBe('Honorários ref. 11/2026');
    expect(cleanDescription('Folha de pagamento ref. 11/2026 - Sorriso Pleno (4 empregados)', 'Clínica Odontológica Sorriso Pleno Ltda')).toBe(
      'Folha de pagamento ref. 11/2026',
    );
    expect(cleanDescription('Abertura de filial — Vida Saudável', 'Farmácia Vida Saudável Ltda')).toBe('Abertura de filial');
    expect(cleanDescription('Honorários ref. 11/2026 - Pao Quente', 'Padaria Pão Quente Ltda')).toBe('Honorários ref. 11/2026');
  });

  it('mantém a descrição quando o fim não é o cliente, ou sem cliente', () => {
    expect(cleanDescription('Consultoria - Projeto Alfa', 'Tecnova Soluções em Software Ltda')).toBe('Consultoria - Projeto Alfa');
    expect(cleanDescription('Pix recebido', null)).toBe('Pix recebido');
    expect(cleanDescription('Honorários - Tecnova', undefined)).toBe('Honorários - Tecnova');
    expect(cleanDescription('Sem separador Tecnova', 'Tecnova Ltda')).toBe('Sem separador Tecnova');
  });
});

const day = (date: string, total: number, reconciled = 0, count = 1): ReceiptsDay => ({
  date, total, count, byMethod: {}, reconciledCount: reconciled ? count : 0, reconciled,
});

describe('recebimentos: dia a dia agrupado', () => {
  it('um grupo por dia, do mais antigo, com os recebimentos e o que falta conferir', () => {
    const tx = (id: string, date: string, reconciledAt: string | null) => ({ id, effectiveDate: date, reconciledAt }) as unknown as Transaction;
    const groups = groupByDay([day('2026-12-10', 300), day('2026-12-03', 100, 100)], [
      tx('a', '2026-12-10', null),
      tx('b', '2026-12-10', '2026-12-11T10:00:00Z'),
      tx('c', '2026-12-03', '2026-12-04T10:00:00Z'),
    ]);
    expect(groups.map((g) => [g.day.date, g.items.map((t) => t.id), g.pendingIds])).toEqual([
      ['2026-12-03', ['c'], []],
      ['2026-12-10', ['a', 'b'], ['a']],
    ]);
  });
});

describe('recebimentos: barras por dia', () => {
  it('todos os dias do mês, conferido e a conferir', () => {
    const { grain, bars } = receiptsBars('2026-12-01', '2026-12-31', [day('2026-12-05', 549_233, 549_233), day('2026-12-07', 195_940, 0)]);
    expect(grain).toBe('day');
    expect(bars).toHaveLength(31);
    expect(bars[4]).toEqual({ key: '2026-12-05', label: '05', reconciled: 549_233, pending: 0, total: 549_233 });
    expect(bars[6]).toEqual({ key: '2026-12-07', label: '07', reconciled: 0, pending: 195_940, total: 195_940 });
    expect(bars[0]!.total).toBe(0);
    expect(dayTicks(bars)).toEqual(['01', '05', '10', '15', '20', '25', '31']);
  });

  it('dois meses: rótulo com o mês; mais de dois meses: uma barra por mês', () => {
    expect(receiptsBars('2026-11-20', '2026-12-05', []).bars[0]!.label).toBe('20/11');
    const { grain, bars } = receiptsBars('2026-01-01', '2026-12-31', [day('2026-03-05', 100, 40), day('2026-03-20', 50)]);
    expect(grain).toBe('month');
    expect(bars).toHaveLength(12);
    expect(bars[2]).toEqual({ key: '2026-03', label: 'Mar/26', reconciled: 40, pending: 110, total: 150 });
  });
});

describe('recebimentos: valores escritos nas barras', () => {
  it('de duas barras vizinhas quase da mesma altura, só a maior; nenhum quando há muitas', () => {
    const { bars } = receiptsBars('2026-12-01', '2026-12-31', [
      day('2026-12-06', 150_000), day('2026-12-07', 195_940), day('2026-12-09', 210_000), day('2026-12-10', 228_000), day('2026-12-15', 137_250),
    ]);
    expect([...labelledBars(bars)].sort()).toEqual(['2026-12-06', '2026-12-07', '2026-12-10', '2026-12-15']);
    const many = receiptsBars('2026-12-01', '2026-12-31', Array.from({ length: 9 }, (_, i) => day(`2026-12-${String(i * 3 + 1).padStart(2, '0')}`, 100))).bars;
    expect(labelledBars(many).size).toBe(0);
  });
});
