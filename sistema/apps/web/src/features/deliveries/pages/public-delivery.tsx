import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Download, FileText, LinkIcon } from 'lucide-react';
import { deliveryTokenSchema, type PublicDelivery } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiRequestError, apiDownload, saveBlob } from '@/lib/api';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { downloadPublicZip, usePublicDelivery } from '../api';

const INVALID = 'Link inválido ou expirado. Peça um novo envio ao escritório.';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-start justify-center bg-bg px-4 py-10 sm:items-center">
      <title>{title}</title>
      <meta name="robots" content="noindex, nofollow" />
      <div className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
        {children}
      </div>
    </main>
  );
}

function Unavailable({ message }: { message: string }) {
  return (
    <Shell title="Link indisponível">
      <div className="flex flex-col items-center gap-3 text-center">
        <span
          className="grid size-12 place-items-center rounded-full bg-surface-muted text-muted"
          aria-hidden
        >
          <LinkIcon className="size-5" />
        </span>
        <h1 className="text-title font-semibold text-fg">Não foi possível abrir o link</h1>
        <p className="text-body-sm text-muted">{message}</p>
      </div>
    </Shell>
  );
}

function Files({ token, data }: { token: string; data: PublicDelivery }) {
  const [busy, setBusy] = useState<string | null>(null);
  // "Baixar" in the e-mail opens this page with ?baixar=<file>: start that download once.
  const [params] = useSearchParams();
  const started = useRef(false);
  useEffect(() => {
    const wanted = params.get('baixar');
    const file = wanted ? data.files.find((f) => f.id === wanted) : undefined;
    if (!file || started.current) return;
    started.current = true;
    void download(file.id, file.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, data.files]);
  async function downloadAll() {
    setBusy('all');
    try {
      await downloadPublicZip(token, `${data.title}.zip`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(null);
    }
  }
  async function download(id: string, name: string) {
    setBusy(id);
    try {
      const file = await apiDownload(`/public/deliveries/${token}/files/${id}`, {}, name, {
        silent: true,
      });
      saveBlob(file.blob, file.fileName);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(null);
    }
  }
  return (
    <Shell title={`${data.title} · ${data.officeName}`}>
      <p className="text-caption font-semibold tracking-wide text-brand-text uppercase">
        {data.officeName}
      </p>
      <h1 className="mt-2 text-title font-semibold text-fg">{data.title}</h1>
      <p className="mt-1 text-body-sm text-muted">
        {data.clientName}
        {data.competence ? ` · ${data.competence}` : ''}
      </p>
      {data.files.length === 0 ? (
        <p className="mt-6 text-body-sm text-muted">
          Os arquivos deste envio não estão mais disponíveis.
        </p>
      ) : (
        <>
          <div className="mt-6 flex items-center justify-between gap-3">
            <h2 className="text-body-sm font-semibold text-fg">Arquivos</h2>
            {data.files.length > 1 ? (
              <Button
                size="sm"
                variant="outline"
                loading={busy === 'all'}
                onClick={() => void downloadAll()}
              >
                <Download /> Baixar tudo
              </Button>
            ) : null}
          </div>
          <ul className="mt-2 flex flex-col divide-y divide-border rounded-xl border border-border">
            {data.files.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-4 py-3">
                <FileText className="size-5 shrink-0 text-subtle" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm font-medium text-fg">{f.name}</p>
                  <p className="text-caption text-muted">{formatSize(f.sizeBytes)}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  loading={busy === f.id}
                  onClick={() => void download(f.id, f.name)}
                  aria-label={`Baixar ${f.name}`}
                >
                  <Download /> Baixar
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-5 text-caption text-muted">
        Disponível até {formatDateTime(data.expiresAt)}
      </p>
    </Shell>
  );
}

/** Public delivery page (`/d/:token`, `#/d/<token>` in the demo): the files sent by the office, no login. */
export default function PublicDeliveryPage() {
  const { token = '' } = useParams();
  const valid = deliveryTokenSchema.safeParse(token).success;
  const query = usePublicDelivery(token, valid);
  if (!valid) return <Unavailable message={INVALID} />;
  if (query.isError) {
    const status = query.error instanceof ApiRequestError ? query.error.status : 0;
    return (
      <Unavailable
        message={
          status === 404 ? query.error.message || INVALID : 'Tente de novo em alguns minutos.'
        }
      />
    );
  }
  if (!query.data) {
    return (
      <Shell title="Carregando…">
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      </Shell>
    );
  }
  return <Files token={token} data={query.data} />;
}
