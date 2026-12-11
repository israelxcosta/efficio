import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ArrowRight } from 'lucide-react';
import { formatBRL, formatDateBR, todayISO, type ServiceAdjustmentResponse } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { PercentInput } from '@/components/ui/percent-input';
import { toastError } from '@/lib/notify';
import { parseAppliedPercent } from '@/features/fee-adjustments/logic';
import { useAdjustServicePrices } from '../api';

/** 1st of January of the next year: the usual start of the yearly adjustment. */
function nextJanuary(today: string): string {
  return `${Number(today.slice(0, 4)) + 1}-01-01`;
}

/** "Reajustar": +x% in every priced category, a new 12-month period from the date chosen; preview first. */
export function AdjustDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const adjust = useAdjustServicePrices();
  const [percent, setPercent] = useState('');
  const [startDate, setStartDate] = useState(() => nextJanuary(todayISO()));
  const [preview, setPreview] = useState<ServiceAdjustmentResponse | null>(null);
  const parsed = parseAppliedPercent(percent);

  useEffect(() => {
    if (!open) return;
    setPercent('');
    setStartDate(nextJanuary(todayISO()));
    setPreview(null);
  }, [open]);

  async function run(apply: boolean) {
    if (!parsed.ok || !parsed.bps) {
      toast.error(parsed.ok ? 'Informe o percentual' : parsed.error);
      return;
    }
    if (!startDate) {
      toast.error('Informe o início da nova vigência');
      return;
    }
    try {
      const result = await adjust.mutateAsync({ bps: parsed.bps, startDate, apply });
      if (apply) {
        const count = result.items.filter((i) => !i.skipped).length;
        toast.success(count === 1 ? '1 categoria reajustada' : `${count} categorias reajustadas`);
        onClose();
      } else {
        setPreview(result);
      }
    } catch (error) {
      toastError(error);
    }
  }

  const pending = preview?.items.filter((i) => !i.skipped).length ?? 0;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Reajustar a tabela"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          {preview ? (
            <Button onClick={() => void run(true)} loading={adjust.isPending} disabled={pending === 0}>
              Aplicar reajuste
            </Button>
          ) : (
            <Button onClick={() => void run(false)} loading={adjust.isPending}>
              Ver prévia
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Reajuste" error={percent && !parsed.ok ? parsed.error : undefined}>
            <PercentInput
              value={percent}
              placeholder="0,00"
              autoFocus
              onChange={(e) => {
                setPercent(e.target.value);
                setPreview(null);
              }}
            />
          </Field>
          <Field label="Início da nova vigência">
            <Input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setPreview(null);
              }}
            />
          </Field>
        </div>
        {preview ? (
          preview.items.length === 0 ? (
            <p className="text-body-sm text-muted">Nenhuma categoria com preço</p>
          ) : (
            <>
              <p className="text-mini text-muted">{`${formatDateBR(preview.startDate)} a ${formatDateBR(preview.endDate)}`}</p>
              <ul className="scrollbar-thin flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-xl border border-border">
                {preview.items.map((i) => (
                  <li key={i.categoryId} className="flex items-center gap-3 px-3 py-2.5">
                    <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-fg">{i.categoryName}</span>
                    {i.skipped ? (
                      <span className="text-mini text-muted">Já reajustada</span>
                    ) : (
                      <span className="tabular flex items-center gap-1.5 text-body-sm">
                        <span className="text-muted">{formatBRL(i.from)}</span>
                        <ArrowRight className="size-3.5 text-muted" aria-hidden />
                        <span className="font-semibold text-fg">{formatBRL(i.to)}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )
        ) : null}
      </div>
    </Modal>
  );
}
