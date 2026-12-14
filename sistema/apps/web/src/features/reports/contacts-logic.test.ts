import { describe, expect, it } from 'vitest';
import { contactTotals, sortContacts, type ContactRow } from './contacts-logic';

const row = (name: string, income: number, expense: number, count = 1): ContactRow => ({
  contactId: name,
  name,
  income,
  expense,
  net: income - expense,
  count,
  incomeValues: [],
  expenseValues: [],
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
    });
    expect(contactTotals([])).toMatchObject({ income: 0, expense: 0, net: 0, maxMovement: 0 });
  });
});
