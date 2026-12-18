import { describe, expect, it } from 'vitest';
import { formatBRL, type EvolutionMonth } from '@effinance/shared';
import { evolutionCsv, evolutionFinding, evolutionKpis, evolutionRows, feeBridge, moneyFinding, noBillingLabel, periodBridge, signedCount, signedMoney, signedPercent } from './evolution-logic';
import { evolutionMonth, m, withLists } from './test-fixtures';

const [aug, sep, oct] = m as [EvolutionMonth, EvolutionMonth, EvolutionMonth];
/** October like September: same base, same fees. */
const flat = [aug, sep, { ...oct, partial: false, activeClients: 4, netChange: 0, newClients: 0, churnedClients: 0, churnedList: [], recurringFees: 190_000 }];
/** October with one in and one out. */
const swap = [aug, sep, { ...flat[2]!, newClients: 1, churnedClients: 1, newList: [{ id: 'n', name: 'Nova', fee: 30_000 }], churnedList: oct.churnedList }];
/** October without any fee period registered. */
const noFees = [aug, sep, { ...oct, recurringFees: 0, clientsWithFee: 0, averageFee: 0 }];

describe('signs', () => {
  it('writes counts, money and percents with the sign', () => {
    expect(signedCount(4)).toBe('+4');
    expect(signedCount(-1)).toBe('−1');
    expect(signedCount(0)).toBe('0');
    expect(signedMoney(480_000)).toBe(`+${formatBRL(480_000)}`);
    expect(signedMoney(-30_000)).toBe(`−${formatBRL(30_000)}`);
    expect(signedMoney(0)).toBe(formatBRL(0));
    expect(signedPercent(-30_000 / 190_000)).toBe('−15,8%');
    expect(signedPercent(31)).toBe('+3.100,0%');
    expect(signedPercent(0)).toBe('0,0%');
  });
});

describe('evolutionFinding', () => {
  it('says how the base and the monthly fee moved against the previous month', () => {
    expect(evolutionFinding(m, '2026-10')).toBe(`Outubro: −1 cliente (0 novos, 1 encerrado) · honorário mensal ${signedMoney(-30_000)} (−15,8%) vs setembro`);
    expect(evolutionFinding(m, '2026-09')).toBe(`Setembro: +2 clientes (2 novos, 0 encerrados) · honorário mensal ${signedMoney(30_000)} (+18,8%) vs agosto`);
  });

  it('says when the base held', () => {
    expect(evolutionFinding(flat, '2026-10')).toBe('Outubro: carteira estável em 4 clientes · honorário mensal igual a setembro');
    expect(evolutionFinding(swap, '2026-10')).toMatch(/^Outubro: base igual a setembro \(1 novo, 1 encerrado\) · honorário mensal igual a setembro$/);
  });

  it('has no comparison for the first month of the window', () => {
    expect(evolutionFinding(m, '2026-08')).toBe(`Agosto: 2 clientes ativos · honorário mensal ${formatBRL(160_000)}`);
  });
});

describe('evolutionKpis', () => {
  it('puts the monthly fee first and compares each figure with the previous month', () => {
    expect(evolutionKpis(m, '2026-10').map((k) => [k.key, k.label, k.value, k.footer, k.compare?.trend])).toEqual([
      ['recurringFees', 'Honorário mensal recorrente', formatBRL(160_000), `${signedMoney(-30_000)} (−15,8%) vs setembro`, { direction: 'down', tone: 'bad' }],
      ['activeClients', 'Clientes ativos', '3', '−1 vs setembro', { direction: 'down', tone: 'bad' }],
      ['averageFee', 'Ticket médio', formatBRL(80_000), '+26,3% vs setembro', { direction: 'up', tone: 'neutral' }],
      ['billed', 'Faturado no mês', formatBRL(140_000), '−12,5% vs setembro', { direction: 'down', tone: 'bad' }],
    ]);
  });

  it('says "igual" when a figure held, with a flat mark', () => {
    const [fees, active] = evolutionKpis(flat, '2026-10');
    expect(fees!.compare).toEqual({ trend: { direction: 'flat', tone: 'neutral' }, strong: 'igual', rest: 'a setembro' });
    expect(active!.footer).toBe('igual a setembro');
  });

  it('keeps the change in ink: bold text, colour only on the trend', () => {
    const fees = evolutionKpis(m, '2026-09')[0]!;
    expect(fees.compare).toEqual({ trend: { direction: 'up', tone: 'good' }, strong: `${signedMoney(30_000)} (+18,8%)`, rest: 'vs agosto' });
    expect(evolutionKpis(m, '2026-09')[3]!.footer).toBe('+3.100,0% vs agosto');
  });

  it('has no comparison in the first month, and "—" without fee periods', () => {
    const first = evolutionKpis(m, '2026-08');
    expect(first.every((k) => k.compare === null)).toBe(true);
    expect(first.map((k) => k.footer)).toEqual(Array(4).fill('sem o mês anterior na janela'));
    expect(evolutionKpis(noFees, '2026-10')[2]).toMatchObject({ value: '—', compare: null, footer: 'nenhum cliente com vigência' });
    expect(evolutionKpis([{ ...aug, billed: 0 }, sep], '2026-09')[3]).toMatchObject({ compare: null, footer: 'sem faturamento em agosto' });
  });
});

describe('feeBridge', () => {
  it('goes from the previous base to the current one: new, adjustments and churned', () => {
    expect(feeBridge(withLists.oct, withLists.sep)).toEqual([
      { key: 'previous', label: 'Base de setembro', amount: 100_000 },
      { key: 'new', label: 'Novos (1)', amount: 200_000 },
      { key: 'adjustment', label: 'Reajustes', amount: 10_000 },
      { key: 'churned', label: 'Encerrados (0)', amount: 0 },
      { key: 'current', label: 'Base de outubro', amount: 310_000 },
    ]);
  });

  it('keeps the identity with the churned fee of the previous month', () => {
    const rows = feeBridge(withLists.sepChurn, withLists.aug)!;
    const by = Object.fromEntries(rows.map((r) => [r.key, r.amount]));
    expect(by).toEqual({ previous: 150_000, new: 0, adjustment: 0, churned: 50_000, current: 100_000 });
    expect(by.previous! + by.new! + by.adjustment! - by.churned!).toBe(by.current);
  });

  it('has no bridge without the previous month', () => {
    expect(feeBridge(aug, undefined)).toBeNull();
  });
});

describe('evolutionRows', () => {
  it('lists the months newest first, each compared with the one below', () => {
    expect(evolutionRows(m).map((x) => [x.month, x.label, x.netChange, x.feesChange, x.partial])).toEqual([
      ['2026-10', 'Out/26', -1, -30_000, true],
      ['2026-09', 'Set/26', 2, 30_000, false],
      ['2026-08', 'Ago/26', 1, null, false],
    ]);
  });

  it('computes the received share and leaves the ticket empty without fee periods', () => {
    expect(evolutionRows(m)[1]!.receivedShare).toBeCloseTo(0.6875);
    expect(evolutionRows(m)[0]!.averageFee).toBe(80_000);
    expect(evolutionRows(noFees)[0]!.averageFee).toBeNull();
    expect(evolutionRows([{ ...aug, billed: 0 }])[0]!.receivedShare).toBeNull();
  });
});

describe('moneyFinding', () => {
  it('says how much of the billed came in and how the billed moved, noting the partial month', () => {
    expect(moneyFinding(m, '2026-09')).toBe('Setembro: recebido 69% do faturado · faturado +3.100,0% vs agosto · outubro parcial (até 20/10)');
    expect(moneyFinding(m, '2026-10')).toBe(`Outubro até 20/10: recebido ${formatBRL(159_300)} · faturado −12,5% vs setembro`);
    expect(moneyFinding(m, '2026-08')).toBe('Agosto: recebido 100% do faturado · outubro parcial (até 20/10)');
  });
});

describe('periodBridge', () => {
  /** Jan → Apr: one in in February (+500), a renewal of +100 in March, one out in April (−300 it had in March). */
  const year = [
    evolutionMonth({ month: '2026-01', activeClients: 2, recurringFees: 200_000, clientsWithFee: 2, averageFee: 100_000, newList: [{ id: 'jan', name: 'Entrou em janeiro', fee: 100_000 }] }),
    evolutionMonth({ month: '2026-02', activeClients: 3, recurringFees: 250_000, newList: [{ id: 'b', name: 'Beta Ltda', fee: 50_000 }] }),
    evolutionMonth({ month: '2026-03', activeClients: 4, recurringFees: 290_000, newList: [{ id: 'c', name: 'Gama Ltda', fee: 0 }, { id: 'd', name: 'Delta Ltda', fee: 30_000 }] }),
    evolutionMonth({ month: '2026-04', activeClients: 3, recurringFees: 260_000, churnedList: [{ id: 'd', name: 'Delta Ltda', fee: 30_000, reason: 'contract_end' }] }),
  ];

  it('goes from the base of the first month to the reference month, with who came in and who left', () => {
    const bridge = periodBridge(year, '2026-04')!;
    expect(bridge.rows).toEqual([
      { key: 'previous', label: 'Jan/26', amount: 200_000 },
      { key: 'new', label: 'Novos (3)', amount: 80_000 },
      { key: 'adjustment', label: 'Reajustes', amount: 10_000 },
      { key: 'churned', label: 'Encerrados (1)', amount: 30_000 },
      { key: 'current', label: 'Abr/26', amount: 260_000 },
    ]);
    // The first month's moves are already in its base; largest fee first.
    expect(bridge.joined.map((c) => [c.name, c.monthLabel, c.fee])).toEqual([
      ['Beta Ltda', 'Fev/26', 50_000],
      ['Delta Ltda', 'Mar/26', 30_000],
      ['Gama Ltda', 'Mar/26', 0],
    ]);
    expect(bridge.left.map((c) => [c.name, c.monthLabel, c.fee])).toEqual([['Delta Ltda', 'Abr/26', 30_000]]);
  });

  it('equals the sum of the monthly bridges', () => {
    const rows = periodBridge(year, '2026-04')!.rows;
    const by = Object.fromEntries(rows.map((r) => [r.key, r.amount]));
    const monthly = year.slice(1).map((x, i) => Object.fromEntries(feeBridge(x, year[i])!.map((r) => [r.key, r.amount])));
    for (const key of ['new', 'adjustment', 'churned'] as const) expect(by[key]).toBe(monthly.reduce((sum, b) => sum + b[key]!, 0));
    expect(by.previous! + by.new! + by.adjustment! - by.churned!).toBe(by.current);
  });

  it('stops at the reference month and has no bridge for the first one', () => {
    expect(periodBridge(year, '2026-02')!.rows.at(-1)).toEqual({ key: 'current', label: 'Fev/26', amount: 250_000 });
    expect(periodBridge(year, '2026-02')!.left).toEqual([]);
    expect(periodBridge(year, '2026-01')).toBeNull();
  });
});

describe('noBillingLabel', () => {
  const at = (month: string, billed = 0, received = 0) => evolutionMonth({ month: month as `${number}-${number}`, billed, received });
  it('names the first months without money', () => {
    expect(noBillingLabel([at('2026-01'), at('2026-02'), at('2026-03', 100)])).toBe('Jan e Fev/26 sem faturamento');
    expect(noBillingLabel([at('2026-01'), at('2026-02'), at('2026-03'), at('2026-04', 0, 5)])).toBe('Jan a Mar/26 sem faturamento');
    expect(noBillingLabel([at('2025-12'), at('2026-01'), at('2026-02', 1)])).toBe('Dez/25 e Jan/26 sem faturamento');
    expect(noBillingLabel([at('2026-01'), at('2026-02', 1)])).toBe('Jan/26 sem faturamento');
  });

  it('says nothing when the first month has money or no month has any', () => {
    expect(noBillingLabel(m)).toBeNull();
    expect(noBillingLabel([at('2026-01'), at('2026-02')])).toBeNull();
  });
});

describe('evolutionCsv', () => {
  it('exports the table, newest first, with amounts as numbers', () => {
    const lines = evolutionCsv(evolutionRows(m)).replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('"Mês";"Ativos";"Novos";"Encerrados";"Honorário mensal";"Variação do honorário";"Ticket médio";"Faturado";"Recebido"');
    expect(lines[1]).toBe('"Out/26 (parcial)";"3";"0";"1";"1600,00";"-300,00";"800,00";"1400,00";"1593,00"');
    expect(lines[3]).toBe('"Ago/26";"2";"1";"0";"1600,00";"";"800,00";"50,00";"50,00"');
  });
});
