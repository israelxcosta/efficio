import { useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { formatBRL } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState, PageHeader } from '@/components/ui/misc';
import { SkeletonRows } from '@/components/ui/skeleton';
import { WriteGate } from '@/features/auth/permissions';
import { useServicePrices } from '../api';
import { AdjustDialog } from '../components/adjust-dialog';
import { periodLabel, PricePeriodsDialog } from '../components/price-periods-dialog';

/**
 * Financeiro › Tabela de serviços (owner, 08/12/2026): the price of each task category. Concluding a task
 * of a priced category, with a client, bills that client (due with the next fee) at the price of the
 * period covering that day. Prices have 12-month periods (vigências) and a yearly adjustment (11/12/2026).
 */
export default function ServicePricesPage() {
  const prices = useServicePrices();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const selected = prices.data?.items.find((i) => i.categoryId === openId) ?? null;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Tabela de serviços"
        actions={
          <WriteGate scope="finance">
            <Button variant="outline" onClick={() => setAdjusting(true)}>
              <TrendingUp /> Reajustar
            </Button>
          </WriteGate>
        }
      />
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
                <div className="text-right">
                  <p className={item.current ? 'tabular text-body-sm font-semibold text-fg' : 'text-body-sm text-muted'}>
                    {item.current ? formatBRL(item.current.amount) : 'Sem cobrança'}
                  </p>
                  {item.current ? <p className="tabular text-micro text-muted">{periodLabel(item.current)}</p> : null}
                </div>
                <Button size="sm" variant="outline" onClick={() => setOpenId(item.categoryId)}>
                  {item.periods.length ? 'Vigências' : 'Definir preço'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <PricePeriodsDialog item={selected} onClose={() => setOpenId(null)} />
      <AdjustDialog open={adjusting} onClose={() => setAdjusting(false)} />
    </div>
  );
}
