// Configurações → Integrações → Google Drive (owner, 02/12/2026): connect the office's Google account; each
// task attachment is then copied to EFFICIO CONTABILIDADE/<cliente>/<departamento>/<ano>/<mês>.

import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { CloudUpload, HardDrive, Unplug } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { allowedUrl, GOOGLE_CONSENT_HOSTS } from '@/lib/safe-url';
import { useConnectDrive, useDisconnectDrive, useDriveStatus, useSyncDrive } from './api';

export function DriveCard() {
  const status = useDriveStatus();
  const connect = useConnectDrive();
  const disconnect = useDisconnectDrive();
  const sync = useSyncDrive();
  const [confirming, setConfirming] = useState(false);
  const [params, setParams] = useSearchParams();

  // Back from Google's consent screen (?drive=ok|erro): one toast, then a clean address.
  useEffect(() => {
    const result = params.get('drive');
    if (!result) return;
    if (result === 'ok') toast.success('Google Drive conectado.');
    else toast.error('Não foi possível conectar o Google Drive. Tente de novo.');
    const next = new URLSearchParams(params);
    next.delete('drive');
    setParams(next, { replace: true });
  }, [params, setParams]);

  async function start() {
    try {
      const { url } = await connect.mutateAsync();
      const target = allowedUrl(url, GOOGLE_CONSENT_HOSTS);
      if (!target) throw new Error('Endereço de conexão inesperado. Tente de novo.');
      window.location.assign(target);
    } catch (error) {
      toastError(error);
    }
  }

  const s = status.data;
  return (
    <Card className="p-6">
      <CardHeader
        title="Google Drive"
        icon={<HardDrive />}
        action={s?.connected ? <Badge tone={s.lastError ? 'warning' : 'success'}>{s.lastError ? 'Com erro' : 'Conectado'}</Badge> : undefined}
      />
      <div className="mt-4">
        {!s ? (
          <Skeleton className="h-16 w-full" />
        ) : !s.available ? (
          <p className="text-body-sm text-muted">Indisponível: falta configurar o acesso ao Google no servidor.</p>
        ) : !s.connected ? (
          <Button onClick={() => void start()} loading={connect.isPending}>
            <HardDrive /> Conectar Google Drive
          </Button>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="text-body-sm">
              <p className="font-semibold text-fg">{s.accountEmail ?? 'Conta Google'}</p>
              <p className="text-caption text-muted">
                Conectado em {s.connectedAt ? formatDateTime(s.connectedAt) : '—'}
                {s.connectedByName ? ` por ${s.connectedByName}` : ''}
                {s.pending ? ` · ${s.pending} ${s.pending === 1 ? 'anexo pendente' : 'anexos pendentes'}` : ''}
              </p>
              {s.lastError ? (
                <p role="alert" className="mt-1 text-caption font-medium text-danger">
                  {s.lastError}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {s.pending ? (
                <Button
                  variant="outline"
                  loading={sync.isPending}
                  onClick={async () => {
                    try {
                      const r = await sync.mutateAsync();
                      if (r.failed) toast.error(`${r.uploaded} enviados, ${r.failed} com erro.`);
                      else toast.success(`${r.uploaded} ${r.uploaded === 1 ? 'anexo enviado' : 'anexos enviados'} ao Drive.`);
                    } catch (error) {
                      toastError(error);
                    }
                  }}
                >
                  <CloudUpload /> Enviar pendentes
                </Button>
              ) : null}
              {s.lastError?.includes('Conecte de novo') ? (
                <Button variant="outline" onClick={() => void start()} loading={connect.isPending}>
                  <HardDrive /> Conectar de novo
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => setConfirming(true)}>
                <Unplug /> Desconectar
              </Button>
            </div>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Desconectar o Google Drive?"
        description="Os novos anexos deixam de ser copiados. O que já está no Drive continua lá."
        confirmLabel="Desconectar"
        loading={disconnect.isPending}
        onConfirm={async () => {
          try {
            await disconnect.mutateAsync();
            setConfirming(false);
            toast.success('Google Drive desconectado.');
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </Card>
  );
}
