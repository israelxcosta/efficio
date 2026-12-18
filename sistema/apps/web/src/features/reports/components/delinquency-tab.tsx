import { useMemo, useState } from 'react';
import { TrendMark } from '@/components/charts/chart-utils';
import { addMonths, formatBRL, formatPercent, SCORE_WINDOW_MONTHS, startOfMonth, type DelinquencyClient, type DelinquencyReportResponse } from '@effinance/shared';
import { MetricStrip, type MetricCell } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useDelinquencyReport } from '../api';
import { collectionName } from '../delinquency-message';
import { formatDays, lateTrend } from '../delinquency-view';
import { CollectionMessageDialog } from './collection-message-dialog';
import { DelinquencyChart } from './delinquency-chart';
import { DelinquencyClients, DelinquencyClientsEmpty } from './delinquency-clients';
import { PortfolioRiskCardView } from './delinquency-gauges';
import { useReportMonths } from './report-months';

const wholePercent = (ratio: number) => `${Math.round(ratio * 100)}%`;

/**
 * "Inadimplência": how clients pay their fees (late share, days late, interest/fines), how each month
 * was paid, the portfolio by risk and the score of each client (12 months, with the rework).
 */
export function DelinquencyTab() {
  const [months] = useReportMonths();
  const report = useDelinquencyReport(months);
  const [messageFor, setMessageFor] = useState<DelinquencyClient | null>(null);
  const r = report.data;

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  return (
    <div className={cn('@container flex flex-col gap-4 transition-opacity', report.isPlaceholderData && 'opacity-70')} aria-busy={!r}>
      <DelinquencyKpis r={r} />
      {!r ? (
        <>
          <div className="grid gap-4 xl:grid-cols-12">
            <Skeleton className="h-[360px] rounded-xl xl:col-span-5" />
            <Skeleton className="h-[360px] rounded-xl xl:col-span-7" />
          </div>
          <Skeleton className="h-96 rounded-xl" />
        </>
      ) : r.clients.length === 0 ? (
        <DelinquencyClientsEmpty />
      ) : (
        <>
          <div className="grid gap-4 xl:grid-cols-12">
            <PortfolioRiskCardView
              className="xl:col-span-5"
              clients={r.clients}
              probability={r.summary.probability}
              from={addMonths(startOfMonth(r.to), -(SCORE_WINDOW_MONTHS - 1))}
              to={r.to}
            />
            <div className="min-w-0 xl:col-span-7">
              <DelinquencyChart monthly={r.monthly} clients={r.clients} lateRate={r.summary.lateRate} />
            </div>
          </div>
          <DelinquencyClients clients={r.clients} months={months} onMessage={setMessageFor} />
        </>
      )}
      <CollectionMessageDialog client={messageFor} onClose={() => setMessageFor(null)} />
    </div>
  );
}

/** "8 mensalidades": the number in ink, the word muted. */
function N({ n, one, many }: { n: number; one: string; many: string }) {
  return (
    <>
      <b className="tabular font-semibold text-fg">{n}</b> {n === 1 ? one : many}
    </>
  );
}

function DelinquencyKpis({ r }: { r: DelinquencyReportResponse | undefined }) {
  const s = r?.summary;
  const worst = useMemo(() => r?.clients.reduce<DelinquencyClient | null>((w, c) => (c.maxDaysLate > (w?.maxDaysLate ?? 0) ? c : w), null) ?? null, [r]);
  const trend = useMemo(() => (r ? lateTrend(r.monthly) : null), [r]);
  const fees = s ? s.interestTotal + s.fineTotal : 0;
  const delta = trend ? Math.round(trend.recent * 100) - Math.round(trend.previous * 100) : 0;
  const loading = !s;
  const cells: MetricCell[] = [
    {
      key: 'open',
      label: 'Em atraso agora',
      hero: true,
      value: s ? formatBRL(s.openAmount) : '',
      footer: s ? (
        s.openCount > 0 ? (
          <span>
            <N n={s.openCount} one="mensalidade" many="mensalidades" /> de <N n={s.openClients} one="cliente" many="clientes" />
          </span>
        ) : (
          'nenhuma mensalidade vencida'
        )
      ) : undefined,
      href: '/contas-a-receber?status=overdue&modo=year',
      loading,
    },
    {
      key: 'rate',
      label: 'Taxa de atraso',
      value: s ? formatPercent(s.lateRate) : '',
      footer: !s ? undefined : trend ? (
        <span className="inline-flex items-center gap-1.5">
          <TrendMark direction={delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'} tone={delta > 0 ? 'bad' : delta < 0 ? 'good' : 'neutral'} />
          <span>
            <b className="tabular font-semibold text-fg">{wholePercent(trend.recent)}</b> {`nos últimos 3 meses (eram ${wholePercent(trend.previous)})`}
          </span>
        </span>
      ) : (
        <span>
          <b className="tabular font-semibold text-fg">{s.lateCount}</b> {`de ${s.dueCount} mensalidades`}
        </span>
      ),
      loading,
    },
    {
      key: 'days',
      label: 'Média de dias de atraso',
      value: s ? (s.avgDaysLate === null ? '—' : formatDays(s.avgDaysLate)) : '',
      footer: worst ? (
        <span title={collectionName(worst)}>
          maior: <b className="tabular font-semibold text-fg">{formatDays(worst.maxDaysLate)}</b>
        </span>
      ) : s ? (
        'nenhum atraso'
      ) : undefined,
      loading,
    },
    {
      key: 'fees',
      label: 'Juros e multas recebidos',
      value: s ? formatBRL(fees) : '',
      footer: s ? s.paidWithFeesCount > 0 ? <N n={s.paidWithFeesCount} one="pagamento" many="pagamentos" /> : 'nenhum pagamento' : undefined,
      footerTitle: s && s.paidWithFeesCount > 0 ? `juros ${formatBRL(s.interestTotal)} · multa ${formatBRL(s.fineTotal)}` : undefined,
      loading,
    },
  ];
  return <MetricStrip cells={cells} />;
}
