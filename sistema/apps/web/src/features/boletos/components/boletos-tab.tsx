import { useState } from 'react';
import { Ban, Barcode, ChevronLeft, ChevronRight, Ellipsis, FileDown } from 'lucide-react';
import { toast } from 'sonner';
import { BOLETO_STATUSES, BOLETO_STATUS_LABELS, formatBRL, formatDateBR, type Boleto, type BoletoStatus } from '@effinance/shared';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { SkeletonRows } from '@/components/ui/skeleton';
import { WriteGate } from '@/features/auth/permissions';
import { toastError } from '@/lib/notify';
import { downloadBoletoPdf, useBoletos, useRequestCancel } from '../api';

const PAGE_SIZE = 50;
const CANCELABLE: readonly BoletoStatus[] = ['sent', 'registered', 'cancel_requested'];
const PRINTABLE: readonly BoletoStatus[] = ['sent', 'registered'];

const STATUS_TONES: Record<BoletoStatus, NonNullable<BadgeProps['tone']>> = {
  sent: 'neutral',
  registered: 'brand',
  rejected: 'danger',
  paid: 'success',
  paid_divergent: 'warning',
  cancel_requested: 'warning',
  canceled: 'neutral',
};

export function BoletoStatusBadge({ status }: { status: BoletoStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{BOLETO_STATUS_LABELS[status]}</Badge>;
}

function RowMenu({ boleto }: { boleto: Boleto }) {
  const cancel = useRequestCancel();
  const printable = PRINTABLE.includes(boleto.status);
  const cancelable = CANCELABLE.includes(boleto.status);
  if (!printable && !cancelable) return null;
  async function ask() {
    try {
      await cancel.mutateAsync(boleto.id);
      toast.success('Baixa pedida: segue na próxima remessa.');
    } catch (error) {
      toastError(error);
    }
  }
  async function pdf() {
    try {
      await downloadBoletoPdf(boleto.id, boleto.nossoNumero);
    } catch (error) {
      toastError(error);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Ações do boleto ${boleto.nossoNumero}`} disabled={cancel.isPending}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {printable ? (
          <DropdownMenuItem icon={<FileDown />} onSelect={() => void pdf()}>
            Baixar PDF
          </DropdownMenuItem>
        ) : null}
        {cancelable ? (
          <WriteGate scope="finance">
            <DropdownMenuItem icon={<Ban />} onSelect={() => void ask()}>
              Pedir baixa
            </DropdownMenuItem>
          </WriteGate>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Boletos › Boletos: what was issued, with its situation. */
export function BoletosTab() {
  const [status, setStatus] = useState<BoletoStatus | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const list = useBoletos({ ...(status ? { status } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), page });
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Situação">
            <Select value={status} onChange={(e) => reset(setStatus)(e.target.value as BoletoStatus | '')}>
              <option value="">Todas</option>
              {BOLETO_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {BOLETO_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Vencimento de">
            <Input type="date" value={from} onChange={(e) => reset(setFrom)(e.target.value)} />
          </Field>
          <Field label="Vencimento até">
            <Input type="date" value={to} onChange={(e) => reset(setTo)(e.target.value)} />
          </Field>
        </div>
      </Card>

      {list.isPending ? (
        <Card>
          <SkeletonRows rows={6} className="p-4" />
        </Card>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState icon={<Barcode />} title="Nenhum boleto" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-body-sm">
              <thead>
                <tr className="border-b border-border text-left text-mini font-semibold text-muted">
                  <th className="py-2.5 pl-4">Nosso número</th>
                  <th className="px-3 py-2.5">Cliente</th>
                  <th className="px-3 py-2.5">Vencimento</th>
                  <th className="px-3 py-2.5 text-right">Valor</th>
                  <th className="px-3 py-2.5">Situação</th>
                  <th className="w-12 py-2.5 pr-4" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((b) => (
                  <tr key={b.id} className="border-b border-border/60 last:border-0">
                    <td className="tabular py-3 pl-4 whitespace-nowrap">{b.nossoNumero}</td>
                    <td className="px-3 py-3 font-medium text-fg">{b.client.name}</td>
                    <td className="tabular px-3 py-3 whitespace-nowrap">{formatDateBR(b.dueDate)}</td>
                    <td className="tabular px-3 py-3 text-right">{formatBRL(b.amount)}</td>
                    <td className="px-3 py-3">
                      <BoletoStatusBadge status={b.status} />
                    </td>
                    <td className="py-2 pr-4 text-right">
                      <RowMenu boleto={b} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 ? (
            <div className="flex items-center justify-end gap-2 border-t border-border p-3">
              <Button variant="outline" size="icon-sm" aria-label="Página anterior" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                <ChevronLeft />
              </Button>
              <span className="tabular text-caption text-muted">
                {page} / {pages}
              </span>
              <Button variant="outline" size="icon-sm" aria-label="Próxima página" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                <ChevronRight />
              </Button>
            </div>
          ) : null}
        </Card>
      )}
    </div>
  );
}
