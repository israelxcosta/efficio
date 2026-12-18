import { useRef, useState } from 'react';
import { Ban, Download, Ellipsis, FileDown, FileUp, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import type { BoletoFile, ImportRetornoResponse } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { SkeletonRows } from '@/components/ui/skeleton';
import { WriteGate } from '@/features/auth/permissions';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { downloadBoletoFile, downloadRemessaPdf, useBoletoFiles, useImportRetorno, useRejectRemessa } from '../api';
import { fileSummaryText } from '../logic';

const KIND_LABELS: Record<BoletoFile['kind'], string> = { remessa: 'Remessa', retorno: 'Retorno' };

/** The API takes up to 2 000 000 characters (one byte each in windows-1252). */
const MAX_RETORNO_BYTES = 2_000_000;
const RETORNO_NAME = /\.ret$/i;

/**
 * Reads the .RET picked in the browser (audit 15/12/2026, W1): checked before it is read (size, extension),
 * then decoded as windows-1252 — CNAB is fixed width, one byte per position, and a UTF-8 decode would shift
 * columns. Returns an error message instead of the content when the file is refused.
 */
export async function readRetornoFile(file: File): Promise<{ content: string } | { error: string }> {
  if (!RETORNO_NAME.test(file.name)) return { error: 'Envie o arquivo de retorno .RET do Bradesco' };
  if (file.size > MAX_RETORNO_BYTES) return { error: 'Arquivo maior que 2 MB: não é um retorno de cobrança' };
  const bytes = await file.arrayBuffer();
  return { content: new TextDecoder('windows-1252').decode(bytes) };
}

/** The toast line of an import: only the counts that are not zero. */
export function retornoToast(r: ImportRetornoResponse): string {
  const parts: [number, string][] = [
    [r.registered, 'registrados'],
    [r.paid, 'pagos'],
    [r.divergent, 'com diferença'],
    [r.rejected.length, 'rejeitados'],
    [r.canceled, 'baixados'],
    [r.cancelRejected, 'baixas recusadas'],
    [r.unknown, 'desconhecidos'],
  ];
  const text = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return text.length ? text.join(' · ') : 'Nenhuma ocorrência';
}

function DownloadButton({ file }: { file: BoletoFile }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      await downloadBoletoFile(file.id, file.name);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="outline" size="sm" onClick={download} loading={busy} aria-label={`Baixar ${file.name}`}>
      <Download /> Baixar
    </Button>
  );
}

function PdfButton({ file }: { file: BoletoFile }) {
  const [busy, setBusy] = useState(false);
  if (file.kind !== 'remessa') return null;
  async function download() {
    setBusy(true);
    try {
      await downloadRemessaPdf(file.id, file.name);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="outline" size="sm" onClick={download} loading={busy} aria-label={`Boletos de ${file.name} em PDF`}>
      <FileDown /> PDF
    </Button>
  );
}

function RejectMenu({ file }: { file: BoletoFile }) {
  const [open, setOpen] = useState(false);
  const reject = useRejectRemessa();
  if (file.kind !== 'remessa') return null;
  // Refusing frees receivables the bank may have registered: the owner only (`office`), like the API. The
  // gate's direct child is the trigger, so a blocked subscription disables it (audit 15/12/2026, W2).
  return (
    <>
      <DropdownMenu>
        <WriteGate scope="finance" permission="office">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`Ações de ${file.name}`}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
        </WriteGate>
        <DropdownMenuContent>
          <DropdownMenuItem icon={<Ban />} onSelect={() => setOpen(true)}>
            Marcar como recusada
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Marcar ${file.name} como recusada pelo banco?`}
        confirmLabel="Marcar como recusada"
        loading={reject.isPending}
        onConfirm={async () => {
          try {
            const { rejected } = await reject.mutateAsync(file.id);
            toast.success(rejected === 1 ? '1 boleto rejeitado' : `${rejected} boletos rejeitados`);
            setOpen(false);
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </>
  );
}

/** Boletos › Arquivos: the remessas and retornos, and "Importar retorno". */
export function FilesTab() {
  const files = useBoletoFiles();
  const importer = useImportRetorno();
  const input = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<ImportRetornoResponse['rejected']>([]);

  async function onPick(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    try {
      const read = await readRetornoFile(file);
      if ('error' in read) {
        toast.error(read.error);
        return;
      }
      const result = await importer.mutateAsync({ name: file.name, content: read.content });
      setRejected(result.rejected);
      toast.success(retornoToast(result));
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <WriteGate scope="finance">
          <Button onClick={() => input.current?.click()} loading={importer.isPending}>
            <FileUp /> Importar retorno
          </Button>
        </WriteGate>
        <input ref={input} type="file" accept=".ret,.RET" className="hidden" aria-label="Arquivo de retorno" onChange={(e) => void onPick(e.target.files?.[0])} />
      </div>

      {rejected.length ? (
        <Card className="overflow-hidden">
          <table className="w-full text-body-sm">
            <thead>
              <tr className="border-b border-border text-left text-mini font-semibold text-muted">
                <th className="py-2.5 pl-4">Nosso número</th>
                <th className="px-3 py-2.5">Cliente</th>
                <th className="py-2.5 pr-4 pl-3">Motivos</th>
              </tr>
            </thead>
            <tbody>
              {rejected.map((r, i) => (
                <tr key={`${i}-${r.nossoNumero}`} className="border-b border-border/60 last:border-0">
                  <td className="tabular py-3 pl-4 whitespace-nowrap">{r.nossoNumero}</td>
                  <td className="px-3 py-3 font-medium text-fg">{r.client}</td>
                  <td className="py-3 pr-4 pl-3 text-danger">{r.reasons.join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {files.isPending ? (
        <Card>
          <SkeletonRows rows={5} className="p-4" />
        </Card>
      ) : files.isError ? (
        <ErrorState error={files.error} onRetry={() => files.refetch()} />
      ) : files.data.items.length === 0 ? (
        <EmptyState icon={<FolderOpen />} title="Nenhum arquivo" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-body-sm">
              <thead>
                <tr className="border-b border-border text-left text-mini font-semibold text-muted">
                  <th className="py-2.5 pl-4">Nome</th>
                  <th className="px-3 py-2.5">Data</th>
                  <th className="px-3 py-2.5">Quem</th>
                  <th className="px-3 py-2.5">Resumo</th>
                  <th className="w-36 py-2.5 pr-4" />
                </tr>
              </thead>
              <tbody>
                {files.data.items.map((f) => (
                  <tr key={f.id} className="border-b border-border/60 last:border-0">
                    <td className="py-3 pl-4">
                      <div className="flex items-center gap-2">
                        <span className="tabular font-medium text-fg">{f.name}</span>
                        <Badge tone={f.kind === 'remessa' ? 'brand' : 'neutral'}>{KIND_LABELS[f.kind]}</Badge>
                      </div>
                    </td>
                    <td className="tabular px-3 py-3 whitespace-nowrap">{formatDateTime(f.createdAt)}</td>
                    <td className="px-3 py-3">{f.createdByName ?? '—'}</td>
                    <td className="px-3 py-3 text-muted">{fileSummaryText(f) || '—'}</td>
                    <td className="py-2 pr-4 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <PdfButton file={f} />
                        <DownloadButton file={f} />
                        <RejectMenu file={f} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
