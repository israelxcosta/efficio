import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Check, CheckCheck, Download, HandCoins } from 'lucide-react';
import { toast } from 'sonner';
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  RECEIPTS_ITEMS_LIMIT,
  diffInDays,
  formatDateBR,
  todayISO,
  type PaymentMethod,
  type ReceiptsGroup,
  type ReceiptsReportResponse,
  type Transaction,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricStrip } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import {
  axisProps,
  CHART_COLORS,
  CHART_TEXT,
  formatMoney,
  gridProps,
  LegendDot,
  moneyAxisFormatter,
  MoneyTooltip,
  periodAxisProps,
  SERIES_PALETTE,
  StripeDefs,
  stripeFill,
  useStripeScope,
  zeroLineProps,
} from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { niceDomain, yAxisWidth } from '@/components/charts/chart-scale';
import { StackBar } from '@/components/charts/stack-bar';
import { useAccounts } from '@/features/accounts/api';
import { useReconcile } from '@/features/transactions/api';
import { toastError } from '@/lib/notify';
import { saveBlob } from '@/lib/api';
import { cn, pluralize } from '@/lib/utils';
import { useReceiptsReport } from '../api';
import { receiptsCsv } from './receipts-csv';
import { cleanDescription, DAILY_BARS_MAX_DAYS, dayTicks, groupByDay, labelledBars, receiptsBars, type ReceiptsDayGroup } from './receipts-logic';

type MethodKey = PaymentMethod | 'none';
type Status = '' | 'reconciled' | 'pending';
const methodLabel = (k: MethodKey) => (k === 'none' ? 'Não informado' : PAYMENT_METHOD_LABELS[k]);

const STATUS_OPTIONS: { value: Status; label: string }[] = [
  { value: '', label: 'Todos' },
  { value: 'pending', label: 'A conferir' },
  { value: 'reconciled', label: 'Conferidos' },
];

/** Bold count + words, for the footers of the number strip ("6 recebimentos"). */
function Count({ n, children }: { n: ReactNode; children: ReactNode }) {
  return (
    <>
      <b className="tabular font-semibold text-fg">{n}</b> {children}
    </>
  );
}

/**
 * Relatórios → Recebimentos: money that came in by the day it was received (regime de caixa), to check
 * against the bank statement. Filters by account, method and checked/to check; one day-by-day table
 * (each day a heading with its total, its receipts below); the list exports to CSV.
 */
export function ReceiptsTab({ from, to }: { from: string; to: string }) {
  const [accountId, setAccountId] = useState('');
  const [method, setMethod] = useState<MethodKey | ''>('');
  const [status, setStatus] = useState<Status>('');
  const accounts = useAccounts();
  const report = useReceiptsReport({ from, to, accountId: accountId || undefined, method: method || undefined, status: status || undefined });
  const r = report.data;
  const reconcile = useReconcile();

  /** Marks (or clears) "conferido com o extrato" on the given receipts. */
  function setReconciled(ids: string[], reconciled: boolean) {
    if (!ids.length) return;
    reconcile.mutate(
      { ids, reconciled },
      {
        onSuccess: ({ updated }) => {
          if (ids.length > 1) toast.success(reconciled ? `${updated} recebimentos conferidos` : `${updated} conferências desfeitas`);
        },
        onError: (e) => toastError(e),
      },
    );
  }

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  function exportCsv() {
    if (!r) return;
    saveBlob(new Blob([receiptsCsv(r)], { type: 'text/csv;charset=utf-8' }), `recebimentos-${from}-a-${to}.csv`);
  }

  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <Select size_="sm" aria-label="Conta" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="min-w-40 flex-1 sm:flex-none">
        <option value="">Todas as contas</option>
        {(accounts.data ?? []).map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </Select>
      <Select size_="sm" aria-label="Forma de recebimento" value={method} onChange={(e) => setMethod(e.target.value as MethodKey | '')} className="min-w-40 flex-1 sm:flex-none">
        <option value="">Todas as formas</option>
        {[...PAYMENT_METHODS, 'none' as const].map((m) => (
          <option key={m} value={m}>
            {methodLabel(m)}
          </option>
        ))}
      </Select>
      <SegmentedControl ariaLabel="Conferência com o extrato" size="sm" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
      <div className="flex items-center gap-2 sm:ml-auto">
        <Badge size="md" className="text-fg">
          Regime de caixa
        </Badge>
        <Button variant="outline" size="toolbar" onClick={exportCsv} disabled={!r || r.items.length === 0}>
          <Download className="size-4" /> Exportar CSV
        </Button>
      </div>
    </div>
  );

  const pending = r ? r.total - r.reconciled : 0;
  const pendingCount = r ? r.count - r.reconciledCount : 0;
  const notInformedCount = r?.byMethod.find((g) => g.key === null)?.count ?? 0;
  const loading = !r;

  return (
    <div className={cn('flex flex-col gap-5 transition-opacity', report.isPlaceholderData && 'opacity-60')}>
      {filters}

      <MetricStrip
        cells={[
          {
            key: 'total',
            label: 'Total recebido',
            hero: true,
            loading,
            value: r ? formatMoney(r.total) : '',
            footer: r ? <Count n={r.count}>{r.count === 1 ? 'recebimento' : 'recebimentos'}</Count> : null,
          },
          {
            key: 'reconciled',
            label: 'Conferido com o extrato',
            loading,
            value: r ? formatMoney(r.reconciled) : '',
            footer: r ? <ProgressLine done={r.reconciledCount} of={r.count} /> : null,
          },
          {
            key: 'pending',
            label: 'A conferir',
            loading,
            value: r ? (pending ? formatMoney(pending) : <span className="text-subtle">{formatMoney(0)}</span>) : '',
            footer: r ? (
              pendingCount ? (
                <span className="inline-flex items-center gap-3">
                  <span>
                    <Count n={pendingCount}>{pendingCount === 1 ? 'recebimento' : 'recebimentos'}</Count>
                  </span>
                  {status !== 'pending' ? (
                    <button type="button" onClick={() => setStatus('pending')} className="font-semibold text-brand-text hover:underline">
                      Conferir
                    </button>
                  ) : null}
                </span>
              ) : (
                'nenhum'
              )
            ) : null,
          },
          {
            key: 'none',
            label: 'Sem forma informada',
            loading,
            value: r ? (r.notInformed ? formatMoney(r.notInformed) : <span className="text-subtle">{formatMoney(0)}</span>) : '',
            footer: r ? (notInformedCount ? <Count n={notInformedCount}>{notInformedCount === 1 ? 'recebimento' : 'recebimentos'}</Count> : 'nenhum') : null,
          },
        ]}
      />

      {r && r.count === 0 ? (
        <Card className="p-5">
          <EmptyState icon={<HandCoins />} title="Nenhum recebimento no período" />
        </Card>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
            <Card className="flex flex-col p-5">
              <CardHeader
                title={diffInDays(to, from) + 1 > DAILY_BARS_MAX_DAYS ? 'Recebido por mês' : 'Recebido por dia'}
                action={
                  <div className="flex flex-wrap items-center gap-3">
                    <LegendDot color={CHART_COLORS.income} label="Conferido" size="sm" />
                    <LegendDot color={CHART_COLORS.income} label="A conferir" striped size="sm" />
                  </div>
                }
              />
              <div className="mt-4 h-64">{r ? <ReceivedChart from={from} to={to} report={r} /> : <Skeleton className="h-full" />}</div>
            </Card>
            <Card className="p-5">
              <CardHeader title="Formas e contas" />
              {r ? (
                <div className="mt-4 flex flex-col gap-6">
                  <GroupParts title="Forma de recebimento" groups={r.byMethod} />
                  <GroupParts title="Conta" groups={r.byAccount} />
                </div>
              ) : (
                <SkeletonRows rows={5} />
              )}
            </Card>
          </div>

          <DayByDay report={r} pending={reconcile.isPending} onReconcile={setReconciled} />
        </>
      )}
    </div>
  );
}

/** "▬▬▬▬░░ 2 de 6": share of receipts already checked against the statement. */
function ProgressLine({ done, of }: { done: number; of: number }) {
  const pct = of ? Math.round((done / of) * 100) : 0;
  return (
    <span className="flex items-center gap-3">
      <span aria-hidden className="h-1.5 max-w-40 min-w-16 flex-1 overflow-hidden rounded-[2px] bg-bg-subtle">
        <span className="block h-full rounded-[2px]" style={{ width: `${pct}%`, backgroundColor: CHART_COLORS.income }} />
      </span>
      <span className="whitespace-nowrap">
        <b className="tabular font-semibold text-fg">{`${done} de ${of}`}</b>
      </span>
    </span>
  );
}

/** Parts of the whole (same design as the Visão geral): bar, then one line per group with count, value and %. */
function GroupParts({ title, groups }: { title: string; groups: ReceiptsGroup[] }) {
  let rank = 0;
  return (
    <section>
      <p className="mb-2 text-caption font-medium text-muted">{title}</p>
      <StackBar
        size="lg"
        rows
        segments={groups.map((g) => ({
          key: g.key ?? 'none',
          label: g.label,
          value: g.amount,
          ...(g.key === null ? { hatch: CHART_COLORS.neutralStrong } : { color: SERIES_PALETTE[Math.min(rank++ * 2, SERIES_PALETTE.length - 1)] }),
          detail: <span className="tabular">{g.count}</span>,
        }))}
      />
    </section>
  );
}

/** One bar per day of the range (per month past two months): full when checked, hatched when not. */
function ReceivedChart({ from, to, report }: { from: string; to: string; report: ReceiptsReportResponse }) {
  const scope = useStripeScope();
  const { grain, bars } = useMemo(() => receiptsBars(from, to, report.days), [from, to, report.days]);
  const axis = niceDomain(bars.map((b) => b.total));
  const today = todayISO();
  const todayBar = grain === 'day' ? bars.find((b) => b.key === today) : undefined;
  const last = bars[bars.length - 1];
  const labelled = labelledBars(bars);
  const byKey = new Map(bars.map((b) => [b.key, b]));
  // The total above the top of each bar: written by the hatched part, or by the full part when nothing is left to check.
  const valueLabel = (onPending: boolean) =>
    function ValueLabel(props: unknown) {
      const { x, y, width, value } = props as { x?: number | string; y?: number | string; width?: number | string; value?: unknown };
      const bar = byKey.get(String(value));
      if (!bar || !labelled.has(bar.key) || (bar.pending > 0) !== onPending) return null;
      return (
        <text x={Number(x) + Number(width) / 2} y={Number(y) - 6} textAnchor="middle" fill={CHART_COLORS.ink} fontSize={CHART_TEXT.value} className="tabular max-sm:hidden">
          {formatMoney(bar.total)}
        </text>
      );
    };
  const keyOf = new Map(bars.map((b) => [b.label, b.key]));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={bars} margin={{ left: 0, right: 8, top: 20 }} barCategoryGap="20%">
        <StripeDefs scope={scope} />
        <CartesianGrid {...gridProps} />
        {todayBar && last && todayBar !== last ? (
          <ReferenceArea x1={todayBar.label} x2={last.label} fill={CHART_COLORS.highlight} fillOpacity={1} ifOverflow="hidden" />
        ) : null}
        <XAxis
          dataKey="label"
          {...(grain === 'day' ? { ...axisProps, ticks: dayTicks(bars), interval: 0 } : periodAxisProps(bars.length))}
        />
        <YAxis {...axisProps} domain={axis.domain} ticks={axis.ticks} interval={0} tickFormatter={moneyAxisFormatter} width={yAxisWidth(axis.ticks)} />
        <ReferenceLine {...zeroLineProps} />
        {todayBar ? (
          <ReferenceLine
            x={todayBar.label}
            stroke={CHART_COLORS.axis}
            label={{ value: 'hoje', position: 'insideTopLeft', fill: CHART_COLORS.axis, fontSize: CHART_TEXT.axis, dy: -16 }}
          />
        ) : null}
        <Tooltip
          cursor={{ fill: CHART_COLORS.highlight }}
          content={
            <MoneyTooltip
              names={{ reconciled: 'Conferido', pending: 'A conferir' }}
              colors={{ reconciled: CHART_COLORS.income, pending: CHART_COLORS.income }}
              hideZero
              total
              labelFormatter={(label) => {
                const key = grain === 'day' ? keyOf.get(String(label)) : undefined;
                return key ? formatDateBR(key) : String(label ?? '');
              }}
            />
          }
        />
        <Bar dataKey="reconciled" stackId="r" fill={CHART_COLORS.income} maxBarSize={24} {...chartMotion()}>
          {labelled.size ? <LabelList dataKey="key" content={valueLabel(false)} /> : null}
        </Bar>
        <Bar dataKey="pending" stackId="r" fill={stripeFill('income', scope)} radius={[2, 2, 0, 0]} maxBarSize={24} {...chartMotion()}>
          {labelled.size ? <LabelList dataKey="key" content={valueLabel(true)} /> : null}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** One table for the day-by-day: each day a heading row (total, "Conferir dia" or "Conferido"), its receipts below. */
function DayByDay({
  report: r,
  pending,
  onReconcile,
}: {
  report: ReceiptsReportResponse | undefined;
  pending: boolean;
  onReconcile: (ids: string[], reconciled: boolean) => void;
}) {
  const groups = useMemo(() => (r ? groupByDay(r.days, r.items) : []), [r]);
  const pendingIds = groups.flatMap((g) => g.pendingIds);
  return (
    <Card className="p-5">
      <CardHeader
        title="Dia a dia"
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {r?.truncated ? <Badge size="md">{`Os ${RECEIPTS_ITEMS_LIMIT} mais recentes`}</Badge> : null}
            {pendingIds.length > 1 ? (
              <Button variant="outline" size="sm" disabled={pending} onClick={() => onReconcile(pendingIds, true)}>
                <Check /> {`Conferir os ${pendingIds.length} restantes`}
              </Button>
            ) : null}
          </div>
        }
      />
      {r ? (
        <>
          <table className="mt-4 hidden w-full text-body-sm md:table">
            <thead className="text-caption text-muted">
              <tr className="border-b border-border">
                <th className="py-3 pr-3 text-left font-medium">Recebimento</th>
                <th className="px-3 py-3 text-left font-medium">Forma</th>
                <th className="px-3 py-3 text-left font-medium">Conta</th>
                <th className="px-3 py-3 text-right font-medium">Valor</th>
                <th className="py-3 pl-3 text-right font-medium">Extrato</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.day.date}>
                  <tr className="border-b border-border bg-surface-muted">
                    <th scope="rowgroup" colSpan={3} className="px-3 py-2.5 text-left font-semibold text-fg">
                      {formatDateBR(g.day.date)}
                    </th>
                    <td className="tabular px-3 py-2.5 text-right font-semibold text-fg">{formatMoney(g.day.total)}</td>
                    <td className="py-1.5 pr-1 pl-3 text-right">
                      <DayStatus group={g} pending={pending} onReconcile={onReconcile} />
                    </td>
                  </tr>
                  {g.items.map((tx) => (
                    <tr key={tx.id} className="border-b border-border">
                      <td className="py-3 pr-3 pl-6">
                        <ReceiptName tx={tx} />
                      </td>
                      <td className="px-3 py-3 text-fg">{tx.paymentMethod ? PAYMENT_METHOD_LABELS[tx.paymentMethod] : <span className="text-subtle">—</span>}</td>
                      <td className="px-3 py-3 text-muted">{tx.account?.name ?? '—'}</td>
                      <td className="tabular px-3 py-3 text-right text-fg">{formatMoney(tx.amount)}</td>
                      <td className="py-3 pr-1 pl-3 text-right">
                        <ReconcileBox tx={tx} pending={pending} onReconcile={onReconcile} />
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} className="pt-3 pr-3 font-semibold text-fg">
                  Total
                </td>
                <td className="tabular px-3 pt-3 text-right font-semibold text-fg">{formatMoney(r.total)}</td>
                <td className="pt-3 pl-3 text-right text-muted">{`${r.reconciledCount} de ${pluralize(r.count, 'conferido', 'conferidos')}`}</td>
              </tr>
            </tfoot>
          </table>

          {/* Phones: the same groups as blocks. */}
          <div className="mt-4 md:hidden">
            {groups.map((g) => (
              <section key={g.day.date} className="border-t border-border">
                <div className="-mx-5 flex items-center justify-between gap-2 bg-surface-muted px-5 py-2">
                  <span className="text-body-sm font-semibold text-fg">{formatDateBR(g.day.date)}</span>
                  <span className="flex items-center gap-2">
                    <span className="tabular text-body-sm font-semibold text-fg">{formatMoney(g.day.total)}</span>
                    <DayStatus group={g} pending={pending} onReconcile={onReconcile} />
                  </span>
                </div>
                <ul className="divide-y divide-border">
                  {g.items.map((tx) => (
                    <li key={tx.id} className="flex items-start gap-3 py-3">
                      <div className="min-w-0 flex-1 text-body-sm">
                        <ReceiptName tx={tx} />
                        <span className="mt-0.5 block truncate text-caption text-muted">
                          {[tx.paymentMethod ? PAYMENT_METHOD_LABELS[tx.paymentMethod] : 'Sem forma', tx.account?.name].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <span className="tabular shrink-0 text-body-sm text-fg">{formatMoney(tx.amount)}</span>
                      <ReconcileBox tx={tx} pending={pending} onReconcile={onReconcile} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <div className="flex items-center justify-between border-t border-border pt-3 text-body-sm">
              <span className="font-semibold text-fg">Total</span>
              <span className="text-right">
                <span className="tabular block font-semibold text-fg">{formatMoney(r.total)}</span>
                <span className="block text-caption text-muted">{`${r.reconciledCount} de ${pluralize(r.count, 'conferido', 'conferidos')}`}</span>
              </span>
            </div>
          </div>
        </>
      ) : (
        <Skeleton className="mt-4 h-40" />
      )}
    </Card>
  );
}

function ReceiptName({ tx }: { tx: Transaction }) {
  return (
    <>
      <span className="block truncate font-medium text-fg" title={tx.description}>
        {cleanDescription(tx.description, tx.contact?.name)}
      </span>
      {tx.contact ? (
        <span className="block truncate text-caption text-muted">{tx.contact.name}</span>
      ) : (
        <Badge className="mt-1 border border-border bg-surface font-medium text-fg">
          <span aria-hidden className="size-1.5 rounded-[1px] bg-chart-neutral" /> Sem contato
        </Badge>
      )}
    </>
  );
}

/** The day's status: "Conferido" when every receipt of the day is checked, else "Conferir dia". */
function DayStatus({ group: g, pending, onReconcile }: { group: ReceiptsDayGroup; pending: boolean; onReconcile: (ids: string[], reconciled: boolean) => void }) {
  if (g.day.reconciledCount >= g.day.count) {
    return (
      <Badge size="md" className="border border-border bg-surface font-medium text-fg">
        <span aria-hidden className="size-2 rounded-[2px]" style={{ backgroundColor: CHART_COLORS.income }} /> Conferido
      </Badge>
    );
  }
  if (!g.pendingIds.length) return <span className="tabular text-caption text-muted">{`${g.day.reconciledCount} de ${g.day.count}`}</span>;
  return (
    <Button
      variant="outline"
      size="xs"
      disabled={pending}
      onClick={() => onReconcile(g.pendingIds, true)}
      aria-label={`Conferir o dia ${formatDateBR(g.day.date)} (${g.day.reconciledCount} de ${g.day.count} conferidos)`}
    >
      <CheckCheck /> Conferir dia
    </Button>
  );
}

function ReconcileBox({ tx, pending, onReconcile }: { tx: Transaction; pending: boolean; onReconcile: (ids: string[], reconciled: boolean) => void }) {
  return (
    <Checkbox
      className="ml-auto"
      checked={Boolean(tx.reconciledAt)}
      onCheckedChange={(checked) => onReconcile([tx.id], checked)}
      disabled={pending}
      aria-label={`${tx.reconciledAt ? 'Desfazer conferência de' : 'Conferido com o extrato:'} ${tx.description}`}
    />
  );
}
