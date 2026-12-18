// Pure logic of Relatórios › Evolução (spec §4): the finding of the month (charts' aria), the KPIs
// against the previous month, the bridges of the monthly fee (month and whole window) and the
// month-by-month rows. The API sends the months
// already aggregated (GET /reports/evolution); everything here is unit-tested.

import { EVOLUTION_METRIC_LABELS, formatBRL, formatMonthKey, MONTH_NAMES, type EvolutionMonth, type MonthKey } from '@effinance/shared';
import { csvMoney, toCsv } from '@/lib/csv';

const MINUS = '−';
const percent1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** +4 · −1 · 0 */
export function signedCount(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `${MINUS}${Math.abs(n)}`;
  return '0';
}

/** +R$ 4.800,00 · −R$ 300,00 · R$ 0,00 */
export function signedMoney(cents: number): string {
  if (cents > 0) return `+${formatBRL(cents)}`;
  if (cents < 0) return `${MINUS}${formatBRL(Math.abs(cents))}`;
  return formatBRL(0);
}

/** 0.419 → "+41,9%" · −0.158 → "−15,8%" · 0 → "0,0%" (one decimal, thousands separated). */
export function signedPercent(ratio: number): string {
  const text = `${percent1.format(Math.abs(ratio) * 100)}%`;
  const rounded = Math.round(ratio * 1000);
  if (rounded > 0) return `+${text}`;
  if (rounded < 0) return `${MINUS}${text}`;
  return '0,0%';
}

const wholePercent = (ratio: number) => `${Math.round(ratio * 100)}%`;
/** "outubro" (month name, lowercase, for "vs outubro"). */
export const monthName = (key: MonthKey) => MONTH_NAMES[Number(key.slice(5, 7)) - 1]!.toLowerCase();
const capitalized = (key: MonthKey) => MONTH_NAMES[Number(key.slice(5, 7)) - 1]!;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const movesText = (month: EvolutionMonth) =>
  `${plural(month.newClients, 'novo', 'novos')}, ${plural(month.churnedClients, 'encerrado', 'encerrados')}`;

/** The month and the one before it in the window (undefined for the first one). */
function pick(months: readonly EvolutionMonth[], ref: MonthKey) {
  const index = Math.max(0, months.findIndex((x) => x.month === ref));
  return { current: months[index], previous: index > 0 ? months[index - 1] : undefined };
}

/** "+R$ 4.800,00 (+41,9%)", or just the money when the previous fee was 0. */
function moneyChange(current: number, previous: number): string {
  const diff = current - previous;
  return previous === 0 ? signedMoney(diff) : `${signedMoney(diff)} (${signedPercent(diff / Math.abs(previous))})`;
}

/**
 * Subtitle of "Carteira mês a mês" (spec §4.3): "Novembro: +4 clientes (4 novos, 0 encerrados) ·
 * honorário mensal +R$ 4.800,00 (+41,9%) vs outubro"; "carteira estável" without moves; "base igual a"
 * when moves cancel out; the first month of the window has nothing to compare with.
 */
export function evolutionFinding(months: readonly EvolutionMonth[], ref: MonthKey): string {
  const { current, previous } = pick(months, ref);
  if (!current) return '';
  const name = capitalized(current.month);
  if (!previous) return `${name}: ${plural(current.activeClients, 'cliente ativo', 'clientes ativos')} · honorário mensal ${formatBRL(current.recurringFees)}`;
  const vs = monthName(previous.month);
  const base =
    current.netChange !== 0
      ? `${signedCount(current.netChange)} ${Math.abs(current.netChange) === 1 ? 'cliente' : 'clientes'} (${movesText(current)})`
      : current.newClients === 0 && current.churnedClients === 0
        ? `carteira estável em ${plural(current.activeClients, 'cliente', 'clientes')}`
        : `base igual a ${vs} (${movesText(current)})`;
  const fees =
    current.recurringFees === previous.recurringFees
      ? `honorário mensal igual a ${vs}`
      : `honorário mensal ${moneyChange(current.recurringFees, previous.recurringFees)} vs ${vs}`;
  return `${name}: ${base} · ${fees}`;
}

export type KpiTrend = { direction: 'up' | 'down' | 'flat'; tone: 'good' | 'bad' | 'neutral' };

/**
 * The comparison line under a KPI (pattern §10): a triangle (the only coloured part), the change in
 * bold ink and the rest in muted ink: "▲ +15,8% vs novembro", "= igual a novembro".
 */
export interface KpiCompare {
  trend: KpiTrend;
  strong: string;
  rest: string;
}

export interface EvolutionKpi {
  key: 'activeClients' | 'recurringFees' | 'averageFee' | 'billed';
  label: string;
  value: string;
  /** Null when there is nothing to compare with; then `note` says why. */
  compare: KpiCompare | null;
  note?: string;
  /** The footer in one line (for titles and aria). */
  footer: string;
}

const FLAT: KpiTrend = { direction: 'flat', tone: 'neutral' };
/** Up or down, good or bad (`neutral` keeps the triangle grey: a lower average is not bad news by itself). */
const trendOf = (diff: number, tone: 'signed' | 'neutral' = 'signed'): KpiTrend =>
  diff === 0 ? FLAT : { direction: diff > 0 ? 'up' : 'down', tone: tone === 'neutral' ? 'neutral' : diff > 0 ? 'good' : 'bad' };

function kpi(key: EvolutionKpi['key'], label: string, value: string, compare: KpiCompare | null, note?: string): EvolutionKpi {
  return { key, label, value, compare, note, footer: compare ? `${compare.strong} ${compare.rest}` : (note ?? '') };
}

/** "= igual a novembro". */
const same = (previous: EvolutionMonth): KpiCompare => ({ trend: FLAT, strong: 'igual', rest: `a ${monthName(previous.month)}` });

/**
 * The 4 KPIs of the reference month against the month before it (the monthly fee first: it is the
 * health of the portfolio). Each one has a short comparison: "igual a novembro", "−1 vs setembro",
 * "+15,8% vs novembro"; the colour lives on the triangle only.
 */
export function evolutionKpis(months: readonly EvolutionMonth[], ref: MonthKey): EvolutionKpi[] {
  const { current, previous } = pick(months, ref);
  if (!current) return [];
  const vs = previous ? `vs ${monthName(previous.month)}` : '';
  const none = 'sem o mês anterior na janela';

  // Honorário mensal recorrente.
  const feesDiff = previous ? current.recurringFees - previous.recurringFees : 0;
  const fees: KpiCompare | null = !previous
    ? null
    : feesDiff === 0
      ? same(previous)
      : { trend: trendOf(feesDiff), strong: moneyChange(current.recurringFees, previous.recurringFees), rest: vs };

  // Clientes ativos.
  const activeDiff = previous ? current.activeClients - previous.activeClients : 0;
  const active: KpiCompare | null = !previous ? null : activeDiff === 0 ? same(previous) : { trend: trendOf(activeDiff), strong: signedCount(activeDiff), rest: vs };

  // Ticket médio (grey triangle: a lower average is not bad news by itself).
  const average = current.clientsWithFee > 0 ? current.averageFee : null;
  const previousAverage = previous && previous.clientsWithFee > 0 ? previous.averageFee : null;
  const ticket: KpiCompare | null =
    average === null || !previous || previousAverage === null
      ? null
      : average === previousAverage
        ? same(previous)
        : { trend: trendOf(average - previousAverage, 'neutral'), strong: signedPercent((average - previousAverage) / previousAverage), rest: vs };
  const ticketNote = average === null ? 'nenhum cliente com vigência' : previous ? `sem vigência em ${monthName(previous.month)}` : none;

  // Faturado no mês.
  const billedDiff = previous ? current.billed - previous.billed : 0;
  const billed: KpiCompare | null =
    !previous || previous.billed === 0
      ? null
      : billedDiff === 0
        ? same(previous)
        : { trend: trendOf(billedDiff), strong: signedPercent(billedDiff / previous.billed), rest: vs };
  const billedNote = !previous ? none : `sem faturamento em ${monthName(previous.month)}`;

  return [
    kpi('recurringFees', EVOLUTION_METRIC_LABELS.recurringFees, formatBRL(current.recurringFees), fees, none),
    kpi('activeClients', EVOLUTION_METRIC_LABELS.activeClients, String(current.activeClients), active, none),
    kpi('averageFee', EVOLUTION_METRIC_LABELS.averageFee, average === null ? '—' : formatBRL(average), ticket, ticketNote),
    kpi('billed', 'Faturado no mês', formatBRL(current.billed), billed, billedNote),
  ];
}

export interface BridgeRow {
  key: 'previous' | 'new' | 'adjustment' | 'churned' | 'current';
  label: string;
  /** Cents; `adjustment` may be negative (a client lost its fee period, a lower renewal). */
  amount: number;
}

/**
 * Bridge of the monthly fee (spec §4.2): previous base + new − churned + adjustments = current base.
 * New = Σ fees of the month's new clients; churned = Σ fees they had at the end of the previous month;
 * adjustments = the rest (renewals, fee periods gained or lost). Null without the previous month.
 */
export function feeBridge(current: EvolutionMonth, previous: EvolutionMonth | undefined): BridgeRow[] | null {
  if (!previous) return null;
  const added = current.newList.reduce((sum, c) => sum + c.fee, 0);
  const churned = current.churnedList.reduce((sum, c) => sum + c.fee, 0);
  return [
    { key: 'previous', label: `Base de ${monthName(previous.month)}`, amount: previous.recurringFees },
    { key: 'new', label: `Novos (${current.newClients})`, amount: added },
    { key: 'adjustment', label: 'Reajustes', amount: current.recurringFees - previous.recurringFees - added + churned },
    { key: 'churned', label: `Encerrados (${current.churnedClients})`, amount: churned },
    { key: 'current', label: `Base de ${monthName(current.month)}`, amount: current.recurringFees },
  ];
}

export interface PeriodMove {
  id: string;
  name: string;
  month: MonthKey;
  /** "Fev/26". */
  monthLabel: string;
  /** The fee the client brought (new) or had at the end of the previous month (churned); 0 = no fee period. */
  fee: number;
}

export interface PeriodBridge {
  /** Base of the first month → new → adjustments → churned → base of the reference month. */
  rows: BridgeRow[];
  /** Who came in and who left after the first month, up to the reference one: largest fee first. */
  joined: PeriodMove[];
  left: PeriodMove[];
}

const byFee = (a: PeriodMove, b: PeriodMove) => b.fee - a.fee || a.month.localeCompare(b.month) || a.name.localeCompare(b.name, 'pt-BR');

/**
 * Bridge of the monthly fee over the whole window ("Honorário mensal no período"): from the base of the
 * first month to the base of the reference month. New and churned sum the moves of the months after the
 * first one (the first month's moves are already in its base); adjustments are the rest, so the bridge
 * equals the sum of the monthly bridges (`feeBridge`). Null when the reference is the first month.
 */
export function periodBridge(months: readonly EvolutionMonth[], ref: MonthKey): PeriodBridge | null {
  const end = months.findIndex((x) => x.month === ref);
  if (end <= 0) return null;
  const first = months[0]!;
  const last = months[end]!;
  const span = months.slice(1, end + 1);
  const move = (month: MonthKey) => (c: { id: string; name: string; fee: number }): PeriodMove => ({
    id: `${month}:${c.id}`,
    name: c.name,
    month,
    monthLabel: formatMonthKey(month, 'short'),
    fee: c.fee,
  });
  const joined = span.flatMap((x) => x.newList.map(move(x.month))).sort(byFee);
  const left = span.flatMap((x) => x.churnedList.map(move(x.month))).sort(byFee);
  const added = joined.reduce((sum, c) => sum + c.fee, 0);
  const churned = left.reduce((sum, c) => sum + c.fee, 0);
  const newCount = span.reduce((sum, x) => sum + x.newClients, 0);
  const churnedCount = span.reduce((sum, x) => sum + x.churnedClients, 0);
  return {
    rows: [
      { key: 'previous', label: formatMonthKey(first.month, 'short'), amount: first.recurringFees },
      { key: 'new', label: `Novos (${newCount})`, amount: added },
      { key: 'adjustment', label: 'Reajustes', amount: last.recurringFees - first.recurringFees - added + churned },
      { key: 'churned', label: `Encerrados (${churnedCount})`, amount: churned },
      { key: 'current', label: formatMonthKey(last.month, 'short'), amount: last.recurringFees },
    ],
    joined,
    left,
  };
}

/**
 * Status chip of "Faturado e recebido por mês" for the first months with nothing billed nor received:
 * "Jan/26 sem faturamento", "Jan e Fev/26 sem faturamento", "Jan a Mar/26 …", "Dez/25 a Fev/26 …".
 * Null when the first month already has money (or no month has any).
 */
export function noBillingLabel(months: readonly EvolutionMonth[]): string | null {
  let n = 0;
  while (n < months.length && months[n]!.billed === 0 && months[n]!.received === 0) n++;
  if (n === 0 || n === months.length) return null;
  const a = formatMonthKey(months[0]!.month, 'short');
  const b = formatMonthKey(months[n - 1]!.month, 'short');
  if (n === 1) return `${a} sem faturamento`;
  const sameYear = a.slice(4) === b.slice(4);
  const head = sameYear ? a.slice(0, 3) : a;
  return `${head} ${n === 2 ? 'e' : 'a'} ${b} sem faturamento`;
}

export interface EvolutionRow {
  month: MonthKey;
  /** "Out/26". */
  label: string;
  activeClients: number;
  newClients: number;
  churnedClients: number;
  netChange: number;
  recurringFees: number;
  /** Against the month below; null for the oldest one (no previous month in the window). */
  feesChange: number | null;
  /** Null without any client with a fee period. */
  averageFee: number | null;
  billed: number;
  received: number;
  /** received ÷ billed (may pass 100%); null when nothing was billed. */
  receivedShare: number | null;
  partial: boolean;
  /** The oldest month of the window: the table shows "—" in the changes. */
  first: boolean;
  source: EvolutionMonth;
}

/** Rows of "Mês a mês", newest first. */
export function evolutionRows(months: readonly EvolutionMonth[]): EvolutionRow[] {
  return months
    .map((x, i) => {
      const previous = i > 0 ? months[i - 1] : undefined;
      return {
        month: x.month,
        label: formatMonthKey(x.month, 'short'),
        activeClients: x.activeClients,
        newClients: x.newClients,
        churnedClients: x.churnedClients,
        netChange: x.netChange,
        recurringFees: x.recurringFees,
        feesChange: previous ? x.recurringFees - previous.recurringFees : null,
        averageFee: x.clientsWithFee > 0 ? x.averageFee : null,
        billed: x.billed,
        received: x.received,
        receivedShare: x.billed > 0 ? x.received / x.billed : null,
        partial: x.partial,
        first: i === 0,
        source: x,
      };
    })
    .reverse();
}

/**
 * Subtitle of "Faturado, recebido e honorário mensal": what came in against what was billed in the
 * reference month and how the billed moved; the partial month is said with its day.
 */
export function moneyFinding(months: readonly EvolutionMonth[], ref: MonthKey): string {
  const { current, previous } = pick(months, ref);
  if (!current) return '';
  const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const parts: string[] = [];
  if (current.partial) parts.push(`${capitalized(current.month)} até ${day(current.asOf)}: recebido ${formatBRL(current.received)}`);
  else parts.push(`${capitalized(current.month)}: ${current.billed > 0 ? `recebido ${wholePercent(current.received / current.billed)} do faturado` : `recebido ${formatBRL(current.received)}, nada faturado`}`);
  if (previous && previous.billed > 0) {
    const diff = current.billed - previous.billed;
    parts.push(diff === 0 ? `faturado igual a ${monthName(previous.month)}` : `faturado ${signedPercent(diff / previous.billed)} vs ${monthName(previous.month)}`);
  }
  const last = months.at(-1);
  if (last && last.partial && last.month !== current.month) parts.push(`${monthName(last.month)} parcial (até ${day(last.asOf)})`);
  return parts.join(' · ');
}

/** "Mês a mês" as CSV (the table's columns, newest first; amounts as numbers). */
export function evolutionCsv(rows: readonly EvolutionRow[]): string {
  return toCsv(
    ['Mês', 'Ativos', 'Novos', 'Encerrados', 'Honorário mensal', 'Variação do honorário', 'Ticket médio', 'Faturado', 'Recebido'],
    rows.map((r) => [
      `${r.label}${r.partial ? ' (parcial)' : ''}`,
      r.activeClients,
      r.newClients,
      r.churnedClients,
      csvMoney(r.recurringFees),
      r.feesChange === null ? '' : csvMoney(r.feesChange),
      r.averageFee === null ? '' : csvMoney(r.averageFee),
      csvMoney(r.billed),
      csvMoney(r.received),
    ]),
  );
}
