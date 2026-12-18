// Conferência por cliente (redesign 18/12/2026): the situation of each client (received, overdue, due
// today, upcoming), the parts of the month and the numbers on top. Pure: `today` comes from the caller.
import { diffInDays, formatDateBR, type ClientTotalsResponse } from '@effinance/shared';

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

export type ClientTotalsFilter = 'all' | 'open' | 'received';

/** Clients by their first due date (then by name), filtered by "Em aberto" / "Recebidos". */
export function conferenciaRows(items: readonly ClientTotalsItem[], filter: ClientTotalsFilter = 'all'): ClientTotalsItem[] {
  const first = (i: ClientTotalsItem) => i.dues[0]?.date ?? '9999-12-31';
  return items
    .filter((i) => (filter === 'open' ? i.open > 0 : filter === 'received' ? i.open === 0 : true))
    .sort((a, b) => first(a).localeCompare(first(b)) || a.client.name.localeCompare(b.client.name, 'pt-BR'));
}
