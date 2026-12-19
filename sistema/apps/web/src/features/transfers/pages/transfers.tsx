import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowLeftRight, PiggyBank, TrendingDown, TrendingUp } from 'lucide-react';
import { formatBRL, type TransactionSortField, type TransferKind } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { BankLogo } from '@/components/ui/bank-logo';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, MiniStat, MiniStatGroup, PageHeader } from '@/components/ui/misc';
import { PeriodNavigator } from '@/components/ui/period-navigator';
import { useScreenPeriod } from '@/lib/active-month';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { SortButton, SortSelect } from '@/components/ui/sort-button';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import { periodRange } from '@/lib/period';
import { useAccounts } from '@/features/accounts/api';
import { useTransactionActions } from '@/features/transactions/transaction-actions';
import { TransactionRow } from '@/features/transactions/components/transaction-row';
import { sortTransactions, TX_SORT_LABELS, type TxSort } from '@/features/transactions/list-sort';
import { useListSort } from '@/features/transactions/use-list-sort';
import { useTransfers } from '../api';
import { WriteGate } from '@/features/auth/permissions';

type KindFilter = 'all' | TransferKind;
const NEWEST_FIRST: TxSort = { field: 'date', dir: 'desc' };
const SORT_FIELDS: TransactionSortField[] = ['date', 'description', 'account', 'amount'];

export default function TransfersPage() {
  const [params, setParams] = useSearchParams();
  const actions = useTransactionActions();
  const kind = (params.get('tipo') as KindFilter) || 'all';

  function update(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  }
  const { period, setPeriod } = useScreenPeriod(params, update);
  const range = periodRange(period);
  // Order (19/12/2026): ?ordem=; default, newest first (the API's order). The period comes whole.
  const { sort, setSort, sortBy, dirOf, isDefault } = useListSort(params, update, NEWEST_FIRST, SORT_FIELDS);
  const head = (field: TransactionSortField) => <SortButton label={TX_SORT_LABELS[field]} dir={dirOf(field)} onClick={() => sortBy(field)} />;

  const accounts = useAccounts();
  const transfers = useTransfers({ from: range.from, to: range.to, kind: kind === 'all' ? undefined : kind, pageSize: 200 });
  const allInPeriod = useTransfers({ from: range.from, to: range.to, pageSize: 200 });

  const investmentAccounts = (accounts.data ?? []).filter((a) => a.type === 'investment' && !a.archived);
  const invested = investmentAccounts.reduce((s, a) => s + a.balance, 0);
  const items = allInPeriod.data?.items ?? [];
  const listed = useMemo(() => {
    const rows = transfers.data?.items ?? [];
    // One kind of row: "Valor" ranks by the amount moved.
    return isDefault ? rows : sortTransactions(rows, sort, { tx: (t) => t, amount: (t) => t.amount });
  }, [transfers.data, sort, isDefault]);
  const applied = items.filter((t) => t.transferKind === 'investment').reduce((s, t) => s + t.amount, 0);
  const redeemed = items.filter((t) => t.transferKind === 'redemption').reduce((s, t) => s + t.amount, 0);
  const moved = items.filter((t) => t.transferKind === 'transfer').reduce((s, t) => s + t.amount, 0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Transferências e investimentos"
        actions={
          <>
            <WriteGate>
              <Button variant="outline" onClick={() => actions.openTransfer('redemption')}>
                <TrendingDown /> Resgatar
              </Button>
            </WriteGate>
            <WriteGate>
              <Button variant="soft" onClick={() => actions.openTransfer('investment')}>
                <TrendingUp /> Investir
              </Button>
            </WriteGate>
            <WriteGate>
              <Button onClick={() => actions.openTransfer('transfer')}>
                <ArrowLeftRight /> Transferir
              </Button>
            </WriteGate>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-4">
          <MiniStatGroup className="md:grid-cols-4">
            <MiniStat label="Total investido" value={accounts.isPending ? '—' : formatBRL(invested)} amount={accounts.isPending ? undefined : invested} info="Somado à parte do saldo em contas." />
            <MiniStat label="Aplicado no período" value={formatBRL(applied)} amount={applied} />
            <MiniStat label="Resgatado no período" value={formatBRL(redeemed)} amount={redeemed} />
            <MiniStat label="Transferido" value={formatBRL(moved)} amount={moved} />
          </MiniStatGroup>

          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <PeriodNavigator
                value={period}
                modes={['week', 'month', 'year']}
                onChange={setPeriod}
              />
              <SegmentedControl
                ariaLabel="Tipo"
                value={kind}
                onChange={(k) => update({ tipo: k === 'all' ? null : k })}
                options={[
                  { value: 'all', label: 'Todas' },
                  { value: 'transfer', label: 'Transferências' },
                  { value: 'investment', label: 'Aplicações' },
                  { value: 'redemption', label: 'Resgates' },
                  { value: 'card_payment', label: 'Faturas' },
                ]}
              />
            </div>
          </Card>

          <Card className="@container overflow-hidden">
            {listed.length > 0 ? (
              <>
                <div className="hidden items-center gap-3 border-b border-border px-5.5 py-2.5 text-mini font-medium text-muted @xl:flex">
                  <span className="w-9" />
                  <span className="min-w-0 flex-1">{head('description')}</span>
                  <span className="hidden w-44 @3xl:block">{head('account')}</span>
                  <span className="flex w-36 justify-end">{head('date')}</span>
                  <span className="flex w-32 justify-end">{head('amount')}</span>
                  <span className="w-8" />
                </div>
                <SortSelect
                  fields={SORT_FIELDS}
                  labels={TX_SORT_LABELS}
                  field={sort.field}
                  dir={sort.dir}
                  onChange={setSort}
                  className="border-b border-border px-3 py-2.5 @xl:hidden"
                />
              </>
            ) : null}
            <div className="p-1.5">
              {transfers.isPending ? (
                <SkeletonRows rows={5} className="p-3" />
              ) : transfers.isError ? (
                <ErrorState error={transfers.error} onRetry={() => transfers.refetch()} className="m-3" />
              ) : transfers.data.items.length === 0 ? (
                <EmptyState
                  className="m-3"
                  icon={<ArrowLeftRight />}
                  title="Nenhuma movimentação no período"
                  description="Transfira entre contas ou aplique em uma conta de investimento."
                  action={
                    <WriteGate>
                      <Button variant="outline" onClick={() => actions.openTransfer('transfer')}>
                        Nova transferência
                      </Button>
                    </WriteGate>
                  }
                />
              ) : (
                listed.map((t) => <TransactionRow key={t.id} tx={t} amount={t.amount} />)
              )}
            </div>
          </Card>
        </div>

        <Card className="h-fit p-5">
          <CardHeader title="Investimentos" icon={<PiggyBank />} />
          <div className="mt-4 rounded-xl bg-gradient-to-br from-hero-from to-hero-to p-5 text-white">
            <p className="eyebrow text-white/70">Patrimônio investido</p>
            <p className="tabular mt-2 text-display font-semibold tracking-tight">{formatBRL(invested)}</p>
            <p className="mt-1 text-mini text-white/70">{investmentAccounts.length} conta(s) de investimento</p>
          </div>
          <div className="mt-4 flex flex-col gap-1">
            {accounts.isPending ? (
              <Skeleton className="h-12" />
            ) : investmentAccounts.length === 0 ? (
              <EmptyState
                compact
                icon={<TrendingUp />}
                title="Nenhuma conta de investimento"
                description="Crie uma conta do tipo Investimento em Contas e carteiras."
              />
            ) : (
              investmentAccounts.map((a) => (
                <div key={a.id} className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-surface-muted">
                  <BankLogo bank={a.bank} color={a.color} size="sm" />
                  <span className="flex-1 truncate text-body-sm font-medium">{a.name}</span>
                  <span className="tabular text-body-sm font-semibold">{formatBRL(a.balance)}</span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
