import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ChevronRight, Download, Percent } from 'lucide-react';
import { formatDecimal, todayISO, type CategoryReportResponse } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CategoryIcon } from '@/components/ui/category-icon';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { saveBlob } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useCategories } from '@/features/categories/api';
import { categoryListHref } from '@/features/transactions/links';
import { useCategoryReport } from '../api';
import {
  buildCategoryMatrix,
  heatOf,
  matrixCsv,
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

/** "8.000,00", "−212,03" (true minus), "—" for nothing. */
const amount = (cents: number) => (cents === 0 ? '—' : `${cents < 0 ? '−' : ''}${formatDecimal(Math.abs(cents))}`);
const signed = (cents: number) => (cents === 0 ? '—' : `${cents > 0 ? '+' : '−'}${formatDecimal(Math.abs(cents))}`);
const pct = (share: number | null | undefined) =>
  share === null || share === undefined ? null : `${(share * 100).toFixed(1).replace('.', ',')}%`;

/** Expense heat: the stronger the red, the larger the expense (relative to the largest cell). */
const heatStyle = (heat: number) =>
  heat > 0 ? { backgroundColor: `color-mix(in oklab, var(--app-danger) ${Math.round(5 + heat * 22)}%, transparent)` } : undefined;

const CELL = 'tabular whitespace-nowrap px-1.5 py-2 text-right align-middle';
const NAME_CELL = 'sticky left-0 z-[1] py-2 pl-3 pr-2 align-middle';

/** Receitas e despesas por categoria, período a período (aba Categorias dos relatórios). */
export function CategoryMatrixCard({
  income,
  expense,
  pending,
  from,
  to,
}: {
  income?: CategoryReportResponse;
  expense?: CategoryReportResponse;
  pending: boolean;
  from: string;
  to: string;
}) {
  const [grain, setGrain] = useState<MatrixGrain>('month');
  const [shares, setShares] = useState(true);
  const today = todayISO();
  const matrix = useMemo(
    () => (income && expense ? buildCategoryMatrix(income, expense, grain, today) : null),
    [income, expense, grain, today],
  );
  const empty = !matrix || (matrix.income.total === 0 && matrix.expense.total === 0);
  const range = matrix?.columns.length ? `${matrix.columns[0]!.label} – ${matrix.columns.at(-1)!.label}` : null;

  function exportCsv() {
    if (!matrix) return;
    saveBlob(new Blob([matrixCsv(matrix, shares)], { type: 'text/csv;charset=utf-8' }), `evolucao-por-categoria-${from}-a-${to}.csv`);
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-title-sm font-semibold tracking-tight">Evolução por categoria</h2>
          {range ? <p className="mt-0.5 text-mini text-muted">{range}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl ariaLabel="Agrupar por" value={grain} onChange={setGrain} options={GRAINS} />
          <Button
            variant={shares ? 'soft' : 'outline'}
            size="toolbar"
            aria-pressed={shares}
            onClick={() => setShares((v) => !v)}
          >
            <Percent className="size-4" /> da receita
          </Button>
          <Button variant="outline" size="toolbar" onClick={exportCsv} disabled={empty}>
            <Download className="size-4" /> Exportar
          </Button>
        </div>
      </div>

      {pending ? (
        <div className="p-4">
          <Skeleton className="h-72" />
        </div>
      ) : empty ? (
        <EmptyState className="py-12" title="Sem lançamentos no período" />
      ) : (
        <MatrixTable matrix={matrix} grain={grain} shares={shares} from={from} to={to} />
      )}

      {!empty && !pending ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border px-4 py-2.5 text-mini text-muted">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={heatStyle(0.8)} aria-hidden /> maior gasto
          </span>
          <span>— sem lançamentos</span>
          {shares ? <span>% da receita do período</span> : null}
        </div>
      ) : null}
    </Card>
  );
}

function MatrixTable({ matrix, grain, shares, from, to }: { matrix: CategoryMatrix; grain: MatrixGrain; shares: boolean; from: string; to: string }) {
  const categories = useCategories({ includeArchived: true });
  const withSubcategories = useMemo(
    () => new Set((categories.data ?? []).filter((c) => c.subcategories.length > 0).map((c) => c.id)),
    [categories.data],
  );
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const { columns } = matrix;
  const colSpan = columns.length + 3;
  const rows = (kind: Kind) =>
    (kind === 'income' ? matrix.income : matrix.expense).rows.map((row) => {
      const expandable = row.categoryId !== null && withSubcategories.has(row.categoryId);
      const isOpen = expandable && open.has(row.categoryId!);
      return (
        <Fragment key={`${kind}:${row.categoryId ?? 'none'}`}>
          <CategoryRow
            row={row}
            kind={kind}
            matrix={matrix}
            grain={grain}
            shares={shares}
            expandable={expandable}
            open={isOpen}
            onToggle={() => row.categoryId && toggle(row.categoryId)}
          />
          {isOpen ? (
            <SubcategoryRows parent={row} kind={kind} matrix={matrix} grain={grain} shares={shares} from={from} to={to} colSpan={colSpan} />
          ) : null}
        </Fragment>
      );
    });

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-caption">
        <thead>
          <tr className="border-b border-border text-mini font-medium uppercase tracking-wide text-muted">
            <th className={cn(NAME_CELL, 'bg-surface text-left')}>Categoria</th>
            {columns.map((c) => (
              <th key={c.key} className={cn(CELL, 'font-medium normal-case tracking-normal', c.partial && 'bg-brand-50')}>
                <span className="block">{c.label}</span>
                {c.partial ? <span className="block text-micro font-normal text-brand-text">parcial</span> : null}
                {c.projected ? <span className="block text-micro font-normal text-subtle">previsto</span> : null}
              </th>
            ))}
            <th className={cn(CELL, 'border-l border-border font-medium normal-case tracking-normal')}>Média</th>
            <th className={cn(CELL, 'font-semibold normal-case tracking-normal text-fg')}>Total</th>
          </tr>
        </thead>
        <tbody>
          <GroupRow label="Receitas" kind="income" matrix={matrix} shares={false} />
          {rows('income')}
          <GroupRow label="Despesas" kind="expense" matrix={matrix} shares={shares} />
          {rows('expense')}
          <ResultRow matrix={matrix} shares={shares} />
        </tbody>
      </table>
    </div>
  );
}

function ValueCell({
  value,
  share,
  shares,
  column,
  heat = 0,
  href,
  className,
}: {
  value: number;
  share?: number | null;
  shares: boolean;
  column: MatrixColumn;
  heat?: number;
  href?: string | null;
  className?: string;
}) {
  const content = (
    <>
      <span className="block">{amount(value)}</span>
      {shares && value !== 0 && pct(share) ? <span className="block text-micro text-muted">{pct(share)}</span> : null}
    </>
  );
  return (
    <td className={cn(CELL, column.partial && !heat && 'bg-brand-50/60', value === 0 && 'text-subtle', className)} style={heatStyle(heat)}>
      {href && value !== 0 ? (
        <Link to={href} className="-m-1 block rounded-md p-1 hover:underline" aria-label={`Ver lançamentos de ${column.label}`}>
          {content}
        </Link>
      ) : (
        content
      )}
    </td>
  );
}

function GroupRow({ label, kind, matrix, shares }: { label: string; kind: Kind; matrix: CategoryMatrix; shares: boolean }) {
  const g = kind === 'income' ? matrix.income : matrix.expense;
  const tone = kind === 'income' ? 'text-success' : 'text-danger';
  const band = kind === 'income' ? 'bg-success-soft' : 'bg-danger-soft';
  return (
    <tr className={cn('border-b border-border font-semibold', band)}>
      <th scope="row" className={cn(NAME_CELL, band, 'text-left')}>
        <span className="flex items-center gap-2.5">
          <span className={cn('h-5 w-1 rounded-full', kind === 'income' ? 'bg-success' : 'bg-danger')} aria-hidden />
          {label}
          <span className="rounded-full bg-surface px-1.5 text-micro font-medium text-muted">{g.rows.length}</span>
        </span>
      </th>
      {matrix.columns.map((c, i) => (
        <ValueCell key={c.key} value={g.values[i] ?? 0} share={g.shares[i]} shares={shares} column={c} className={cn(g.values[i] ? tone : undefined, 'bg-transparent')} />
      ))}
      <td className={cn(CELL, 'border-l border-border', tone)}>{amount(g.average)}</td>
      <td className={cn(CELL, tone)}>{amount(g.total)}</td>
    </tr>
  );
}

function RowCells({ row, kind, matrix, grain, shares }: { row: MatrixRow; kind: Kind; matrix: CategoryMatrix; grain: MatrixGrain; shares: boolean }) {
  return (
    <>
      {matrix.columns.map((c, i) => (
        <ValueCell
          key={c.key}
          value={row.values[i] ?? 0}
          share={row.shares[i]}
          shares={shares}
          column={c}
          heat={kind === 'expense' ? heatOf(row.values[i] ?? 0, matrix.maxExpense) : 0}
          href={grain === 'month' && row.categoryId ? categoryListHref(kind, row.categoryId, c.month) : null}
        />
      ))}
      <td className={cn(CELL, 'border-l border-border text-muted')}>{amount(row.average)}</td>
      <td className={cn(CELL, 'font-semibold')}>
        <span className="block">{amount(row.total)}</span>
        {shares && pct(row.share) ? <span className="block text-micro font-normal text-muted">{pct(row.share)}</span> : null}
      </td>
    </>
  );
}

function CategoryRow({
  row,
  kind,
  matrix,
  grain,
  shares,
  expandable,
  open,
  onToggle,
}: {
  row: MatrixRow;
  kind: Kind;
  matrix: CategoryMatrix;
  grain: MatrixGrain;
  shares: boolean;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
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
          <CategoryIcon icon={row.icon} color={row.color} size="sm" />
          <span className="max-w-36 truncate font-medium" title={row.name}>
            {row.name}
          </span>
        </span>
      </th>
      <RowCells row={row} kind={kind} matrix={matrix} grain={grain} shares={shares} />
    </tr>
  );
}

function SubcategoryRows({
  parent,
  kind,
  matrix,
  grain,
  shares,
  from,
  to,
  colSpan,
}: {
  parent: MatrixRow;
  kind: Kind;
  matrix: CategoryMatrix;
  grain: MatrixGrain;
  shares: boolean;
  from: string;
  to: string;
  colSpan: number;
}) {
  const report = useCategoryReport({ from, to, type: kind, granularity: 'month', status: 'all', categoryId: parent.categoryId ?? undefined });
  if (report.isPending) {
    return (
      <tr className="border-b border-border">
        <td colSpan={colSpan} className="px-4 py-2">
          <Skeleton className="h-6" />
        </td>
      </tr>
    );
  }
  const subs = report.data ? subcategoryRows(report.data, matrix) : [];
  return (
    <>
      {subs.map((s) => (
        <tr key={s.categoryId ?? 'none'} className="border-b border-border bg-surface-muted/40">
          <th scope="row" className={cn(NAME_CELL, 'bg-surface-muted text-left font-normal')}>
            <span className="flex min-w-0 items-center gap-2 pl-7">
              <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: s.color }} aria-hidden />
              <span className="max-w-36 truncate text-muted" title={s.name}>
                {s.name}
              </span>
            </span>
          </th>
          <RowCells row={s.categoryId ? s : { ...s, categoryId: parent.categoryId }} kind={kind} matrix={matrix} grain={grain} shares={shares} />
        </tr>
      ))}
    </>
  );
}

function ResultRow({ matrix, shares }: { matrix: CategoryMatrix; shares: boolean }) {
  const r = matrix.result;
  const tone = (v: number) => (v > 0 ? 'text-success' : v < 0 ? 'text-danger' : 'text-subtle');
  return (
    <tr className="border-t-2 border-border font-semibold">
      <th scope="row" className={cn(NAME_CELL, 'bg-surface text-left')}>
        Resultado
      </th>
      {matrix.columns.map((c, i) => {
        const v = r.values[i] ?? 0;
        return (
          <td key={c.key} className={cn(CELL, tone(v), c.partial && 'bg-brand-50/60')}>
            <span className="block">{signed(v)}</span>
            {shares && v !== 0 && pct(r.margins[i]) ? <span className="block text-micro font-normal text-muted">{pct(r.margins[i])}</span> : null}
          </td>
        );
      })}
      <td className={cn(CELL, 'border-l border-border', tone(r.average))}>{signed(r.average)}</td>
      <td className={cn(CELL, tone(r.total))}>
        <span className="block">{signed(r.total)}</span>
        {shares && pct(r.margin) ? <span className="block text-micro font-normal text-muted">{pct(r.margin)}</span> : null}
      </td>
    </tr>
  );
}
