// Conferência por cliente (Relatórios › Conferência): the situation of each client, the numbers on top and
// the rows in the chosen order. Shared by the screen and the PDF (19/12/2026), so both list the same
// clients in the same order. Pure: `today` comes from the caller.
import type { ClientTotalsResponse } from '../types';
import { diffInDays, formatDateBR, formatMonthKey, endOfMonth } from './dates';

export type ClientTotalsItem = ClientTotalsResponse['items'][number];
type Due = ClientTotalsItem['dues'][number];

export type ClientSituation =
  | { kind: 'received' }
  | { kind: 'overdue'; days: number; since: string }
  | { kind: 'today' }
  | { kind: 'upcoming' };

/**
 * Worst situation among the client's open due dates: overdue (the oldest open date before today) beats
 * due today, which beats upcoming. Nothing open = received.
 */
export function clientSituation(dues: readonly Due[], today: string): ClientSituation {
  const open = dues.filter((d) => d.open > 0).map((d) => d.date).sort();
  if (open.length === 0) return { kind: 'received' };
  const first = open[0]!;
  if (first < today) return { kind: 'overdue', days: diffInDays(today, first), since: first };
  if (first === today) return { kind: 'today' };
  return { kind: 'upcoming' };
}

export function situationLabel(s: ClientSituation): string {
  switch (s.kind) {
    case 'received':
      return 'Recebido';
    case 'overdue':
      return s.days === 1 ? 'Vencido há 1 dia' : `Vencido há ${s.days} dias`;
    case 'today':
      return 'Vence hoje';
    default:
      return 'A vencer';
  }
}

/**
 * The client's due dates in one short text: "07/12/2026", "03 e 07/12/2026", "03, 07 e 10/12/2026"
 * (same month), or the full dates when the months differ ("28/11/2026 e 03/12/2026").
 */
export function dueDatesLabel(dates: readonly string[]): string {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return '—';
  const join = (parts: string[]) => (parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`);
  const sameMonth = sorted.every((d) => d.slice(0, 7) === sorted[0]!.slice(0, 7));
  if (sorted.length > 1 && sameMonth) {
    const last = sorted[sorted.length - 1]!;
    return join([...sorted.slice(0, -1).map((d) => d.slice(8, 10)), formatDateBR(last)]);
  }
  return join(sorted.map((d) => formatDateBR(d)));
}

export interface MonthParts {
  received: number;
  overdue: number;
  dueToday: number;
  upcoming: number;
}

/** The whole month in four parts that add up to the total: received, overdue, due today and upcoming. */
export function monthParts(items: readonly ClientTotalsItem[], today: string): MonthParts {
  const parts: MonthParts = { received: 0, overdue: 0, dueToday: 0, upcoming: 0 };
  for (const i of items) {
    parts.received += i.received;
    for (const d of i.dues) {
      if (d.open <= 0) continue;
      if (d.date < today) parts.overdue += d.open;
      else if (d.date === today) parts.dueToday += d.open;
      else parts.upcoming += d.open;
    }
  }
  return parts;
}

export interface ClientTotalsSummary {
  total: number;
  clients: number;
  received: number;
  /** Clients with nothing open. */
  receivedClients: number;
  open: number;
  openClients: number;
  overdue: number;
  overdueClients: number;
  /** Oldest open due date before today (null when nothing is overdue). */
  overdueSince: string | null;
  /** Employees billed (sum of each client's headcount). */
  employeeCount: number;
}

export function clientTotalsSummary(items: readonly ClientTotalsItem[], today: string): ClientTotalsSummary {
  const s: ClientTotalsSummary = {
    total: 0, clients: items.length, received: 0, receivedClients: 0, open: 0, openClients: 0,
    overdue: 0, overdueClients: 0, overdueSince: null, employeeCount: 0,
  };
  for (const i of items) {
    s.total += i.total;
    s.received += i.received;
    s.open += i.open;
    s.employeeCount += i.employeeCount;
    if (i.open > 0) s.openClients += 1;
    else s.receivedClients += 1;
    const late = i.dues.filter((d) => d.open > 0 && d.date < today);
    if (late.length) {
      s.overdueClients += 1;
      for (const d of late) {
        s.overdue += d.open;
        if (!s.overdueSince || d.date < s.overdueSince) s.overdueSince = d.date;
      }
    }
  }
  return s;
}

export const CLIENT_TOTALS_FILTERS = ['all', 'open', 'received'] as const;
export type ClientTotalsFilter = (typeof CLIENT_TOTALS_FILTERS)[number];
export const CLIENT_TOTALS_FILTER_LABELS: Record<ClientTotalsFilter, string> = {
  all: 'Todos',
  open: 'Em aberto',
  received: 'Recebidos',
};

/** Columns the list sorts by (owner, 19/12/2026: "setas para organizar"). */
export const CLIENT_TOTALS_SORT_FIELDS = ['name', 'due', 'fees', 'employees', 'others', 'total', 'received', 'open', 'situation'] as const;
export type ClientTotalsSortField = (typeof CLIENT_TOTALS_SORT_FIELDS)[number];
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];
export interface ClientTotalsSort {
  field: ClientTotalsSortField;
  dir: SortDirection;
}
/** The order the screen opens with: first due date, oldest first. */
export const DEFAULT_CLIENT_TOTALS_SORT: ClientTotalsSort = { field: 'due', dir: 'asc' };
export const CLIENT_TOTALS_SORT_LABELS: Record<ClientTotalsSortField, string> = {
  name: 'Cliente',
  due: 'Vencimento',
  fees: 'Honorários',
  employees: 'Empregados',
  others: 'Outros',
  total: 'Total',
  received: 'Recebido',
  open: 'Em aberto',
  situation: 'Situação',
};

/** "cliente_asc"-style value of the URL (`?ordem=`), or the default when absent or unknown. */
export function parseClientTotalsSort(value: string | null | undefined): ClientTotalsSort {
  const [field, dir] = (value ?? '').split('_');
  const f = CLIENT_TOTALS_SORT_FIELDS.find((x) => x === field);
  const d = SORT_DIRECTIONS.find((x) => x === dir);
  return f && d ? { field: f, dir: d } : DEFAULT_CLIENT_TOTALS_SORT;
}

/** Clicking a column: ascending first; the active column flips. */
export function nextClientTotalsSort(current: ClientTotalsSort, field: ClientTotalsSortField): ClientTotalsSort {
  return current.field === field ? { field, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' };
}

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const firstDue = (i: ClientTotalsItem) => i.dues[0]?.date ?? '9999-12-31';

/**
 * Rank of the situation, most urgent first: overdue (the longest overdue first), due today, upcoming
 * (the nearest first), received.
 */
function situationKey(i: ClientTotalsItem, today: string): [number, number] {
  const s = clientSituation(i.dues, today);
  if (s.kind === 'overdue') return [0, -s.days];
  if (s.kind === 'today') return [1, 0];
  if (s.kind === 'received') return [3, 0];
  const next = i.dues.find((d) => d.open > 0)?.date ?? today;
  return [2, diffInDays(next, today)];
}

/**
 * Clients filtered by "Em aberto" / "Recebidos", in the chosen order. Names compare in pt-BR without
 * accents or case; amounts are numbers (zero, shown as "—", is the smallest: first going up, last going
 * down). Ties go by first due date, then name, whatever the direction.
 */
export function conferenciaRows(
  items: readonly ClientTotalsItem[],
  filter: ClientTotalsFilter = 'all',
  sort: ClientTotalsSort = DEFAULT_CLIENT_TOTALS_SORT,
  today = '',
): ClientTotalsItem[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const byName = (a: ClientTotalsItem, b: ClientTotalsItem) => collator.compare(a.client.name, b.client.name);
  const tie = (a: ClientTotalsItem, b: ClientTotalsItem) => firstDue(a).localeCompare(firstDue(b)) || byName(a, b) || a.client.id.localeCompare(b.client.id);
  const primary = (a: ClientTotalsItem, b: ClientTotalsItem): number => {
    switch (sort.field) {
      case 'name':
        return byName(a, b);
      case 'due':
        return firstDue(a).localeCompare(firstDue(b));
      case 'situation': {
        const [ra, ka] = situationKey(a, today);
        const [rb, kb] = situationKey(b, today);
        return ra - rb || ka - kb;
      }
      default:
        return a[sort.field] - b[sort.field];
    }
  };
  return items
    .filter((i) => (filter === 'open' ? i.open > 0 : filter === 'received' ? i.open === 0 : true))
    .sort((a, b) => sign * primary(a, b) || tie(a, b));
}

/** "Dezembro de 2026" for a whole month, else "01/12/2026 a 15/01/2027". */
export function clientTotalsPeriodLabel(from: string, to: string): string {
  const wholeMonth = from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && to === endOfMonth(from);
  return wholeMonth ? formatMonthKey(from.slice(0, 7)) : `${formatDateBR(from)} a ${formatDateBR(to)}`;
}

/** Conferencia-2026-12.pdf (a whole month), Conferencia-2026-12-05.pdf (one due date) or with the period. */
export function clientTotalsPdfFileName(q: { from: string; to: string; dueDate?: string | null }): string {
  if (q.dueDate) return `Conferencia-${q.dueDate}.pdf`;
  const wholeMonth = q.from.slice(0, 7) === q.to.slice(0, 7) && q.from.endsWith('-01') && q.to === endOfMonth(q.from);
  return wholeMonth ? `Conferencia-${q.from.slice(0, 7)}.pdf` : `Conferencia-${q.from}-a-${q.to}.pdf`;
}
