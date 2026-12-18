import { describe, expect, it } from 'vitest';
import { contactFacts, contactTotals, sortContacts, type ContactRow } from './contacts-logic';

const row = (name: string, income: number, expense: number, count = 1): ContactRow => ({
  contactId: name,
  name,
  income,
  expense,
  net: income - expense,
  count,
  incomeValues: [],
  expenseValues: [],
  openIncome: 0,
  openExpense: 0,
  lastDate: null,
});

const rows = [row('A', 100, 0), row('B', 50, 80), row('C', 0, 200), row('D', 300, 10)];

describe('relatório de contatos (redesenho 14/12/2026)', () => {
  it('ordena por movimento, receitas, despesas e resultado (maior primeiro; nome desempata)', () => {
    expect(sortContacts(rows, 'movement').map((r) => r.name)).toEqual(['D', 'C', 'B', 'A']);
    expect(sortContacts(rows, 'income').map((r) => r.name)).toEqual(['D', 'A', 'B', 'C']);
    expect(sortContacts(rows, 'expense').map((r) => r.name)).toEqual(['C', 'B', 'D', 'A']);
    expect(sortContacts(rows, 'net').map((r) => r.name)).toEqual(['D', 'A', 'B', 'C']);
    expect(sortContacts([row('Zeta', 10, 0), row('Alfa', 10, 0)], 'income').map((r) => r.name)).toEqual(['Alfa', 'Zeta']);
  });

  it('totais: receitas, despesas, resultado, contatos de cada lado e o maior movimento', () => {
    expect(contactTotals(rows)).toEqual({
      income: 450,
      expense: 290,
      net: 160,
      count: 4,
      incomeContacts: 3,
      expenseContacts: 3,
      maxMovement: 310,
      maxSide: 300,
    });
    expect(contactTotals([])).toMatchObject({ income: 0, expense: 0, net: 0, maxMovement: 0 });
  });
});

describe('números de apoio do contato escolhido', () => {
  const client: ContactRow = {
    ...row('Tecnova Soluções em Software Ltda', 2_336_000, 116_800, 20),
    incomeValues: [0, 0, 233_600, 233_600, 233_600, 233_600, 233_600, 233_600, 233_600, 233_600, 233_600, 233_600],
    expenseValues: [0, 0, 0, 0, 58_400, 0, 0, 58_400, 0, 0, 0, 0],
    openIncome: 228_000,
    lastDate: '2026-12-10',
  };

  it('média do lado principal desde o primeiro movimento, participação, último lançamento e em aberto', () => {
    expect(contactFacts(client, { income: 13_228_724, expense: 1_881_650 }, 'month')).toEqual({
      side: 'income',
      average: 233_600,
      averageLabel: 'Média por mês',
      share: 2_336_000 / 13_228_724,
      shareLabel: 'Participação nas receitas',
      lastDate: '2026-12-10',
      open: 228_000,
    });
  });

  it('fornecedor: o lado das despesas; sem total, sem participação', () => {
    const supplier: ContactRow = { ...row('Energia Paulista', 0, 168_000, 6), expenseValues: [0, 28_000, 28_000, 28_000, 28_000, 28_000, 28_000], openExpense: 28_000 };
    expect(contactFacts(supplier, { income: 0, expense: 168_000 }, 'week')).toMatchObject({
      side: 'expense',
      average: 28_000,
      averageLabel: 'Média por semana',
      share: 1,
      shareLabel: 'Participação nas despesas',
      open: 28_000,
    });
    expect(contactFacts(supplier, { income: 0, expense: 0 }, 'month').share).toBeNull();
    expect(contactFacts(row('Vazio', 0, 0), { income: 0, expense: 0 }, 'month').average).toBe(0);
  });
});
