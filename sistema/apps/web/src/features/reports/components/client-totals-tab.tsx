import { useState } from 'react';
import { Download } from 'lucide-react';
import { formatBRL, formatDateBR } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { saveBlob } from '@/lib/api';
import { toCsv } from '@/lib/csv';
import { pluralize } from '@/lib/utils';
import { useClientTotalsReport } from '../api';

/** Conferência por cliente (14/12/2026): what each client was billed in the period, by due date. */
/** "05/12/2026 · 12 clientes" (the due-date filter's options). */
export function dueDateOptionLabel(d: { date: string; clients: number }): string {
  return `${formatDateBR(d.date)} · ${pluralize(d.clients, 'cliente', 'clientes')}`;
}

export function ClientTotalsTab({ from, to }: { from: string; to: string }) {
  // One due date of the period (owner, 14/12/2026); a day outside a new period is dropped.
  const [picked, setPicked] = useState('');
  const dueDate = picked && picked >= from && picked <= to ? picked : '';
  const report = useClientTotalsReport({ from, to, dueDate: dueDate || undefined });
  const r = report.data;

  function exportCsv() {
    if (!r) return;
    const money = (v: number) => (v / 100).toFixed(2).replace('.', ',');
    const csv = toCsv(
      ['Cliente', 'Honorários', 'Empregados', 'Qtde empregados', 'Outros', 'Total', 'Recebido', 'Em aberto'],
      [
        ...r.items.map((i) => [i.client.name, money(i.fees), money(i.employees), i.employeeCount || '', money(i.others), money(i.total), money(i.received), money(i.open)]),
        ['Total', money(r.total.fees), money(r.total.employees), '', money(r.total.others), money(r.total.total), money(r.total.received), money(r.total.open)],
      ],
    );
    saveBlob(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      dueDate ? `conferencia-clientes-vencimento-${dueDate}.csv` : `conferencia-clientes-${from}-a-${to}.csv`,
    );
  }

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;
  if (!r) return <Skeleton className="h-80 rounded-xl" />;
  if (r.items.length === 0) {
    return (
      <Card className="p-5">
        <EmptyState title="Nenhum lançamento de cliente no período" />
      </Card>
    );
  }

  const cell = 'px-3 py-2.5 text-right tabular';
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <p className="text-body-sm font-semibold text-fg">{pluralize(r.items.length, 'cliente', 'clientes')}</p>
        <div className="flex items-center gap-2">
          <Select size_="sm" aria-label="Vencimento" value={dueDate} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Todos os vencimentos</option>
            {r.dueDates.map((d) => (
              <option key={d.date} value={d.date}>
                {dueDateOptionLabel(d)}
              </option>
            ))}
          </Select>
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download /> Exportar CSV
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-body-sm">
          <thead className="bg-surface-muted text-mini font-medium text-muted">
            <tr>
              <th className="px-3 py-2 text-left">Cliente</th>
              <th className="px-3 py-2 text-right">Honorários</th>
              <th className="px-3 py-2 text-right">Empregados</th>
              <th className="px-3 py-2 text-right">Outros</th>
              <th className="px-3 py-2 text-right">Total</th>
              <th className="px-3 py-2 text-right">Recebido</th>
              <th className="px-3 py-2 text-right">Em aberto</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {r.items.map((i) => (
              <tr key={i.client.id}>
                <td className="max-w-[280px] truncate px-3 py-2.5 font-medium text-fg">{i.client.name}</td>
                <td className={cell}>{formatBRL(i.fees)}</td>
                <td className={cell}>
                  {formatBRL(i.employees)}
                  {i.employeeCount ? <span className="ml-1 text-mini text-muted">({i.employeeCount})</span> : null}
                </td>
                <td className={cell}>{formatBRL(i.others)}</td>
                <td className={`${cell} font-semibold text-fg`}>{formatBRL(i.total)}</td>
                <td className={cell}>{formatBRL(i.received)}</td>
                <td className={cell}>{formatBRL(i.open)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-border-strong bg-surface-muted font-semibold text-fg">
            <tr>
              <td className="px-3 py-2.5">Total</td>
              <td className={cell}>{formatBRL(r.total.fees)}</td>
              <td className={cell}>{formatBRL(r.total.employees)}</td>
              <td className={cell}>{formatBRL(r.total.others)}</td>
              <td className={cell}>{formatBRL(r.total.total)}</td>
              <td className={cell}>{formatBRL(r.total.received)}</td>
              <td className={cell}>{formatBRL(r.total.open)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
