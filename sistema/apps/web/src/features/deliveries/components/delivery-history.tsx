// "Envios" of a task (owner, 02/12/2026): each delivery to the client with who sent it, when, by which
// channel, to whom, until when the link works, and its protocol (every opening and download).

import { useState } from 'react';
import { Ban, Download, Eye, FileText, Mail, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import {
  DELIVERY_CHANNEL_LABELS,
  DELIVERY_RECIPIENT_LABELS,
  formatPhone,
  type DeliveryEventView,
  type DeliveryView,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { downloadDeliveryReceipt, useRevokeDelivery, useTaskDeliveries } from '../api';

const STATUS = {
  active: { label: 'Ativo', tone: 'success' },
  expired: { label: 'Expirado', tone: 'neutral' },
  revoked: { label: 'Revogado', tone: 'neutral' },
} as const;

const DEVICE = {
  mobile: 'celular',
  tablet: 'tablet',
  desktop: 'computador',
  unknown: null,
} as const;

/** The furthest step the client reached: sent, opened, or downloaded ("Baixado 2 de 3" when only part). */
export function reachedStep(d: Pick<DeliveryView, 'files' | 'events'>): string {
  const downloaded = new Set(
    d.events.filter((e) => e.kind === 'downloaded' && e.fileId).map((e) => e.fileId),
  );
  const got = d.files.filter((f) => downloaded.has(f.id)).length;
  if (got > 0) return got < d.files.length ? `Baixado ${got} de ${d.files.length}` : 'Baixado';
  if (downloaded.size > 0) return 'Baixado';
  return d.events.some((e) => e.kind === 'opened') ? 'Aberto' : 'Enviado';
}

/** "Baixou holerite.pdf · celular · iOS · Safari" */
export function eventLine(e: DeliveryEventView): string {
  const what =
    e.kind === 'opened' ? 'Abriu o link' : `Baixou ${e.fileName ?? 'um arquivo removido'}`;
  return [what, DEVICE[e.device], e.os, e.browser].filter(Boolean).join(' · ');
}

function Delivery({ taskId, d, readOnly }: { taskId: string; d: DeliveryView; readOnly: boolean }) {
  const revoke = useRevokeDelivery(taskId);
  const [confirming, setConfirming] = useState(false);
  const [all, setAll] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const events = all ? d.events : d.events.slice(0, 5);
  const status = STATUS[d.status];
  const step = reachedStep(d);
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {d.channel === 'email' ? (
          <Mail className="size-4 text-subtle" aria-hidden />
        ) : (
          <MessageCircle className="size-4 text-subtle" aria-hidden />
        )}
        <span className="text-body-sm font-semibold text-fg">
          {DELIVERY_CHANNEL_LABELS[d.channel]} · {DELIVERY_RECIPIENT_LABELS[d.recipient]}
        </span>
        <Badge tone={status.tone}>{status.label}</Badge>
        <Badge tone={step === 'Enviado' ? 'neutral' : 'success'}>{step}</Badge>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            loading={receipt}
            onClick={async () => {
              setReceipt(true);
              try {
                await downloadDeliveryReceipt(taskId, d.id);
              } catch (error) {
                toastError(error);
              } finally {
                setReceipt(false);
              }
            }}
          >
            <FileText /> Comprovante
          </Button>
          {d.status === 'active' && !readOnly ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              <Ban /> Revogar
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-caption text-muted">
        {d.recipientName ? `${d.recipientName} · ` : ''}
        {d.recipient === 'group'
          ? 'grupo do WhatsApp'
          : d.channel === 'whatsapp'
            ? formatPhone(d.to.replace(/^55/, ''))
            : d.to}
      </p>
      <p className="text-caption text-muted">
        Enviado em {formatDateTime(d.sentAt)} por {d.sentByName} ·{' '}
        {d.status === 'revoked' && d.revokedAt
          ? `revogado em ${formatDateTime(d.revokedAt)}`
          : `válido até ${formatDateTime(d.expiresAt)}`}
      </p>
      <p className="text-caption text-muted">
        {d.files.map((f) => f.name ?? 'arquivo removido').join(', ')}
      </p>
      {d.events.length === 0 ? (
        <p className="text-caption text-subtle">Ainda não aberto</p>
      ) : (
        <ul className="flex flex-col gap-1 border-l-2 border-border pl-3">
          {events.map((e, i) => (
            <li key={`${e.at}-${i}`} className="flex items-start gap-2 text-caption text-fg">
              {e.kind === 'opened' ? (
                <Eye className="mt-0.5 size-3.5 shrink-0 text-subtle" aria-hidden />
              ) : (
                <Download className="mt-0.5 size-3.5 shrink-0 text-subtle" aria-hidden />
              )}
              <span>
                <span className="tabular text-muted">{formatDateTime(e.at)}</span> · {eventLine(e)}
              </span>
            </li>
          ))}
          {d.events.length > 5 && !all ? (
            <li>
              <button
                type="button"
                className="text-caption font-semibold text-brand-text hover:underline"
                onClick={() => setAll(true)}
              >
                Ver os {d.events.length} registros
              </button>
            </li>
          ) : null}
        </ul>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Revogar o link?"
        description="O cliente não consegue mais abrir nem baixar os arquivos por este link."
        confirmLabel="Revogar"
        loading={revoke.isPending}
        onConfirm={async () => {
          try {
            await revoke.mutateAsync(d.id);
            setConfirming(false);
            toast.success('Link revogado.');
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </li>
  );
}

export function DeliveryHistory({ taskId, readOnly }: { taskId: string; readOnly: boolean }) {
  const query = useTaskDeliveries(taskId);
  if (!query.data?.length) return null;
  return (
    <section className="flex flex-col gap-1" aria-labelledby="task-deliveries">
      <h3 id="task-deliveries" className="text-body-sm font-semibold text-fg">
        Envios ao cliente
      </h3>
      <ul className="flex flex-col divide-y divide-border">
        {query.data.map((d) => (
          <Delivery key={d.id} taskId={taskId} d={d} readOnly={readOnly} />
        ))}
      </ul>
    </section>
  );
}
