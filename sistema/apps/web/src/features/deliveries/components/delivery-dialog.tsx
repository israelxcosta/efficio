// "Enviar ao cliente" / "Concluir com envio" (owner, 02/12/2026): choose the files and who receives; the
// server creates the 30-day link. E-mail: the server sends it. WhatsApp: opens wa.me with the message, or
// the client's group with the message copied (WhatsApp does not let a link fill a group's message).

import { useEffect, useState } from 'react';
import { Building2, Copy, ExternalLink, Mail, MessageCircle, UserRound, Users } from 'lucide-react';
import { toast } from 'sonner';
import { type DeliveryChannel, type DeliveryCreated, type DeliveryRecipient, type TaskDetail } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Modal } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ApiRequestError } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/datetime';
import { allowedUrl, WHATSAPP_HOSTS } from '@/lib/safe-url';
import { useCreateDelivery } from '../api';

export interface DeliveryDialogProps {
  task: TaskDetail;
  open: boolean;
  channel: DeliveryChannel;
  /** "Concluir com envio…": the task is concluded with the delivery. */
  conclude: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeliveryDialog({ task, open, channel: initialChannel, conclude, onOpenChange }: DeliveryDialogProps) {
  const create = useCreateDelivery(task.id);
  const [channel, setChannel] = useState<DeliveryChannel>(initialChannel);
  const [recipient, setRecipient] = useState<DeliveryRecipient>('company');
  const [selected, setSelected] = useState<string[]>(() => task.attachments.map((a) => a.id));
  const [created, setCreated] = useState<DeliveryCreated | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setChannel(initialChannel);
      setRecipient('company');
      setSelected(task.attachments.map((a) => a.id));
      setCreated(null);
      setError(null);
      create.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialChannel]);

  const toggle = (id: string, on: boolean) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));

  async function send() {
    setError(null);
    // Opened during the click (popup blockers): it receives the WhatsApp address once the link exists.
    const tab = channel === 'whatsapp' ? window.open('about:blank', '_blank') : null;
    try {
      const result = await create.mutateAsync({ channel, recipient, attachmentIds: selected, conclude });
      setCreated(result);
      if (channel === 'whatsapp') {
        if (recipient === 'group') await copyText(result.message);
        const target = allowedUrl(result.openUrl, WHATSAPP_HOSTS);
        if (tab && target) {
          tab.opener = null;
          tab.location.href = target;
        } else tab?.close();
        toast.success(recipient === 'group' ? 'Mensagem copiada: cole no grupo do WhatsApp.' : 'Link criado. Confira o envio no WhatsApp.');
      } else {
        toast.success(conclude ? 'Tarefa concluída e e-mail enviado.' : 'E-mail enviado.');
      }
    } catch (e) {
      tab?.close();
      setError(e instanceof ApiRequestError || e instanceof Error ? e.message : 'Não foi possível enviar.');
    }
  }

  if (created) {
    return (
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={created.delivery.channel === 'email' ? 'E-mail enviado' : 'Envio pelo WhatsApp'}
        description={`Para ${created.delivery.recipientName ?? created.delivery.to} · link válido até ${formatDateTime(created.delivery.expiresAt)}`}
        className="max-w-lg"
        footer={<Button onClick={() => onOpenChange(false)}>Fechar</Button>}
      >
        <div className="flex flex-col gap-4">
          <Field label="Link">
            <div className="flex gap-2">
              <Input readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} aria-label="Link do envio" />
              <Button
                variant="outline"
                onClick={async () => {
                  if (await copyText(created.url)) toast.success('Link copiado.');
                  else toast.error('Não foi possível copiar.');
                }}
              >
                <Copy /> Copiar
              </Button>
            </div>
          </Field>
          {created.delivery.channel === 'whatsapp' ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={async () => {
                  if (await copyText(created.message)) toast.success('Mensagem copiada.');
                  else toast.error('Não foi possível copiar.');
                }}
              >
                <Copy /> Copiar mensagem
              </Button>
              {allowedUrl(created.openUrl, WHATSAPP_HOSTS) ? (
                <Button variant="outline" asChild>
                  <a href={allowedUrl(created.openUrl, WHATSAPP_HOSTS)!} target="_blank" rel="noopener noreferrer">
                    <ExternalLink /> {created.delivery.recipient === 'group' ? 'Abrir o grupo' : 'Abrir o WhatsApp'}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>
    );
  }

  const recipients: { value: DeliveryRecipient; label: string; icon: React.ReactNode }[] = [
    { value: 'company', label: 'Empresa', icon: <Building2 /> },
    { value: 'responsible', label: 'Responsável', icon: <UserRound /> },
    ...(channel === 'whatsapp' ? [{ value: 'group' as const, label: 'Grupo', icon: <Users /> }] : []),
  ];

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={conclude ? (channel === 'email' ? 'Concluir com envio por e-mail' : 'Concluir com envio pelo WhatsApp') : 'Enviar ao cliente'}
      description={task.client?.name}
      className="max-w-lg"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={() => void send()} loading={create.isPending} disabled={selected.length === 0}>
            {channel === 'email' ? <Mail /> : <MessageCircle />} {conclude ? 'Concluir e enviar' : 'Enviar'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {conclude ? null : (
          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-fg">Meio</span>
            <SegmentedControl
              ariaLabel="Meio"
              fullWidth
              value={channel}
              onChange={(c: DeliveryChannel) => {
                setChannel(c);
                if (c === 'email' && recipient === 'group') setRecipient('company');
              }}
              options={[
                { value: 'email' as const, label: 'E-mail', icon: <Mail /> },
                { value: 'whatsapp' as const, label: 'WhatsApp', icon: <MessageCircle /> },
              ]}
            />
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-fg">Para</span>
          <SegmentedControl ariaLabel="Para" fullWidth value={recipient} onChange={(r: DeliveryRecipient) => setRecipient(r)} options={recipients} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-fg">Arquivos</span>
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
            {task.attachments.map((a) => (
              <li key={a.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                  <Checkbox checked={selected.includes(a.id)} onCheckedChange={(v) => toggle(a.id, v === true)} aria-label={a.fileName} />
                  <span className="truncate text-body-sm text-fg">{a.fileName}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
        {error ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
