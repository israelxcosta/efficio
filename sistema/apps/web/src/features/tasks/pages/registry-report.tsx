import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { formatCNPJ, REGISTRY_PENDING_LABELS, TAX_REGIME_LABELS, type RegistryPending } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, PageHeader } from '@/components/ui/misc';
import { SkeletonRows } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { clientPagePath } from '@/features/clients/client-page-logic';
import { useRegistryReport } from '../api';

const nf = new Intl.NumberFormat('pt-BR');

/**
 * Gestão › Relatório cadastral (owner, 08/12/2026; replaces the "Cadastro incompleto" card): how many
 * companies miss each registration item, the companies by tax regime, and the list of companies with
 * what each one misses (filtered by the item clicked).
 */
export default function RegistryReportPage() {
  const report = useRegistryReport();
  const [filter, setFilter] = useState<RegistryPending | null>(null);
  const data = report.data;
  const items = useMemo(() => (data ? (filter ? data.items.filter((i) => i.missing.includes(filter)) : data.items) : []), [data, filter]);
  const maxRegime = data ? Math.max(1, ...data.byRegime.map((r) => r.count)) : 1;
  const maxGroup = data ? Math.max(1, ...(data.byGroup ?? []).map((g) => g.count)) : 1;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Relatório cadastral" description={data ? `${nf.format(data.active)} empresas ativas · ${nf.format(data.complete)} com cadastro completo` : undefined} />
      {report.isError ? (
        <ErrorState error={report.error} onRetry={() => report.refetch()} />
      ) : !data ? (
        <Card className="p-4">
          <SkeletonRows rows={8} />
        </Card>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card>
              <p className="eyebrow border-b border-border px-4 py-3 text-muted">Pendências do cadastro</p>
              <ul className="grid divide-y divide-border sm:grid-cols-2 sm:divide-y-0">
                {data.pendings.map((p) => (
                  <li key={p.key}>
                    <button
                      type="button"
                      onClick={() => setFilter((f) => (f === p.key ? null : p.key))}
                      aria-pressed={filter === p.key}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-muted',
                        filter === p.key && 'bg-primary-soft',
                      )}
                    >
                      <span className="text-body-sm text-fg">{REGISTRY_PENDING_LABELS[p.key]}</span>
                      <span className={cn('tabular text-title-sm font-semibold', p.count ? 'text-warning' : 'text-subtle')}>{nf.format(p.count)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <p className="eyebrow border-b border-border px-4 py-3 text-muted">Empresas por regime tributário</p>
              <ul className="flex flex-col gap-3 p-4">
                {data.byRegime
                  .filter((r) => r.count > 0)
                  .map((r) => (
                    <li key={r.regime} className="flex flex-col gap-1">
                      <span className="flex items-baseline justify-between gap-2 text-body-sm">
                        <span className="text-fg">{TAX_REGIME_LABELS[r.regime]}</span>
                        <span className="tabular font-semibold text-fg">{nf.format(r.count)}</span>
                      </span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                        <span className="block h-full rounded-full bg-primary" style={{ width: `${(r.count / maxRegime) * 100}%` }} />
                      </span>
                    </li>
                  ))}
              </ul>
              {(data.byGroup ?? []).length > 0 ? (
                <>
                  <p className="eyebrow border-y border-border px-4 py-3 text-muted">Empresas por grupo</p>
                  <ul className="flex flex-col gap-3 p-4">
                    {data.byGroup.map((g) => (
                      <li key={g.id} className="flex flex-col gap-1">
                        <span className="flex items-baseline justify-between gap-2 text-body-sm">
                          <span className="min-w-0 truncate text-fg">{g.name}</span>
                          <span className="tabular font-semibold text-fg">{nf.format(g.count)}</span>
                        </span>
                        <span className="h-1.5 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                          <span className="block h-full rounded-full bg-primary" style={{ width: `${(g.count / maxGroup) * 100}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Card>
          </div>

          <Card>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <p className="eyebrow text-muted">{filter ? REGISTRY_PENDING_LABELS[filter] : 'Empresas com pendências'}</p>
              <span className="ml-auto text-caption text-muted tabular">{nf.format(items.length)} empresas</span>
            </div>
            {items.length === 0 ? (
              <EmptyState className="m-4" title="Nenhuma pendência" />
            ) : (
              <ul className="divide-y divide-border">
                {items.map((i) => (
                  <li key={i.client.id} className="grid grid-cols-1 gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,1.4fr)_10rem_9rem_minmax(0,2fr)] md:items-center">
                    <Link to={clientPagePath('gestao', i.client.id)} className="truncate text-body-sm font-semibold text-fg hover:underline">
                      {i.client.name}
                    </Link>
                    <span className="tabular text-caption text-muted">{i.client.document ? formatCNPJ(i.client.document) : '—'}</span>
                    <span className="text-caption text-muted">{TAX_REGIME_LABELS[i.client.taxRegime]}</span>
                    <span className="flex flex-wrap gap-1">
                      {i.missing.map((m) => (
                        <Badge key={m} tone={m === filter ? 'warning' : 'neutral'}>
                          {REGISTRY_PENDING_LABELS[m]}
                        </Badge>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
