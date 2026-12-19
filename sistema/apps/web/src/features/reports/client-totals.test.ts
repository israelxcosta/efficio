import { describe, expect, it } from 'vitest';
import { dueDateOptionLabel } from './components/client-totals-tab';
import {
  clientSituation,
  clientTotalsSummary,
  conferenciaRows,
  dueDatesLabel,
  monthParts,
  nextClientTotalsSort,
  parseClientTotalsSort,
  situationLabel,
  type ClientTotalsItem,
} from './client-totals-logic';

describe('conferência: filtro por dia de vencimento (dono, 14/12/2026)', () => {
  it('opção mostra a data e quantos clientes vencem nela', () => {
    expect(dueDateOptionLabel({ date: '2026-12-05', clients: 12 })).toBe('05/12/2026 · 12 clientes');
    expect(dueDateOptionLabel({ date: '2026-12-15', clients: 1 })).toBe('15/12/2026 · 1 cliente');
  });
});

// Redesign 18/12/2026: vencimento, situação, partes do mês e números do topo.

const TODAY = '2026-12-15';
function item(name: string, dues: { date: string; amount: number; open: number }[], employeeCount = 0): ClientTotalsItem {
  const total = dues.reduce((a, d) => a + d.amount, 0);
  const open = dues.reduce((a, d) => a + d.open, 0);
  return {
    client: { id: name, name }, document: null, dues, fees: total, employees: 0, employeeCount, others: 0,
    total, received: total - open, open, entries: dues.length,
  };
}
const items = [
  item('Transportadora Rota Sul Ltda', [{ date: '2026-12-21', amount: 550_000, open: 550_000 }], 14),
  item('Farmácia Vida Saudável Ltda', [{ date: '2026-12-03', amount: 150_000, open: 0 }, { date: '2026-12-07', amount: 95_000, open: 0 }]),
  item('Instituto Aprender Educação Ltda', [{ date: '2026-12-10', amount: 110_000, open: 110_000 }]),
  item('Juliana Prado Design', [{ date: '2026-12-15', amount: 18_000, open: 18_000 }]),
  item('Padaria Pão Quente Ltda', [{ date: '2026-12-07', amount: 102_500, open: 0 }], 7),
];

describe('conferência: situação de cada cliente', () => {
  it('recebido, vencido há N dias, vence hoje e a vencer', () => {
    expect(clientSituation(items[1]!.dues, TODAY)).toEqual({ kind: 'received' });
    expect(clientSituation(items[2]!.dues, TODAY)).toEqual({ kind: 'overdue', days: 5, since: '2026-12-10' });
    expect(clientSituation(items[3]!.dues, TODAY)).toEqual({ kind: 'today' });
    expect(clientSituation(items[0]!.dues, TODAY)).toEqual({ kind: 'upcoming' });
    expect(situationLabel({ kind: 'overdue', days: 5, since: '2026-12-10' })).toBe('Vencido há 5 dias');
    expect(situationLabel({ kind: 'overdue', days: 1, since: '2026-12-14' })).toBe('Vencido há 1 dia');
    expect(situationLabel({ kind: 'today' })).toBe('Vence hoje');
    expect(situationLabel({ kind: 'upcoming' })).toBe('A vencer');
    expect(situationLabel({ kind: 'received' })).toBe('Recebido');
  });

  it('o vencido mais antigo em aberto manda, mesmo com outro dia a vencer', () => {
    const dues = [
      { date: '2026-12-05', amount: 100, open: 0 },
      { date: '2026-12-12', amount: 100, open: 100 },
      { date: '2026-12-20', amount: 100, open: 100 },
    ];
    expect(clientSituation(dues, TODAY)).toEqual({ kind: 'overdue', days: 3, since: '2026-12-12' });
  });
});

describe('conferência: datas de vencimento', () => {
  it('uma data, várias no mesmo mês e meses diferentes', () => {
    expect(dueDatesLabel(['2026-12-07'])).toBe('07/12/2026');
    expect(dueDatesLabel(['2026-12-07', '2026-12-03'])).toBe('03 e 07/12/2026');
    expect(dueDatesLabel(['2026-12-03', '2026-12-07', '2026-12-10'])).toBe('03, 07 e 10/12/2026');
    expect(dueDatesLabel(['2026-11-28', '2026-12-03'])).toBe('28/11/2026 e 03/12/2026');
    expect(dueDatesLabel([])).toBe('—');
  });
});

describe('conferência: partes do mês e números do topo', () => {
  it('as quatro partes somam o total', () => {
    const p = monthParts(items, TODAY);
    expect(p).toEqual({ received: 347_500, overdue: 110_000, dueToday: 18_000, upcoming: 550_000 });
    expect(p.received + p.overdue + p.dueToday + p.upcoming).toBe(items.reduce((a, i) => a + i.total, 0));
  });

  it('a receber, recebido, em aberto e vencido com clientes e "desde"', () => {
    expect(clientTotalsSummary(items, TODAY)).toEqual({
      total: 1_025_500, clients: 5, received: 347_500, receivedClients: 2, open: 678_000, openClients: 3,
      overdue: 110_000, overdueClients: 1, overdueSince: '2026-12-10', employeeCount: 21,
    });
    expect(clientTotalsSummary([], TODAY).overdueSince).toBeNull();
  });

  it('ordem por vencimento e filtro Todos · Em aberto · Recebidos', () => {
    expect(conferenciaRows(items).map((i) => i.client.name)).toEqual([
      'Farmácia Vida Saudável Ltda',
      'Padaria Pão Quente Ltda',
      'Instituto Aprender Educação Ltda',
      'Juliana Prado Design',
      'Transportadora Rota Sul Ltda',
    ]);
    expect(conferenciaRows(items, 'open').map((i) => i.client.name)).toEqual(['Instituto Aprender Educação Ltda', 'Juliana Prado Design', 'Transportadora Rota Sul Ltda']);
    expect(conferenciaRows(items, 'received').map((i) => i.client.name)).toEqual(['Farmácia Vida Saudável Ltda', 'Padaria Pão Quente Ltda']);
  });
});

// Setas para ordenar (dono, 19/12/2026).
describe('conferência: ordem da lista', () => {
  const names = (rows: ClientTotalsItem[]) => rows.map((i) => i.client.name);

  it('cliente em ordem alfabética pt-BR, sem diferenciar acentos nem maiúsculas', () => {
    const list = [
      item('Ótica Central', [{ date: '2026-12-10', amount: 1, open: 0 }]),
      item('abacaxi Frutas', [{ date: '2026-12-10', amount: 1, open: 0 }]),
      item('Água Viva Ltda', [{ date: '2026-12-10', amount: 1, open: 0 }]),
      item('Oficina 10', [{ date: '2026-12-10', amount: 1, open: 0 }]),
      item('Oficina 9', [{ date: '2026-12-10', amount: 1, open: 0 }]),
    ];
    expect(names(conferenciaRows(list, 'all', { field: 'name', dir: 'asc' }, TODAY))).toEqual([
      'abacaxi Frutas', 'Água Viva Ltda', 'Oficina 9', 'Oficina 10', 'Ótica Central',
    ]);
    expect(names(conferenciaRows(list, 'all', { field: 'name', dir: 'desc' }, TODAY))).toEqual([
      'Ótica Central', 'Oficina 10', 'Oficina 9', 'Água Viva Ltda', 'abacaxi Frutas',
    ]);
  });

  it('vencimento pelo primeiro dia, nos dois sentidos; o padrão é o vencimento crescente', () => {
    expect(conferenciaRows(items, 'all', { field: 'due', dir: 'asc' }, TODAY)).toEqual(conferenciaRows(items));
    expect(names(conferenciaRows(items, 'all', { field: 'due', dir: 'desc' }, TODAY))).toEqual([
      'Transportadora Rota Sul Ltda',
      'Juliana Prado Design',
      'Instituto Aprender Educação Ltda',
      // Farmácia vence nos dias 03 e 07: conta o primeiro (03), então fica depois da Padaria (07).
      'Padaria Pão Quente Ltda',
      'Farmácia Vida Saudável Ltda',
    ]);
  });

  it('valores: o "—" (zero) vai para o começo na crescente e para o fim na decrescente', () => {
    const list = [
      { ...item('B', [{ date: '2026-12-10', amount: 300, open: 0 }]), others: 0 },
      { ...item('A', [{ date: '2026-12-10', amount: 100, open: 0 }]), others: 100 },
      { ...item('C', [{ date: '2026-12-10', amount: 200, open: 0 }]), others: 0 },
      { ...item('D', [{ date: '2026-12-10', amount: 500, open: 0 }]), others: 500 },
    ];
    expect(names(conferenciaRows(list, 'all', { field: 'others', dir: 'asc' }, TODAY))).toEqual(['B', 'C', 'A', 'D']);
    expect(names(conferenciaRows(list, 'all', { field: 'others', dir: 'desc' }, TODAY))).toEqual(['D', 'A', 'B', 'C']);
    expect(names(conferenciaRows(list, 'all', { field: 'total', dir: 'desc' }, TODAY))).toEqual(['D', 'B', 'C', 'A']);
    expect(names(conferenciaRows(items, 'all', { field: 'open', dir: 'asc' }, TODAY)).slice(0, 2)).toEqual([
      'Farmácia Vida Saudável Ltda',
      'Padaria Pão Quente Ltda',
    ]);
  });

  it('situação: vencido há mais tempo, vence hoje, a vencer e recebido (e o inverso)', () => {
    const list = [
      ...items,
      item('Vencida há mais tempo Ltda', [{ date: '2026-12-02', amount: 100, open: 100 }]),
      item('A vencer depois Ltda', [{ date: '2026-12-28', amount: 100, open: 100 }]),
    ];
    const asc = names(conferenciaRows(list, 'all', { field: 'situation', dir: 'asc' }, TODAY));
    expect(asc).toEqual([
      'Vencida há mais tempo Ltda',
      'Instituto Aprender Educação Ltda',
      'Juliana Prado Design',
      'Transportadora Rota Sul Ltda',
      'A vencer depois Ltda',
      'Farmácia Vida Saudável Ltda',
      'Padaria Pão Quente Ltda',
    ]);
    const desc = names(conferenciaRows(list, 'all', { field: 'situation', dir: 'desc' }, TODAY));
    expect(desc.slice(0, 2).sort()).toEqual(['Farmácia Vida Saudável Ltda', 'Padaria Pão Quente Ltda']);
    expect(desc.slice(2)).toEqual([...asc.slice(0, 5)].reverse());
  });

  it('filtro e ordem juntos', () => {
    expect(names(conferenciaRows(items, 'open', { field: 'open', dir: 'desc' }, TODAY))).toEqual([
      'Transportadora Rota Sul Ltda',
      'Instituto Aprender Educação Ltda',
      'Juliana Prado Design',
    ]);
  });

  it('clique alterna crescente e decrescente; coluna nova começa crescente; URL inválida volta ao padrão', () => {
    expect(nextClientTotalsSort({ field: 'due', dir: 'asc' }, 'due')).toEqual({ field: 'due', dir: 'desc' });
    expect(nextClientTotalsSort({ field: 'due', dir: 'desc' }, 'due')).toEqual({ field: 'due', dir: 'asc' });
    expect(nextClientTotalsSort({ field: 'due', dir: 'desc' }, 'name')).toEqual({ field: 'name', dir: 'asc' });
    expect(parseClientTotalsSort('total_desc')).toEqual({ field: 'total', dir: 'desc' });
    expect(parseClientTotalsSort(null)).toEqual({ field: 'due', dir: 'asc' });
    expect(parseClientTotalsSort('valor_up')).toEqual({ field: 'due', dir: 'asc' });
  });
});
