import { useState } from 'react';
import { ArrowRight, Download } from 'lucide-react';
import { addMonthKey, addMonths, endOfMonth, MONTH_NAMES, startOfMonth, type CategoryType, type ComparisonReportResponse, type PeriodTotals } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, MiniStatGroup } from '@/components/ui/misc';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import { Bridge } from '@/components/charts/bridge';
import { CHART_COLORS, formatMoney, Swatch, trendOf } from '@/components/charts/chart-utils';
import { DeltaBar } from '@/components/charts/delta-bar';
import { useActiveMonth } from '@/lib/active-month';
import { saveBlob } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useComparisonReport } from '../api';
import { comparisonBridge, comparisonCsv, rangeNames, variationText, type CompareRange, type RangeName } from '../period-compare';
import { Stepper } from './period-filter';
import { ChangeLine, ReportStat } from './report-stat';

const QUICK = {
  'prev-month': 'Mês anterior × mês selecionado',
  'last-year': 'Mesmo mês do ano anterior × mês selecionado',
  'prev-quarter': 'Trimestre anterior × 3 meses até o selecionado',
  'prev-semester': 'Semestre anterior × 6 meses até o selecionado',
  custom: 'Personalizado',
} as const;
type Quick = keyof typeof QUICK;

/** Anchored on the active month, so "selecionado" is the month the user is looking at. */
function quickRanges(q: Exclude<Quick, 'custom'>, month: string): { a: CompareRange; b: CompareRange } {
  const t = `${month}-01`;
  const cur = { from: startOfMonth(t), to: endOfMonth(t) };
  switch (q) {
    case 'prev-month':
      return { a: { from: startOfMonth(addMonths(t, -1)), to: endOfMonth(addMonths(t, -1)) }, b: cur };
    case 'last-year':
      return { a: { from: startOfMonth(addMonths(t, -12)), to: endOfMonth(addMonths(t, -12)) }, b: cur };
    case 'prev-quarter':
      return { a: { from: startOfMonth(addMonths(t, -5)), to: endOfMonth(addMonths(t, -3)) }, b: { from: startOfMonth(addMonths(t, -2)), to: endOfMonth(t) } };
    case 'prev-semester':
      return { a: { from: startOfMonth(addMonths(t, -11)), to: endOfMonth(addMonths(t, -6)) }, b: { from: startOfMonth(addMonths(t, -5)), to: endOfMonth(t) } };
  }
}

/** Colours of a move: for expenses a rise is the bad side (red), for income the good one (navy). */
function moveColors(type: CategoryType) {
  return type === 'expense'
    ? { up: CHART_COLORS.expense, down: 'var(--app-chart-blue-5)' }
    : { up: CHART_COLORS.income, down: CHART_COLORS.expense };
}

/**
 * Comparação: the two periods by name ("Novembro → Dezembro"), 3 figures with the change, the bridge
 * "De novembro para dezembro" (what moved the total) and one table with the two bars inside each line.
 */
export function ComparisonTab() {
  const [activeMonth, setActiveMonth] = useActiveMonth();
  const [quick, setQuick] = useState<Quick>('prev-month');
  const [custom, setCustom] = useState(() => quickRanges('prev-month', activeMonth));
  const [type, setType] = useState<CategoryType>('expense');
  const ranges = quick === 'custom' ? custom : quickRanges(quick, activeMonth);
  const report = useComparisonReport({ aFrom: ranges.a.from, aTo: ranges.a.to, bFrom: ranges.b.from, bTo: ranges.b.to, type });
  const r = report.data;
  const names = rangeNames(ranges.a, ranges.b);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={quick} onChange={(e) => setQuick(e.target.value as Quick)} className="h-10 min-w-[290px] bg-surface font-medium" aria-label="Comparação">
            {Object.entries(QUICK).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          {quick !== 'custom' ? (
            <Stepper
              label={`${MONTH_NAMES[Number(activeMonth.slice(5, 7)) - 1]} ${activeMonth.slice(0, 4)}`}
              unit="Mês"
              onStep={(d) => setActiveMonth(addMonthKey(activeMonth, d))}
            />
          ) : null}
        </div>
        <SegmentedControl
          ariaLabel="Tipo"
          value={type}
          onChange={setType}
          options={[
            { value: 'expense', label: <>Despesas<span className="hidden sm:inline"> por categoria</span></> },
            { value: 'income', label: <>Receitas<span className="hidden sm:inline"> por categoria</span></> },
          ]}
        />
      </div>

      {quick === 'custom' ? (
        <div className="grid gap-3 md:grid-cols-2">
          <RangeInputs name={names.a} color={CHART_COLORS.neutral} value={custom.a} onChange={(a) => setCustom((c) => ({ ...c, a }))} />
          <RangeInputs name={names.b} color={CHART_COLORS.income} value={custom.b} onChange={(b) => setCustom((c) => ({ ...c, b }))} />
        </div>
      ) : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-muted">
          <PeriodName name={names.a} color={CHART_COLORS.neutral} />
          <ArrowRight className="size-4" aria-label="para" />
          <PeriodName name={names.b} color={CHART_COLORS.income} />
        </p>
      )}

      {report.isError ? (
        <ErrorState error={report.error} onRetry={() => report.refetch()} />
      ) : (
        <>
          <MiniStatGroup className="lg:grid-cols-3">
            <CompareStat label="Receitas" a={r?.a} b={r?.b} pick={(p) => p.income} prev={names.a.lower} />
            <CompareStat label="Despesas" a={r?.a} b={r?.b} pick={(p) => p.expense} prev={names.a.lower} invert />
            <CompareStat label="Resultado" a={r?.a} b={r?.b} pick={(p) => p.net} prev={names.a.lower} result className="col-span-2 lg:col-span-1" />
          </MiniStatGroup>

          <Card className="p-5">
            <CardHeader title={`De ${names.a.lower} para ${names.b.lower}`} />
            {report.isPending || !r ? (
              <SkeletonRows rows={5} className="mt-4" />
            ) : r.rows.length === 0 ? (
              <EmptyState compact className="mt-4" title="Sem lançamentos nos períodos" />
            ) : (
              <Bridge
                className="mt-4"
                labelWidth="16rem"
                ariaLabel={`De ${names.a.lower} para ${names.b.lower}`}
                steps={comparisonBridge(r, type, { a: names.a.name, b: names.b.name }).map((s) =>
                  s.kind === 'change' ? { ...s, color: s.amount > 0 ? moveColors(type).up : moveColors(type).down } : s,
                )}
              />
            )}
          </Card>

          <Card className="p-5">
            <CardHeader
              title="Por categoria"
              action={
                <Button
                  variant="outline"
                  size="toolbar"
                  disabled={!r || r.rows.length === 0}
                  onClick={() =>
                    r &&
                    saveBlob(
                      new Blob([comparisonCsv(r, { a: names.a.name, b: names.b.name })], { type: 'text/csv;charset=utf-8' }),
                      `comparacao-${type === 'expense' ? 'despesas' : 'receitas'}-${ranges.a.from}-${ranges.b.to}.csv`,
                    )
                  }
                >
                  <Download className="size-4" /> Exportar CSV
                </Button>
              }
            />
            {report.isPending || !r ? (
              <Skeleton className="mt-4 h-64" />
            ) : r.rows.length === 0 ? (
              <EmptyState compact className="mt-4" title="Sem lançamentos nos períodos" />
            ) : (
              <CompareTable report={r} type={type} names={names} />
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function PeriodName({ name, color }: { name: RangeName; color: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Swatch color={color} size={10} />
      <b className="font-semibold text-fg">{name.name}</b>
      <span className="tabular">{name.dates}</span>
    </span>
  );
}

function RangeInputs({ name, color, value, onChange }: { name: RangeName; color: string; value: CompareRange; onChange: (r: CompareRange) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-3">
      <span className="flex min-w-0 items-center gap-2 text-caption font-semibold text-fg">
        <Swatch color={color} size={10} />
        {name.name}
      </span>
      <span className="ml-auto flex items-center gap-2">
        <Input type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} className="h-9 w-[150px]" aria-label={`${name.name} — de`} />
        <span className="text-mini text-muted">até</span>
        <Input type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} className="h-9 w-[150px]" aria-label={`${name.name} — até`} />
      </span>
    </div>
  );
}

/** A figure of the second period, its change (triangle, % and R$) and the first period's figure under it. */
function CompareStat({
  label,
  a,
  b,
  pick,
  prev,
  invert,
  result,
  className,
}: {
  label: string;
  a: PeriodTotals | undefined;
  b: PeriodTotals | undefined;
  pick: (p: PeriodTotals) => number;
  prev: string;
  invert?: boolean;
  result?: boolean;
  className?: string;
}) {
  if (!a || !b) return <ReportStat label={label} value="—" className={className} />;
  const va = pick(a);
  const vb = pick(b);
  const diff = vb - va;
  const trend = trendOf(diff, { higherIsBetter: !invert });
  const pct = va > 0 ? `${Math.abs((diff / va) * 100).toFixed(1).replace('.', ',')}%` : null;
  return (
    <ReportStat
      label={label}
      value={formatMoney(vb)}
      amount={vb}
      className={className}
      hint={
        <>
          {result || !pct ? (
            <ChangeLine trend={diff === 0 ? trendOf(0) : trend} text={diff === 0 ? 'igual' : formatMoney(diff, { plus: true })} />
          ) : (
            <ChangeLine trend={trend} text={pct} label={<span className="tabular whitespace-nowrap">{formatMoney(diff, { plus: true })}</span>} />
          )}
          <span className="mt-0.5 flex items-center gap-1.5">
            {prev} <span className="tabular whitespace-nowrap">{formatMoney(va)}</span>
          </span>
        </>
      }
    />
  );
}

/** One table: the two periods as thin bars inside the line, their values, the difference bar and the variation. */
function CompareTable({ report, type, names }: { report: ComparisonReportResponse; type: CategoryType; names: { a: RangeName; b: RangeName } }) {
  const rows = report.rows.filter((row) => row.a !== 0 || row.b !== 0);
  const max = Math.max(0, ...rows.flatMap((row) => [row.a, row.b]));
  const maxDiff = Math.max(0, ...rows.map((row) => Math.abs(row.diff)));
  const totalA = type === 'expense' ? report.a.expense : report.a.income;
  const totalB = type === 'expense' ? report.b.expense : report.b.income;
  const colors = moveColors(type);
  const totalDiffMax = Math.max(maxDiff, Math.abs(totalB - totalA));
  const diffBar = (diff: number) => <DeltaBar value={diff} max={totalDiffMax} rightColor={colors.up} leftColor={colors.down} className="w-full" />;
  const diffText = (diff: number) =>
    diff === 0 ? <span className="font-normal text-muted">igual</span> : formatMoney(diff, { plus: true });
  const variation = (a: number, b: number) => {
    const text = variationText({ a, b });
    return text === null ? <Badge className="text-fg">novo</Badge> : <span className={cn(a === b && 'text-muted')}>{text}</span>;
  };
  const bars = (a: number, b: number) => (
    <span aria-hidden className="flex flex-col gap-[3px]">
      <span className="h-1.5 rounded-[2px]" style={{ width: a > 0 ? `max(${(a / max) * 100}%, 3px)` : 0, backgroundColor: CHART_COLORS.neutral }} />
      <span className="h-1.5 rounded-[2px]" style={{ width: b > 0 ? `max(${(b / max) * 100}%, 3px)` : 0, backgroundColor: CHART_COLORS.income }} />
    </span>
  );
  const money = (v: number) => (v === 0 ? <span className="text-subtle">—</span> : formatMoney(v));

  return (
    <>
      <div className="mt-3 hidden overflow-x-auto md:block">
        <table className="w-full min-w-[820px] text-body-sm">
          <thead>
            <tr className="border-b border-border text-left text-mini font-medium text-muted">
              <th className="py-2.5 pr-4 font-medium">Categoria</th>
              <th className="w-[26%] py-2.5 pr-4 font-medium">
                {names.a.name} × {names.b.lower}
              </th>
              <th className="py-2.5 pr-4 text-right font-medium">{names.a.name}</th>
              <th className="py-2.5 pr-4 text-right font-medium">{names.b.name}</th>
              <th className="w-[14%] py-2.5 pr-4" aria-label="Diferença (barra)" />
              <th className="py-2.5 pr-4 text-right font-medium">Diferença</th>
              <th className="py-2.5 text-right font-medium">Variação</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.categoryId ?? 'none'} className="border-b border-border">
                <td className="py-3 pr-4 font-medium text-fg">{row.name}</td>
                <td className="py-3 pr-4">{bars(row.a, row.b)}</td>
                <td className="tabular py-3 pr-4 text-right text-muted">{money(row.a)}</td>
                <td className="tabular py-3 pr-4 text-right font-semibold text-fg">{money(row.b)}</td>
                <td className="py-3 pr-4">{diffBar(row.diff)}</td>
                <td className="tabular py-3 pr-4 text-right font-semibold whitespace-nowrap text-fg">{diffText(row.diff)}</td>
                <td className="tabular py-3 text-right whitespace-nowrap text-fg">{variation(row.a, row.b)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold text-fg">
              <td className="py-3 pr-4">Total</td>
              <td />
              <td className="tabular py-3 pr-4 text-right">{formatMoney(totalA)}</td>
              <td className="tabular py-3 pr-4 text-right">{formatMoney(totalB)}</td>
              <td className="py-3 pr-4">{diffBar(totalB - totalA)}</td>
              <td className="tabular py-3 pr-4 text-right whitespace-nowrap">{diffText(totalB - totalA)}</td>
              <td className="tabular py-3 text-right whitespace-nowrap">{variation(totalA, totalB)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Phones: one block per category. */}
      <ul className="mt-3 divide-y divide-border border-t border-border md:hidden">
        {rows.map((row) => (
          <li key={row.categoryId ?? 'none'} className="py-3">
            <div className="flex items-baseline justify-between gap-3 text-body-sm">
              <span className="min-w-0 truncate font-medium text-fg">{row.name}</span>
              <span className="tabular shrink-0 font-semibold text-fg">{money(row.b)}</span>
            </div>
            <div className="mt-1.5">{bars(row.a, row.b)}</div>
            <div className="tabular mt-1.5 flex items-center justify-between gap-3 text-caption text-muted">
              <span>
                {names.a.lower} {money(row.a)}
              </span>
              <span className="inline-flex items-center gap-2 font-semibold text-fg">
                {diffText(row.diff)} {variation(row.a, row.b)}
              </span>
            </div>
          </li>
        ))}
        <li className="flex items-center justify-between gap-3 py-3 text-body-sm font-semibold text-fg">
          <span>Total</span>
          <span className="tabular inline-flex items-center gap-2">
            {formatMoney(totalB)} <span className="text-caption font-normal text-muted">{diffText(totalB - totalA)}</span>
          </span>
        </li>
      </ul>
    </>
  );
}
