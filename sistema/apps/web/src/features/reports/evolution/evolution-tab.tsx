import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ChevronLeft, ChevronRight, Download, Users } from 'lucide-react';
import { formatDateBR, formatMonthKey, type EvolutionMonth, type MonthKey } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button, HIT_44 } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricStrip, type MetricCell } from '@/components/ui/metric-strip';
import { ErrorState } from '@/components/ui/misc';
import { Skeleton } from '@/components/ui/skeleton';
import { TrendMark } from '@/components/charts/chart-utils';
import { saveBlob } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useEvolutionReport } from '../api';
import { useReportMonths } from '../components/report-months';
import { EvolutionBridgeView } from './evolution-bridge';
import { MoneyChart, PortfolioChart } from './evolution-charts';
import { evolutionCsv, evolutionKpis, evolutionRows, type EvolutionKpi } from './evolution-logic';
import { EvolutionTableView } from './evolution-table';

/**
 * Reference month of the tab (`?ref=2026-10`): the current (last) month by default; a month outside
 * the window falls back to it. Setting the last month removes the param.
 */
export function useEvolutionRef(months: readonly EvolutionMonth[]): [MonthKey, (month: MonthKey) => void] {
  const [params, setParams] = useSearchParams();
  const last = months.at(-1)?.month;
  const raw = params.get('ref');
  const ref = (raw && months.some((m) => m.month === raw) ? raw : last ?? '') as MonthKey;
  const set = (month: MonthKey) => {
    const p = new URLSearchParams(params);
    if (!last || month === last) p.delete('ref');
    else p.set('ref', month);
    setParams(p, { replace: true });
  };
  return [ref, set];
}

/** Relatórios › Evolução: the reference month, its KPIs, the portfolio, the fee over the window, the money and the table. */
export function EvolutionTab() {
  const [months] = useReportMonths();
  const report = useEvolutionReport({ months });
  const list = useMemo(() => report.data?.months ?? [], [report.data]);
  const [ref, setRef] = useEvolutionRef(list);
  const index = list.findIndex((m) => m.month === ref);
  const current = list[index];
  const kpis = useMemo(() => evolutionKpis(list, ref), [list, ref]);
  const rows = useMemo(() => evolutionRows(list), [list]);
  // The month under the mouse, shared by the two charts of "Carteira mês a mês".
  const [hover, setHover] = useState<string>();

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;
  if (!report.data) return <EvolutionSkeleton />;

  const empty = list.every((m) => m.activeClients === 0 && m.newClients === 0 && m.churnedClients === 0 && m.billed === 0 && m.received === 0);
  if (empty || !current) {
    return (
      <EmptyState
        icon={<Users />}
        title="Nenhum cliente cadastrado"
        action={
          <Button asChild variant="outline" size="sm">
            <Link to="/clientes">Cadastrar cliente</Link>
          </Button>
        }
      />
    );
  }

  const cells: MetricCell[] = kpis.map((k) => ({
    key: k.key,
    label: k.label,
    value: k.value,
    hero: k.key === 'recurringFees',
    footer: <KpiFooter kpi={k} />,
    footerTitle: k.footer,
  }));

  function exportCsv() {
    saveBlob(new Blob([evolutionCsv(rows)], { type: 'text/csv;charset=utf-8' }), `evolucao-${list[0]!.month}-a-${list.at(-1)!.month}.csv`);
  }

  return (
    <div className={cn('@container flex flex-col gap-4 transition-opacity print:gap-3', report.isPlaceholderData && 'opacity-70')}>
      {/* A4 landscape: the table has 9 columns. */}
      <style>{'@media print { @page { size: A4 landscape; } }'}</style>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-caption font-medium text-muted">Mês de referência</span>
          <RefMonthControl months={list} index={index} onPick={setRef} />
          {current.partial ? <Badge size="md">{`parcial até ${formatDateBR(current.asOf)}`}</Badge> : null}
        </div>
        <Button variant="outline" size="sm" onClick={exportCsv} className="print:hidden">
          <Download /> Exportar CSV
        </Button>
      </div>

      <MetricStrip cells={cells} />

      <div className="grid gap-4 xl:grid-cols-12">
        <PortfolioChart className="xl:col-span-7" months={list} active={ref} hover={hover} onHover={setHover} onPick={setRef} />
        <EvolutionBridgeView className="xl:col-span-5" months={list} reference={ref} />
      </div>
      <MoneyChart months={list} active={ref} onPick={setRef} />
      <EvolutionTableView rows={rows} active={ref} onPick={setRef} today={report.data.today} />
    </div>
  );
}

/** ‹ Dezembro 2026 ›: moves the reference month inside the window. */
function RefMonthControl({ months, index, onPick }: { months: readonly EvolutionMonth[]; index: number; onPick: (month: MonthKey) => void }) {
  const label = formatMonthKey(months[index]!.month).replace(' de ', ' ');
  const go = (step: number) => {
    const next = months[index + step];
    if (next) onPick(next.month);
  };
  return (
    <div className="flex items-center gap-1 rounded-md border border-border bg-surface p-1 shadow-xs">
      <Button variant="ghost" size="icon-sm" className={HIT_44} aria-label="Mês anterior" disabled={index <= 0} onClick={() => go(-1)}>
        <ChevronLeft />
      </Button>
      <span className="tabular min-w-[132px] px-1 text-center text-caption font-semibold text-fg" aria-live="polite">
        {label}
      </span>
      <Button variant="ghost" size="icon-sm" className={HIT_44} aria-label="Próximo mês" disabled={index >= months.length - 1} onClick={() => go(1)}>
        <ChevronRight />
      </Button>
    </div>
  );
}

/** "▲ +15,8% vs novembro": the colour lives on the triangle; the change is bold ink. */
function KpiFooter({ kpi }: { kpi: EvolutionKpi }) {
  if (!kpi.compare) return <span>{kpi.note}</span>;
  const { trend, strong, rest } = kpi.compare;
  return (
    <span className="inline-flex items-center gap-1.5">
      <TrendMark direction={trend.direction} tone={trend.tone} />
      <span>
        <b className="tabular font-semibold text-fg">{strong}</b> {rest}
      </span>
    </span>
  );
}

function EvolutionSkeleton() {
  return (
    <div className="@container flex flex-col gap-4" aria-busy="true" aria-label="Carregando a evolução da carteira">
      <Skeleton className="h-9 w-80" />
      <Skeleton className="h-[112px] rounded-xl" />
      <div className="grid gap-4 xl:grid-cols-12">
        <Skeleton className="h-[480px] rounded-xl xl:col-span-7" />
        <Skeleton className="h-[480px] rounded-xl xl:col-span-5" />
      </div>
      <Skeleton className="h-[360px] rounded-xl" />
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}
