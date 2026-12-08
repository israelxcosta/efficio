import { useState } from 'react';
import { toast } from 'sonner';
import { formatBRL } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState, PageHeader } from '@/components/ui/misc';
import { MoneyInput } from '@/components/ui/money-input';
import { SkeletonRows } from '@/components/ui/skeleton';
import { toastError } from '@/lib/notify';
import { WriteGate } from '@/features/auth/permissions';
import { useServicePrices, useSetServicePrice } from '../api';

/**
 * Financeiro › Tabela de serviços (owner, 08/12/2026): the price of each task category. Concluding a task
 * of a priced category, with a client, bills that client (due with the next fee). "Certificado digital"
 * is the renewal task the system creates 10 days before a client's certificate expires.
 */
export default function ServicePricesPage() {
  const prices = useServicePrices();
  const save = useSetServicePrice();
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);

  async function submit(categoryId: string, amount: number) {
    setSaving(categoryId);
    try {
      await save.mutateAsync({ categoryId, amount });
      toast.success(amount ? 'Preço salvo' : 'Categoria sem cobrança');
      setEditing((e) => (e === categoryId ? null : e));
    } catch (error) {
      toastError(error);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Tabela de serviços" />
      <Card>
        {prices.isError ? (
          <ErrorState className="m-4" error={prices.error} onRetry={() => prices.refetch()} />
        ) : !prices.data ? (
          <SkeletonRows rows={8} className="p-4" />
        ) : (
          <ul className="divide-y divide-border">
            {prices.data.items.map((item) => (
              <li key={item.categoryId} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-fg">{item.categoryName}</span>
                {editing === item.categoryId ? (
                  <div className="flex items-center gap-2">
                    <MoneyInput value={value} onChange={setValue} autoFocus aria-label={`Preço de ${item.categoryName}`} />
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancelar
                    </Button>
                    <Button size="sm" loading={saving === item.categoryId} onClick={() => void submit(item.categoryId, value)}>
                      Salvar
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className={item.amount ? 'tabular text-body-sm font-semibold text-fg' : 'text-body-sm text-muted'}>
                      {item.amount ? formatBRL(item.amount) : 'Sem cobrança'}
                    </span>
                    <WriteGate scope="finance">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setValue(item.amount ?? 0);
                          setEditing(item.categoryId);
                        }}
                      >
                        {item.amount ? 'Alterar' : 'Definir preço'}
                      </Button>
                    </WriteGate>
                    {item.amount ? (
                      <WriteGate scope="finance">
                        <Button size="sm" variant="ghost" onClick={() => void submit(item.categoryId, 0)}>
                          Remover
                        </Button>
                      </WriteGate>
                    ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
