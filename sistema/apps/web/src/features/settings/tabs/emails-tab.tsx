import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import {
  EMAIL_DAILY_WARNING_SHARE,
  EMAIL_KIND_LABELS,
  EMAIL_KINDS,
  EMAIL_STATUS_LABELS,
  EMAIL_STATUSES,
  type EmailKind,
  type EmailLogEntry,
  type EmailStatus,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { SkeletonRows } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useEmailLog, useResendEmail } from '@/features/workspaces/api';

const STATUS_TONE: Record<EmailStatus, 'success' | 'danger' | 'warning' | 'neutral'> = {
  sent: 'success',
  failed: 'danger',
  retrying: 'warning',
  sending: 'neutral',
};

/** The day's count against the account's limit ("212 de 2.000"), amber from 80%, red when reached. */
export function dailyTone(sent: number, limit: number, accountNearLimit = false): 'normal' | 'warning' | 'danger' {
  if (sent >= limit) return 'danger';
  return accountNearLimit || sent >= limit * EMAIL_DAILY_WARNING_SHARE ? 'warning' : 'normal';
}

const nf = new Intl.NumberFormat('pt-BR');

/** Configurações › E-mails (owner): every e-mail the system sent for the office, with "Reenviar". */
export function EmailsTab() {
  const [status, setStatus] = useState<EmailStatus | ''>('');
  const [kind, setKind] = useState<EmailKind | ''>('');
  const [page, setPage] = useState(1);
  const query = useEmailLog({ status: status || undefined, kind: kind || undefined, page, pageSize: 50 }, true);
  const resend = useResendEmail();
  const data = query.data;
  const s = data?.summary;
  const tone = s ? dailyTone(s.sentToday, s.dailyLimit, s.accountNearLimit) : 'normal';
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  async function onResend(item: EmailLogEntry) {
    try {
      await resend.mutateAsync(item.id);
      toast.success('E-mail na fila para reenvio.');
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <Card className="grid grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="p-5">
          <p className="text-caption text-muted">Enviados hoje</p>
          <p className={cn('mt-1 text-title font-semibold tabular', tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-fg')}>
            {s ? `${nf.format(s.sentToday)} de ${nf.format(s.dailyLimit)}` : '—'}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
            <span
              className={cn('block h-full rounded-full', tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-primary')}
              style={{ width: `${s ? Math.min(100, (s.sentToday / s.dailyLimit) * 100) : 0}%` }}
            />
          </div>
        </div>
        <div className="p-5">
          <p className="text-caption text-muted">Falharam em 7 dias</p>
          <p className={cn('mt-1 text-title font-semibold tabular', s?.failedLast7Days ? 'text-danger' : 'text-fg')}>{s ? s.failedLast7Days : '—'}</p>
        </div>
        <div className="p-5">
          <p className="text-caption text-muted">Tentando de novo</p>
          <p className={cn('mt-1 text-title font-semibold tabular', s?.retrying ? 'text-warning' : 'text-fg')}>{s ? s.retrying : '—'}</p>
        </div>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-4">
          <Select
            aria-label="Situação"
            wrapperClassName="w-44"
            size_="sm"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as EmailStatus | '');
              setPage(1);
            }}
          >
            <option value="">Todas as situações</option>
            {EMAIL_STATUSES.filter((x) => x !== 'sending').map((x) => (
              <option key={x} value={x}>
                {EMAIL_STATUS_LABELS[x]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Tipo"
            wrapperClassName="w-48"
            size_="sm"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as EmailKind | '');
              setPage(1);
            }}
          >
            <option value="">Todos os tipos</option>
            {EMAIL_KINDS.map((x) => (
              <option key={x} value={x}>
                {EMAIL_KIND_LABELS[x]}
              </option>
            ))}
          </Select>
          {data ? <span className="ml-auto text-caption text-muted tabular">{nf.format(data.total)} e-mails</span> : null}
        </div>

        {query.isError && !data ? (
          <ErrorState className="m-4" error={query.error} onRetry={() => query.refetch()} />
        ) : !data ? (
          <SkeletonRows rows={6} className="p-4" />
        ) : data.items.length === 0 ? (
          <EmptyState className="m-4" title="Nenhum e-mail" />
        ) : (
          <ul className="divide-y divide-border">
            {data.items.map((item) => (
              <li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[9.5rem_minmax(0,1fr)_9rem_auto]">
                <span className="text-caption text-muted tabular md:order-none">{formatDateTime(item.createdAt)}</span>
                <span className="col-span-2 min-w-0 md:col-span-1">
                  <span className="block truncate text-body-sm font-medium text-fg">{item.subject}</span>
                  <span className="block truncate text-caption text-muted">
                    {EMAIL_KIND_LABELS[item.kind]} · {item.to}
                  </span>
                  {item.error && item.status !== 'sent' ? <span className="block truncate text-caption text-danger">{item.error}</span> : null}
                </span>
                <span className="flex flex-col items-start gap-0.5">
                  <Badge tone={STATUS_TONE[item.status]}>{EMAIL_STATUS_LABELS[item.status]}</Badge>
                  {item.status === 'retrying' && item.nextAttemptAt ? (
                    <span className="text-mini text-muted">nova tentativa {formatDateTime(item.nextAttemptAt)}</span>
                  ) : item.attempts > 1 ? (
                    <span className="text-mini text-muted">{item.attempts} tentativas</span>
                  ) : null}
                </span>
                <span className="justify-self-end">
                  {item.canResend ? (
                    <Button size="sm" variant="outline" loading={resend.isPending && resend.variables === item.id} onClick={() => void onResend(item)}>
                      <RotateCcw /> Reenviar
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}

        {data && pages > 1 ? (
          <div className="flex items-center justify-end gap-2 border-t border-border p-3">
            <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Anterior
            </Button>
            <span className="text-caption text-muted tabular">
              {page} de {pages}
            </span>
            <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Próxima
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
