import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ChevronRight, Download } from 'lucide-react';
import { formatDecimal, todayISO, type CategoryReportResponse } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { CHART_COLORS, formatMoney, NegativeMark, OTHERS_COLOR, SERIES_PALETTE, Swatch } from '@/components/charts/chart-utils';
import { saveBlob } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useCategories } from '@/features/categories/api';
import { categoryListHref } from '@/features/transactions/links';
import { useCategoryReport } from '../api';
import {
  buildCategoryMatrix,
  matrixCsv,
  peakColumns,
  subcategoryRows,
  type CategoryMatrix,
  type MatrixColumn,
  type MatrixGrain,
  type MatrixRow,
} from './matrix-logic';

const GRAINS: { value: MatrixGrain; label: string }[] = [
  { value: 'month', label: 'Mensal' },
  { value: 'quarter', label: 'Trimestral' },
  { value: 'year', label: 'Anual' },
];

type Kind = 'income' | 'expense';

/** Series shown by name in the chart; the others share the "Outras" colour (same rule as the chart). */
export const MATRIX_SERIES = 8;

/** "8.000,00", "−212,03" (true minus), "—" for nothing. The column title says "(R$)". */
const amount = (cents: number) => (cents === 0 ? '—' : `${cents < 0 ? '−' : ''}${formatDecimal(Math.abs(cents))}`);
const pct = (share: number | null | undefined) =>
  share === null || share === undefined ? '—' : `${(share * 100).toFixed(1).replace('.', ',')}%`;

/** Colour of a category by its rank in its group: the navy ramp, "Sem categoria" hatched grey. */
export function rankSwatch(row: Pick<MatrixRow, 'categoryId'>, rank: number): { color: string; striped: boolean } {
  if (row.categoryId === null) return { color: CHART_COLORS.neutralStrong, striped: true };
  return { color: rank < MATRIX_SERIES ? SERIES_PALETTE[rank]! : OTHERS_COLOR, striped: false };
}

const CELL = 'tabular whitespace-nowrap px-2 py-2.5 text-right align-middle';
const NAME_CELL = 'sticky left-0 z-[1] py-2.5 pl-1 pr-3 align-middle';

/**
 * "Categoria mês a mês" (aba Categorias): receitas e despesas por categoria, período a período, in a
 * neutral table: no coloured cells, no share under each value; the peak month of a category in bold
 * and a red square on a negative result. The group of the page's type opens; the other is one line.
 */
export function CategoryMatrixCard({
  income,
  expense,
  pending,
  from,
  to,
  type = 'expense',
  status = 'all',
}: {
  income?: CategoryReportResponse;
  expense?: CategoryReportResponse;
  pending: boolean;
  from: string;
  to: string;
  type?: Kind;
  status?: 'all' | 'paid';
}) {
  const [grain, setGrain] = useState<MatrixGrain>('month');
  const today = todayISO();
  const matrix = useMemo(
    () => (income && expense ? buildCategoryMatrix(income, expense, grain, today) : null),
    [income, expense, grain, today],
  );
  const empty = !matrix || (matrix.income.total === 0 && matrix.expense.total === 0);

  function exportCsv() {
    if (!matrix) return;
    saveBlob(new Blob([matrixCsv(matrix, true)], { type: 'text/csv;charset=utf-8' }), `categoria-mes-a-mes-${from}-a-${to}.csv`);
  }

  return (
    <Card className="p-5">
      <CardHeader
        title="Categoria mês a mês"
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <SegmentedControl ariaLabel="Agrupar por" value={grain} onChange={setGrain} options={GRAINS} />
            <Button variant="outline" size="toolbar" onClick={exportCsv} disabled={empty}>
              <Download className="size-4" /> Exportar
            </Button>
          </div>
        }
        className="flex-wrap"
      />

      {pending ? (
        <Skeleton className="mt-4 h-72" />
      ) : empty || !matrix ? (
        <EmptyState className="py-12" title="Sem lançamentos no período" />
      ) : (
        <>
          <MatrixTable key={type} matrix={matrix} grain={grain} from={from} to={to} type={type} status={status} />
          <MatrixList matrix={matrix} type={type} />
        </>
      )}
    </Card>
  );
}

function MatrixTable({
  matrix,
  grain,
  from,
  to,
  type,
  status,
}: {
  matrix: CategoryMatrix;
  grain: MatrixGrain;
  from: string;
  to: string;
  type: Kind;
  status: 'all' | 'paid';
}) {
  const categories = useCategories({ includeArchived: true });
  const withSubcategories = useMemo(
    () => new Set((categories.data ?? []).filter((c) => c.subcategories.length > 0).map((c) => c.id)),
    [categories.data],
  );
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<Set<Kind>>(() => new Set([type]));
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleGroup = (kind: Kind) =>
    setGroups((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });

  const { columns } = matrix;
  const colSpan = columns.length + 4;
  const rows = (kind: Kind) =>
    groups.has(kind)
      ? (kind === 'income' ? matrix.income : matrix.expense).rows.map((row, rank) => {
          const expandable = row.categoryId !== null && withSubcategories.has(row.categoryId);
          const isOpen = expandable && open.has(row.categoryId!);
          return (
            <Fragment key={`${kind}:${row.categoryId ?? 'none'}`}>
              <CategoryRow
                row={row}
                rank={rank}
                kind={kind}
                matrix={matrix}
                grain={grain}
                expandable={expandable}
                open={isOpen}
                onToggle={() => row.categoryId && toggle(row.categoryId)}
              />
              {isOpen ? (
                <SubcategoryRows parent={row} kind={kind} matrix={matrix} grain={grain} from={from} to={to} status={status} colSpan={colSpan} />
              ) : null}
            </Fragment>
          );
        })
      : null;

  return (
    <div className="mt-4 hidden overflow-x-auto md:block print:block">
      <table className="w-full min-w-[720px] border-collapse text-caption">
        <thead>
          <tr className="border-b border-border text-mini font-medium text-muted">
            <th className={cn(NAME_CELL, 'bg-surface text-left font-medium')}>Categoria (R$)</th>
            {columns.map((c) => (
              <th key={c.key} className={cn(CELL, 'font-medium')}>
                <span className="block">{c.label}</span>
                {c.partial ? <span className="block text-micro font-normal text-subtle">em curso</span> : null}
                {c.projected ? <span className="block text-micro font-normal text-subtle">previsto</span> : null}
              </th>
            ))}
            <th className={cn(CELL, 'font-medium')}>Média</th>
            <th className={cn(CELL, 'font-medium')}>Total</th>
            <th className={cn(CELL, 'font-medium')}>% receita</th>
          </tr>
        </thead>
        <tbody>
          <GroupRow label="Receitas" kind="income" matrix={matrix} open={groups.has('income')} onToggle={() => toggleGroup('income')} />
          {rows('income')}
          <GroupRow label="Despesas" kind="expense" matrix={matrix} open={groups.has('expense')} onToggle={() => toggleGroup('expense')} />
          {rows('expense')}
          <ResultRow matrix={matrix} />
        </tbody>
      </table>
    </div>
  );
}

function ValueCell({ value, column, bold, href }: { value: number; column: MatrixColumn; bold?: boolean; href?: string | null }) {
  return (
    <td className={cn(CELL, value === 0 ? 'text-subtle' : 'text-fg', bold && 'font-semibold')}>
      {href && value !== 0 ? (
        <Link to={href} className="-m-1 block rounded-md p-1 hover:underline" aria-label={`Ver lançamentos de ${column.label}: ${amount(value)}`}>
          {amount(value)}
        </Link>
      ) : (
        amount(value)
      )}
    </td>
  );
}

function GroupRow({ label, kind, matrix, open, onToggle }: { label: string; kind: Kind; matrix: CategoryMatrix; open: boolean; onToggle: () => void }) {
  const g = kind === 'income' ? matrix.income : matrix.expense;
  return (
    <tr className="border-b border-border bg-bg-subtle font-semibold text-fg">
      <th scope="row" className={cn(NAME_CELL, 'bg-bg-subtle text-left')}>
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-center gap-1.5 rounded-md hover:underline">
          <ChevronRight className={cn('size-4 text-muted transition-transform', open && 'rotate-90')} aria-hidden />
          {label}
          <span className="font-normal text-muted">{g.rows.length}</span>
        </button>
      </th>
      {matrix.columns.map((c, i) => (
        <td key={c.key} className={cn(CELL, (g.values[i] ?? 0) === 0 && 'text-subtle')}>
          {amount(g.values[i] ?? 0)}
        </td>
      ))}
      <td className={CELL}>{amount(g.average)}</td>
      <td className={CELL}>{amount(g.total)}</td>
      <td className={cn(CELL, 'font-normal text-muted')}>{pct(g.share)}</td>
    </tr>
  );
}

function RowCells({ row, kind, matrix, grain }: { row: MatrixRow; kind: Kind; matrix: CategoryMatrix; grain: MatrixGrain }) {
  const peaks = peakColumns(row.values);
  return (
    <>
      {matrix.columns.map((c, i) => (
        <ValueCell
          key={c.key}
          value={row.values[i] ?? 0}
          column={c}
          bold={peaks.has(i)}
          href={grain === 'month' ? categoryListHref(kind, row.categoryId ?? 'none', c.month) : null}
        />
      ))}
      <td className={cn(CELL, 'text-muted')}>{amount(row.average)}</td>
      <td className={cn(CELL, 'font-semibold text-fg')}>{amount(row.total)}</td>
      <td className={cn(CELL, 'text-muted')}>{pct(row.share)}</td>
    </>
  );
}

function CategoryRow({
  row,
  rank,
  kind,
  matrix,
  grain,
  expandable,
  open,
  onToggle,
}: {
  row: MatrixRow;
  rank: number;
  kind: Kind;
  matrix: CategoryMatrix;
  grain: MatrixGrain;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const swatch = rankSwatch(row, rank);
  return (
    <tr className="border-b border-border">
      <th scope="row" className={cn(NAME_CELL, 'bg-surface text-left font-normal')}>
        <span className="flex min-w-0 items-center gap-2">
          {expandable ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              aria-label={`${open ? 'Ocultar' : 'Mostrar'} subcategorias de ${row.name}`}
              className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-fg"
            >
              <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
            </button>
          ) : (
            <span className="size-6 shrink-0" aria-hidden />
          )}
          <Swatch color={swatch.color} striped={swatch.striped} size={10} />
          <span className="max-w-44 truncate font-medium text-fg" title={row.name}>
            {row.name}
          </span>
        </span>
      </th>
      <RowCells row={row} kind={kind} matrix={matrix} grain={grain} />
    </tr>
  );
}

function SubcategoryRows({
  parent,
  kind,
  matrix,
  grain,
  from,
  to,
  status,
  colSpan,
}: {
  parent: MatrixRow;
  kind: Kind;
  matrix: CategoryMatrix;
  grain: MatrixGrain;
  from: string;
  to: string;
  status: 'all' | 'paid';
  colSpan: number;
}) {
  const report = useCategoryReport({ from, to, type: kind, granularity: 'month', status, categoryId: parent.categoryId ?? undefined });
  if (report.isPending) {
    return (
      <tr className="border-b border-border">
        <td colSpan={colSpan} className="px-4 py-2">
          <Skeleton className="h-6" />
        </td>
      </tr>
    );
  }
  // The sub-report covers the whole range: keep the columns of the matrix (the leading empty months are out).
  const subs = report.data ? subcategoryRows(alignTo(report.data, matrix), matrix) : [];
  return (
    <>
      {subs.map((s) => (
        <tr key={s.categoryId ?? 'none'} className="border-b border-border bg-surface-muted/40">
          <th scope="row" className={cn(NAME_CELL, 'bg-surface-muted text-left font-normal')}>
            <span className="flex min-w-0 items-center gap-2 pl-10">
              <span className="max-w-40 truncate text-muted" title={s.name}>
                {s.name}
              </span>
            </span>
          </th>
          <RowCells row={s.categoryId ? s : { ...s, categoryId: parent.categoryId }} kind={kind} matrix={matrix} grain={grain} />
        </tr>
      ))}
    </>
  );
}

/** Cut a sub-report to the months of the matrix (both monthly, the matrix may start later). */
function alignTo(report: CategoryReportResponse, matrix: CategoryMatrix): CategoryReportResponse {
  const first = matrix.columns[0]?.month;
  const start = first ? report.periods.findIndex((p) => p.start.slice(0, 7) === first) : 0;
  if (start <= 0) return report;
  return { ...report, periods: report.periods.slice(start), series: report.series.map((s) => ({ ...s, values: s.values.slice(start) })) };
}

function ResultRow({ matrix }: { matrix: CategoryMatrix }) {
  const r = matrix.result;
  const value = (v: number) => (
    <span className="inline-flex items-center justify-end gap-1.5">
      {v < 0 ? <NegativeMark /> : null}
      {amount(v)}
    </span>
  );
  return (
    <tr className="font-semibold text-fg">
      <th scope="row" className={cn(NAME_CELL, 'bg-surface pl-3 text-left')}>
        Resultado
      </th>
      {matrix.columns.map((c, i) => (
        <td key={c.key} className={cn(CELL, (r.values[i] ?? 0) === 0 && 'text-subtle')}>
          {value(r.values[i] ?? 0)}
        </td>
      ))}
      <td className={CELL}>{value(r.average)}</td>
      <td className={CELL}>{value(r.total)}</td>
      <td className={CELL}>{pct(r.margin)}</td>
    </tr>
  );
}

/** Phones: one line per category (name, total and share of the income), the result last. */
function MatrixList({ matrix, type }: { matrix: CategoryMatrix; type: Kind }) {
  const group = (kind: Kind, label: string) => {
    const g = kind === 'income' ? matrix.income : matrix.expense;
    return (
      <li key={kind}>
        <p className="flex items-center justify-between gap-3 bg-bg-subtle px-3 py-2 text-body-sm font-semibold text-fg">
          <span>
            {label} <span className="font-normal text-muted">{g.rows.length}</span>
          </span>
          <span className="tabular">{formatMoney(g.total)}</span>
        </p>
        {kind === type ? (
          <ul className="divide-y divide-border">
            {g.rows.map((row, rank) => {
              const s = rankSwatch(row, rank);
              return (
                <li key={row.categoryId ?? 'none'} className="flex items-center gap-2.5 px-3 py-2.5 text-body-sm">
                  <Swatch color={s.color} striped={s.striped} size={10} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-fg">{row.name}</span>
                    <span className="tabular block text-caption text-muted">média {formatMoney(row.average)}</span>
                  </span>
                  <span className="text-right">
                    <span className="tabular block font-semibold text-fg">{formatMoney(row.total)}</span>
                    <span className="tabular block text-caption text-muted">{pct(row.share)} da receita</span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </li>
    );
  };
  return (
    <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border md:hidden print:hidden">
      {group('income', 'Receitas')}
      {group('expense', 'Despesas')}
      <li className="flex items-center justify-between gap-3 px-3 py-2.5 text-body-sm font-semibold text-fg">
        <span>Resultado</span>
        <span className="tabular inline-flex items-center gap-1.5">
          {matrix.result.total < 0 ? <NegativeMark /> : null}
          {formatMoney(matrix.result.total, { plus: true })}
        </span>
      </li>
    </ul>
  );
}
