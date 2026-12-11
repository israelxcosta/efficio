import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { addDays, formatBRL, formatDateBR, todayISO, twelveMonthsFrom, type ServicePrice, type ServicePricePeriod } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { usePermissions } from '@/features/auth/permissions';
import { useDeleteServicePrice, useSaveServicePrice } from '../api';

type Dates = { startDate: string; endDate: string };
type Editing = { period: ServicePricePeriod | null } | null;

export const periodLabel = (p: Dates) => `${formatDateBR(p.startDate)} a ${formatDateBR(p.endDate)}`;

function periodStatus(p: Dates, today: string) {
  if (p.endDate < today) return { label: 'Encerrada', tone: 'neutral' as const };
  if (p.startDate > today) return { label: 'Futura', tone: 'brand' as const };
  return { label: 'Vigente', tone: 'success' as const };
}

/** The price periods (vigências) of a task category: 12 months each, the pencil edits the dates. */
export function PricePeriodsDialog({ item, onClose }: { item: ServicePrice | null; onClose: () => void }) {
  const save = useSaveServicePrice();
  const remove = useDeleteServicePrice();
  const canWrite = usePermissions().canWrite;
  const [editing, setEditing] = useState<Editing>(null);
  const [amount, setAmount] = useState(0);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [editDates, setEditDates] = useState(false);
  const [toDelete, setToDelete] = useState<ServicePricePeriod | null>(null);
  const today = todayISO();
  const latest = item?.periods[0] ?? null;

  useEffect(() => {
    setEditing(null);
    setToDelete(null);
  }, [item?.categoryId]);

  function open(period: ServicePricePeriod | null) {
    if (!item) return;
    const dates = period ?? item.next;
    setAmount(period?.amount ?? latest?.amount ?? 0);
    setStartDate(dates.startDate);
    setEndDate(dates.endDate);
    setEditDates(false);
    setEditing({ period });
  }

  async function submit() {
    if (!item || !editing) return;
    if (amount <= 0) {
      toast.error('Informe o valor');
      return;
    }
    if (editDates && (!startDate || !endDate || endDate < startDate)) {
      toast.error('Informe o início e o fim da vigência (o fim depois do início)');
      return;
    }
    try {
      await save.mutateAsync({
        categoryId: item.categoryId,
        periodId: editing.period?.id,
        input: { amount, ...(editDates ? { startDate, endDate } : {}) },
      });
      toast.success(editing.period ? 'Vigência atualizada' : 'Nova vigência cadastrada');
      setEditing(null);
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <Modal open={Boolean(item)} onOpenChange={(o) => !o && onClose()} title={item?.categoryName ?? ''} className="max-w-lg">
      {item ? (
        <div className="flex flex-col gap-4">
          <section className="rounded-xl border border-border bg-surface-muted p-4" aria-label="Valor vigente">
            <p className="eyebrow text-muted">Valor vigente</p>
            {item.current ? (
              <>
                <p className="tabular mt-1 text-display font-semibold tracking-tight text-fg">{formatBRL(item.current.amount)}</p>
                <p className="mt-1 text-mini text-muted">{periodLabel(item.current)}</p>
              </>
            ) : (
              <p className="mt-1 text-body-sm text-muted">
                {latest && latest.endDate < today
                  ? `Sem cobrança: a última vigência terminou em ${formatDateBR(latest.endDate)}`
                  : latest
                    ? `A próxima vigência começa em ${formatDateBR(latest.startDate)}`
                    : 'Sem cobrança'}
              </p>
            )}
          </section>

          <div className="flex items-center justify-between">
            <p className="eyebrow text-muted">Vigências</p>
            {canWrite ? (
              <Button size="sm" variant="soft" onClick={() => open(null)} disabled={Boolean(editing) && !editing?.period}>
                <Plus /> Nova vigência
              </Button>
            ) : null}
          </div>

          {editing ? (
            <div className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-brand-50/60 p-4">
              <p className="text-body-sm font-semibold text-fg">
                {editing.period ? 'Editar vigência' : 'Nova vigência'}
                {editDates ? null : (
                  <span className="flex items-center gap-1 text-mini font-normal text-muted">
                    {periodLabel({ startDate, endDate })}
                    <button
                      type="button"
                      className="flex size-5 items-center justify-center rounded text-muted hover:bg-bg-subtle hover:text-fg"
                      aria-label="Alterar as datas da vigência"
                      onClick={() => setEditDates(true)}
                    >
                      <Pencil className="size-3" />
                    </button>
                  </span>
                )}
              </p>
              {editDates ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Início">
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => {
                        const value = e.target.value;
                        setStartDate(value);
                        if (value && !editing.period) setEndDate(twelveMonthsFrom(value).endDate);
                      }}
                    />
                  </Field>
                  <Field label="Fim" error={startDate && endDate && endDate < startDate ? 'Depois do início' : undefined}>
                    <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                  </Field>
                </div>
              ) : null}
              {!editing.period && latest && startDate > latest.startDate && startDate <= latest.endDate ? (
                <p className="text-mini font-medium text-warning">{`A vigência atual será encerrada em ${formatDateBR(addDays(startDate, -1))}`}</p>
              ) : null}
              <Field label="Valor">
                <MoneyInput value={amount} onChange={setAmount} autoFocus aria-label={`Valor de ${item.categoryName}`} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>
                  Cancelar
                </Button>
                <Button size="sm" onClick={submit} loading={save.isPending}>
                  Salvar
                </Button>
              </div>
            </div>
          ) : null}

          {item.periods.length > 0 ? (
            <ul className="scrollbar-thin flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {item.periods.map((period, i) => {
                const status = periodStatus(period, today);
                return (
                  <li key={period.id} className={cn('flex items-center gap-3 px-3 py-2.5', status.label === 'Vigente' && 'bg-success-soft/40')}>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-body-sm font-semibold text-fg">
                        {periodLabel(period)} <Badge tone={status.tone}>{status.label}</Badge>
                      </p>
                    </div>
                    <p className="tabular text-body-sm font-semibold text-fg">{formatBRL(period.amount)}</p>
                    {canWrite ? (
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-bg-subtle hover:text-fg"
                          aria-label={`Editar a vigência ${periodLabel(period)}`}
                          onClick={() => open(period)}
                        >
                          <Pencil className="size-4" />
                        </button>
                        {i === 0 ? (
                          <button
                            type="button"
                            className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger"
                            aria-label={`Excluir a vigência ${periodLabel(period)}`}
                            onClick={() => setToDelete(period)}
                          >
                            <Trash2 className="size-4" />
                          </button>
                        ) : (
                          <span className="size-8" aria-hidden />
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(toDelete)}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Excluir vigência?"
        description={toDelete ? `${periodLabel(toDelete)} · ${formatBRL(toDelete.amount)}` : undefined}
        confirmLabel="Excluir"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!item || !toDelete) return;
          try {
            await remove.mutateAsync({ categoryId: item.categoryId, periodId: toDelete.id });
            toast.success('Vigência excluída');
            if (editing?.period?.id === toDelete.id) setEditing(null);
            setToDelete(null);
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </Modal>
  );
}
