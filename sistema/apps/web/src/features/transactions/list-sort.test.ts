import { describe, expect, it } from 'vitest';
import type { Transaction } from '@effinance/shared';
import { nextTxSort, parseTxSort, sortTransactions, txSortParam, type TxSort } from './list-sort';

const tx = (over: Partial<Transaction>) =>
  ({ id: 'x', type: 'expense', description: '', amount: 0, date: '2026-12-01', category: null, subcategory: null, contact: null, account: null, creditCard: null, ...over }) as Transaction;
const ref = (name: string) => ({ id: name, name }) as never;

const rows = [
  tx({ id: 'a', description: 'Ótica', amount: 5_000, date: '2026-12-03', category: ref('Saúde'), contact: ref('Zeca Lentes 12345678901'), account: ref('Itaú') }),
  tx({ id: 'b', type: 'income', description: 'abacate', amount: 20_000, date: '2026-12-01', category: ref('Água'), account: ref('Bradesco') }),
  tx({ id: 'c', description: 'Água', amount: 30_000, date: '2026-12-02', contact: ref('Álvaro'), creditCard: ref('Nubank'), account: ref('Itaú') }),
  tx({ id: 'd', type: 'income', description: 'oficina', amount: 1_000, date: '2026-12-02', category: ref('agenda') }),
];
const ids = (sort: TxSort) => sortTransactions(rows, sort, { tx: (r) => r }).map((r) => r.id);

describe('ordem das listas de lançamentos', () => {
  it('descrição em pt-BR sem diferenciar acentos nem maiúsculas', () => {
    expect(ids({ field: 'description', dir: 'asc' })).toEqual(['b', 'c', 'd', 'a']);
    expect(ids({ field: 'description', dir: 'desc' })).toEqual(['a', 'd', 'c', 'b']);
  });

  it('valor com sinal: saídas negativas, maior valor = maior entrada', () => {
    expect(ids({ field: 'amount', dir: 'desc' })).toEqual(['b', 'd', 'a', 'c']);
    expect(ids({ field: 'amount', dir: 'asc' })).toEqual(['c', 'a', 'd', 'b']);
    // A list of one kind (Transferências, fatura) ranks by the amount as shown.
    expect(sortTransactions(rows, { field: 'amount', dir: 'desc' }, { tx: (r) => r, amount: (r) => r.amount }).map((r) => r.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('categoria, cliente/fornecedor e conta; sem o dado vai para o fim nos dois sentidos', () => {
    expect(ids({ field: 'category', dir: 'asc' })).toEqual(['d', 'b', 'a', 'c']);
    expect(ids({ field: 'category', dir: 'desc' })).toEqual(['a', 'b', 'd', 'c']);
    // The MEI's CPF is not part of the name; "Álvaro" before "Zeca".
    expect(ids({ field: 'contact', dir: 'asc' })).toEqual(['c', 'a', 'b', 'd']);
    expect(ids({ field: 'contact', dir: 'desc' })).toEqual(['a', 'c', 'b', 'd']);
    // The card of a card purchase, not its account.
    expect(ids({ field: 'account', dir: 'asc' })).toEqual(['b', 'a', 'c', 'd']);
    expect(ids({ field: 'account', dir: 'desc' })).toEqual(['c', 'a', 'b', 'd']);
  });

  it('data: empates na ordem recebida; decrescente é a lista cronológica de cabeça para baixo', () => {
    expect(ids({ field: 'date', dir: 'asc' })).toEqual(['b', 'c', 'd', 'a']);
    expect(ids({ field: 'date', dir: 'desc' })).toEqual(['a', 'd', 'c', 'b']);
    // Another date (the statement's effective date).
    const paidOn: Record<string, string> = { a: '2026-11-30', b: '2026-12-05', c: '2026-12-01', d: '2026-12-02' };
    expect(sortTransactions(rows, { field: 'date', dir: 'asc' }, { tx: (r) => r, date: (r) => paidOn[r.id]! }).map((r) => r.id)).toEqual(['a', 'c', 'd', 'b']);
  });

  it('não altera a lista recebida', () => {
    const before = rows.map((r) => r.id);
    ids({ field: 'amount', dir: 'asc' });
    expect(rows.map((r) => r.id)).toEqual(before);
  });
});

describe('?ordem= na URL', () => {
  const byDate: TxSort = { field: 'date', dir: 'asc' };
  it('lê, recusa o desconhecido e o que a tela não oferece', () => {
    expect(parseTxSort('amount_desc', byDate)).toEqual({ field: 'amount', dir: 'desc' });
    expect(parseTxSort('contact_asc', byDate)).toEqual({ field: 'contact', dir: 'asc' });
    expect(parseTxSort('amount_up', byDate)).toEqual(byDate);
    expect(parseTxSort('status_asc', byDate)).toEqual(byDate);
    expect(parseTxSort(null, byDate)).toEqual(byDate);
    expect(parseTxSort('contact_asc', byDate, ['date', 'amount'])).toEqual(byDate);
  });
  it('a ordem padrão sai da URL', () => {
    expect(txSortParam(byDate, byDate)).toBeNull();
    expect(txSortParam({ field: 'amount', dir: 'desc' }, byDate)).toBe('amount_desc');
    expect(txSortParam(byDate, { field: 'date', dir: 'desc' })).toBe('date_asc');
  });
  it('clicar: crescente primeiro; a coluna ativa inverte', () => {
    expect(nextTxSort(byDate, 'amount')).toEqual({ field: 'amount', dir: 'asc' });
    expect(nextTxSort({ field: 'amount', dir: 'asc' }, 'amount')).toEqual({ field: 'amount', dir: 'desc' });
    expect(nextTxSort({ field: 'amount', dir: 'desc' }, 'amount')).toEqual({ field: 'amount', dir: 'asc' });
  });
});
