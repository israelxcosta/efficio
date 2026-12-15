import { useRef, useState } from 'react';
import { Download, FileUp, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import type { BoletoFile, ImportRetornoResponse } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { SkeletonRows } from '@/components/ui/skeleton';
import { WriteGate } from '@/features/auth/permissions';
import { formatDateTime } from '@/lib/datetime';
import { toastError } from '@/lib/notify';
import { downloadBoletoFile, useBoletoFiles, useImportRetorno } from '../api';
import { fileSummaryText } from '../logic';

const KIND_LABELS: Record<BoletoFile['kind'], string> = { remessa: 'Remessa', retorno: 'Retorno' };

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
      const content = await file.text();
      const result = await importer.mutateAsync({ name: file.name, content });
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
                  <th className="w-28 py-2.5 pr-4" />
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
                      <DownloadButton file={f} />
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
