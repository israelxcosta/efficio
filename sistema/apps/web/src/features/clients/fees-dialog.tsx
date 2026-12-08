import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { CalendarRange, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  addDays,
  formatBRL,
  formatBps,
  formatDateBR,
  todayISO,
  twelveMonthsFrom,
  type Client,
  type ClientFee,
  type FeePeriod,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/misc';
import { MoneyInput } from '@/components/ui/money-input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { usePermissions, WriteGate } from '@/features/auth/permissions';
import { useClientFees, useSaveFee } from './api';
import { bpsToPercentInput, parsePercentToBps } from './discount';

type Editing = { period: FeePeriod; fee: ClientFee | null } | null;

const ordinal = (index: number) => `${index + 1}ª vigência`;

function periodLabel(p: FeePeriod) {
  return `${formatDateBR(p.startDate)} a ${formatDateBR(p.endDate)}`;
}

function periodStatus(p: FeePeriod, today: string) {
  if (p.endDate < today) return { label: 'Encerrada', tone: 'neutral' as const };
  if (p.startDate > today) return { label: 'Futura', tone: 'brand' as const };
  return { label: 'Vigente', tone: 'success' as const };
}

/** "Honorários" of a client: the fee in force, the yearly periods and "+" for the next one. */
export function FeesDialog({ client, onClose }: { client: Client | null; onClose: () => void }) {
  const fees = useClientFees(client?.id);
  const save = useSaveFee();
  const canWrite = usePermissions().canWrite;
  const [editing, setEditing] = useState<Editing>(null);
  const [amount, setAmount] = useState(0);
  const [employeeFee, setEmployeeFee] = useState(0);
  // Clients the office does not charge (owner, 02/12/2026).
  const [feeExempt, setFeeExempt] = useState(false);
  const [employeeFeeExempt, setEmployeeFeeExempt] = useState(false);
  const [hasDiscount, setHasDiscount] = useState(false);
  const [discountInput, setDiscountInput] = useState('');
  const [toDelete, setToDelete] = useState<ClientFee | null>(null);
  // The period's dates (owner, 08/12/2026): 12 months by default; the pencil opens them for editing.
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [editDates, setEditDates] = useState(false);
  const [dueDay, setDueDay] = useState(10);
  const discountId = useId();
  const discountBps = hasDiscount ? parsePercentToBps(discountInput) : 0;
  const today = todayISO();

  useEffect(() => {
    setEditing(null);
    setToDelete(null);
  }, [client?.id]);

  const data = fees.data;
  const latest = data?.items[0] ?? null;
  const current = data?.current ?? null;

  function startNew() {
    if (!data) return;
    // Readjustments usually start from the previous values.
    setAmount(latest?.amount ?? 0);
    setEmployeeFee(latest?.employeeFee ?? 0);
    setFeeExempt(latest?.feeExempt ?? false);
    setEmployeeFeeExempt(latest?.employeeFeeExempt ?? false);
    setDiscountFields(latest?.discountBps ?? 0);
    setDueDay(latest?.dueDay ?? client?.feeDueDay ?? 10);
    setDates(data.next);
    setEditing({ period: data.next, fee: null });
  }

  function startEdit(fee: ClientFee) {
    setAmount(fee.amount);
    setEmployeeFee(fee.employeeFee);
    setFeeExempt(fee.feeExempt);
    setEmployeeFeeExempt(fee.employeeFeeExempt);
    setDiscountFields(fee.discountBps);
    setDueDay(fee.dueDay);
    setDates(fee);
    setEditing({ period: fee, fee });
  }

  function setDates(p: FeePeriod) {
    setStartDate(p.startDate);
    setEndDate(p.endDate);
    setEditDates(false);
  }

  function setDiscountFields(bps: number) {
    setHasDiscount(bps > 0);
    setDiscountInput(bpsToPercentInput(bps));
  }

  async function submit() {
    if (!client || !editing) return;
    if (!feeExempt && amount <= 0) {
      toast.error('Informe o valor do honorário mensal');
      return;
    }
    if (!feeExempt && discountBps === null) {
      toast.error('Informe o percentual do desconto (maior que 0 e menor que 100%)');
      return;
    }
    if (editDates && (!startDate || !endDate || endDate < startDate)) {
      toast.error('Informe o início e o fim da vigência (o fim depois do início)');
      return;
    }
    try {
      await save.mutateAsync({
        clientId: client.id,
        feeId: editing.fee?.id,
        input: {
          amount: feeExempt ? 0 : amount,
          employeeFee: employeeFeeExempt ? 0 : employeeFee,
          discountBps: feeExempt ? 0 : (discountBps ?? 0),
          feeExempt,
          employeeFeeExempt,
          dueDay,
          ...(editDates ? { startDate, endDate } : {}),
        },
      });
      toast.success(editing.fee ? 'Vigência atualizada' : 'Nova vigência cadastrada');
      setEditing(null);
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <Modal
      open={Boolean(client)}
      onOpenChange={(o) => !o && onClose()}
      title="Honorários"
      description={
        client
          ? `${client.tradeName || client.name} · vigência anual a partir de ${formatDateBR(client.contractStartDate)}`
          : undefined
      }
      className="max-w-lg"
    >
      {fees.isPending ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-14" />
        </div>
      ) : fees.isError ? (
        <ErrorState error={fees.error} onRetry={() => fees.refetch()} />
      ) : (
        <div className="flex flex-col gap-4">
          <section
            className="rounded-xl border border-border bg-surface-muted p-4"
            aria-label="Honorário vigente"
          >
            <p className="eyebrow text-muted">Honorário vigente</p>
            {current ? (
              <>
                <p className="tabular mt-1 text-display font-semibold tracking-tight text-fg">
                  {current.feeExempt ? (
                    'Isento'
                  ) : (
                    <>
                      {formatBRL(current.amount)}
                      <span className="ml-1 text-body-sm font-medium text-muted">/mês</span>
                    </>
                  )}
                </p>
                <p className="mt-1 text-body-sm text-muted">
                  Por empregado{' '}
                  <span className="tabular font-semibold text-fg">
                    {current.employeeFeeExempt ? 'isento' : formatBRL(current.employeeFee)}
                  </span>
                  {current.discountBps > 0 ? (
                    <>
                      {' · '}Desconto <span className="tabular font-semibold text-fg">{formatBps(current.discountBps)}</span>
                    </>
                  ) : null}
                </p>
                <p className="mt-2 flex items-center gap-1.5 text-mini text-muted">
                  <CalendarRange className="size-3.5" /> {ordinal(current.index)}:{' '}
                  {periodLabel(current)}
                </p>
              </>
            ) : (
              <p className="mt-1 text-body-sm text-muted">
                {latest && latest.endDate < today
                  ? `Nenhuma vigência cobre hoje: a última terminou em ${formatDateBR(latest.endDate)}. Cadastre a próxima.`
                  : latest
                    ? `A próxima vigência começa em ${formatDateBR(latest.startDate)}.`
                    : 'Nenhum honorário cadastrado. A primeira vigência começa no início do contrato.'}
              </p>
            )}
          </section>

          <div className="flex items-center justify-between">
            <p className="eyebrow text-muted">Vigências</p>
            <WriteGate>
              <Button
                size="sm"
                variant="soft"
                onClick={startNew}
                disabled={Boolean(editing) && !editing?.fee}
              >
                <Plus /> Nova vigência
              </Button>
            </WriteGate>
          </div>

          {editing ? (
            <div className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-brand-50/60 p-4">
              <p className="text-body-sm font-semibold text-fg">
                {editing.fee
                  ? `Editar ${ordinal(editing.period.index)}`
                  : `Nova vigência (${ordinal(editing.period.index)})`}
                {editDates ? null : (
                  <span className="flex items-center gap-1 text-mini font-normal text-muted">
                    {periodLabel({ ...editing.period, startDate, endDate })}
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
                        // A new period keeps 12 months from the start typed.
                        if (value && !editing.fee) setEndDate(twelveMonthsFrom(value).endDate);
                      }}
                    />
                  </Field>
                  <Field label="Fim" error={startDate && endDate && endDate < startDate ? 'Depois do início' : undefined}>
                    <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                  </Field>
                </div>
              ) : null}
              {!editing.fee && latest && startDate && startDate > latest.startDate && startDate <= latest.endDate ? (
                <p className="text-mini font-medium text-warning">
                  {`A ${ordinal(latest.index)} será encerrada em ${formatDateBR(addDays(startDate, -1))}`}
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <Field label="Honorário mensal">
                    <MoneyInput value={feeExempt ? 0 : amount} onChange={setAmount} disabled={feeExempt} autoFocus />
                  </Field>
                  <SmallCheck checked={feeExempt} onChange={setFeeExempt} label="Isento" aria="Isento de honorário" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Field label="Por empregado">
                    <MoneyInput value={employeeFeeExempt ? 0 : employeeFee} onChange={setEmployeeFee} disabled={employeeFeeExempt} />
                  </Field>
                  <SmallCheck checked={employeeFeeExempt} onChange={setEmployeeFeeExempt} label="Isento" aria="Isento da taxa por empregado" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Field label="Desconto" error={hasDiscount && !feeExempt && discountBps === null ? 'Entre 0 e 100' : undefined}>
                    <div className="relative">
                      <Input
                        id={discountId}
                        inputMode="decimal"
                        placeholder="0"
                        disabled={!hasDiscount || feeExempt}
                        value={discountInput}
                        onChange={(e) => setDiscountInput(e.target.value)}
                        className="tabular pr-8"
                        aria-label="Percentual do desconto"
                      />
                      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-body-sm text-muted" aria-hidden>
                        %
                      </span>
                    </div>
                  </Field>
                  <SmallCheck
                    checked={hasDiscount && !feeExempt}
                    disabled={feeExempt}
                    onChange={(checked) => {
                      setHasDiscount(checked);
                      if (checked && !discountInput) setDiscountInput('5');
                    }}
                    label="Pontualidade"
                    aria="Desconto para pagamento até o vencimento"
                  />
                </div>
                <Field label="Vencimento">
                  <Select value={String(dueDay)} onChange={(e) => setDueDay(Number(e.target.value))} aria-label="Dia de vencimento do honorário">
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={d}>
                        Dia {d}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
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

          {data!.items.length === 0 ? (
            !editing ? (
              <p className="text-body-sm text-muted">
                Clique em + para cadastrar a primeira vigência ({periodLabel(data!.next)}).
              </p>
            ) : null
          ) : (
            <ul className="scrollbar-thin flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {data!.items.map((fee, i) => {
                const status = periodStatus(fee, today);
                return (
                  <li
                    key={fee.id}
                    className={cn(
                      'flex items-center gap-3 px-3 py-2.5',
                      status.label === 'Vigente' && 'bg-success-soft/40',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-body-sm font-semibold text-fg">
                        {ordinal(fee.index)} <Badge tone={status.tone}>{status.label}</Badge>
                      </p>
                      <p className="text-mini text-muted">
                        {periodLabel(fee)} · venc. dia {fee.dueDay}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="tabular text-body-sm font-semibold text-fg">
                        {fee.feeExempt ? 'Isento' : formatBRL(fee.amount)}
                      </p>
                      <p className="tabular text-micro text-muted">
                        {fee.employeeFeeExempt ? 'Isento por empregado' : `${formatBRL(fee.employeeFee)} / empregado`}
                        {fee.discountBps > 0 ? ` · ${formatBps(fee.discountBps)} desc.` : ''}
                      </p>
                    </div>
                    {canWrite ? (
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-bg-subtle hover:text-fg"
                          aria-label={`Editar ${ordinal(fee.index)}`}
                          onClick={() => startEdit(fee)}
                        >
                          <Pencil className="size-4" />
                        </button>
                        {i === 0 ? (
                          <button
                            type="button"
                            className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger"
                            aria-label={`Excluir ${ordinal(fee.index)}`}
                            onClick={() => setToDelete(fee)}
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
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(toDelete)}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Excluir vigência?"
        description={
          toDelete
            ? `${ordinal(toDelete.index)} (${periodLabel(toDelete)}) será excluída.`
            : undefined
        }
        confirmLabel="Excluir"
        loading={save.isPending}
        onConfirm={async () => {
          if (!client || !toDelete) return;
          try {
            await save.mutateAsync({ clientId: client.id, feeId: toDelete.id, input: null });
            toast.success('Vigência excluída');
            setToDelete(null);
            if (editing?.fee?.id === toDelete.id) setEditing(null);
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </Modal>
  );
}

/** The small checkbox under a value of the period ("Isento"). */
function SmallCheck({ checked, onChange, label, aria, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; aria: string; disabled?: boolean }) {
  return (
    <label className={cn('flex w-fit items-center gap-1.5 text-mini text-muted', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:text-fg')}>
      <Checkbox checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={aria} className="size-3.5 rounded-[4px] [&_svg]:size-2.5" />
      {label}
    </label>
  );
}
