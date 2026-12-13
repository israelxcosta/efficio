import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Download, FileUp } from 'lucide-react';
import { clientImportTemplateCsv, formatCNPJ, type ClientImportPreviewResponse } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { saveBlob } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { pluralize } from '@/lib/utils';
import { previewClientImport, useImportClients } from './api';

/** UTF-8 first; a file saved by Excel as "CSV (separado por vírgulas)" is Windows-1252. */
export async function readSpreadsheetText(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(bytes) : utf8;
}

export function downloadClientImportTemplate() {
  saveBlob(new Blob([clientImportTemplateCsv()], { type: 'text/csv;charset=utf-8' }), 'modelo-cadastro-clientes.csv');
}

/** Importar dados (por CNPJ, 13/12/2026): the template, the filled CSV, the preview of what changes, the import. */
export function ClientImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [content, setContent] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<ClientImportPreviewResponse | null>(null);
  const [reading, setReading] = useState(false);
  const save = useImportClients();

  useEffect(() => {
    if (open) return;
    setContent(null);
    setPreview(null);
    setFileName('');
  }, [open]);

  async function choose(file: File | undefined) {
    if (!file) return;
    if (!/\.(csv|txt)$/i.test(file.name)) {
      toast.error('Salve a planilha como CSV (no Excel: Arquivo › Salvar como › CSV)');
      return;
    }
    setReading(true);
    try {
      const text = await readSpreadsheetText(file);
      setPreview(await previewClientImport(text));
      setContent(text);
      setFileName(file.name);
    } catch (error) {
      toastError(error);
    } finally {
      setReading(false);
      if (input.current) input.current.value = '';
    }
  }

  async function apply() {
    if (!content) return;
    try {
      const result = await save.mutateAsync(content);
      toast.success(pluralize(result.updated, 'empresa atualizada', 'empresas atualizadas'));
      for (const f of result.failed) toast.error(`Linha ${f.line}: ${f.error}`);
      onClose();
    } catch (error) {
      toastError(error);
    }
  }

  const s = preview?.summary;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Importar dados dos clientes"
      className="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void apply()} loading={save.isPending} disabled={!s || s.ready === 0}>
            {s && s.ready > 0 ? `Importar ${pluralize(s.ready, 'empresa', 'empresas')}` : 'Importar'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={downloadClientImportTemplate}>
            <Download /> Baixar modelo
          </Button>
          <Button variant="outline" onClick={() => input.current?.click()} loading={reading}>
            <FileUp /> {fileName ? 'Trocar planilha' : 'Escolher planilha'}
          </Button>
          <input ref={input} type="file" accept=".csv,text/csv" className="hidden" aria-label="Planilha preenchida" onChange={(e) => void choose(e.target.files?.[0])} />
          {fileName ? <span className="text-body-sm text-muted">{fileName}</span> : null}
        </div>

        {preview && s ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Badge tone="success">Com mudanças: {s.ready}</Badge>
              <Badge tone="neutral">Sem mudanças: {s.unchanged}</Badge>
              <Badge tone="warning">Não cadastradas: {s.notFound}</Badge>
              <Badge tone="danger">Com erro: {s.withErrors}</Badge>
            </div>
            {preview.unknownHeaders.length ? <p className="text-mini font-medium text-warning">Colunas ignoradas: {preview.unknownHeaders.join(', ')}</p> : null}
            <ul className="scrollbar-thin flex max-h-[50vh] flex-col divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {preview.rows.map((r) => (
                <li key={r.line} className="flex flex-col gap-1 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="tabular text-mini text-subtle">Linha {r.line}</span>
                    <span className="min-w-0 flex-1 truncate text-body-sm font-semibold text-fg">
                      {r.client?.name ?? (r.cnpj.length === 14 ? formatCNPJ(r.cnpj) : r.cnpj || 'Sem CNPJ')}
                    </span>
                    {r.errors.length ? (
                      <Badge tone="danger">Com erro</Badge>
                    ) : !r.client ? (
                      <Badge tone="warning">Não cadastrada</Badge>
                    ) : r.changes.length === 0 ? (
                      <Badge tone="neutral">Sem mudanças</Badge>
                    ) : null}
                  </div>
                  {r.errors.map((e) => (
                    <p key={e} className="text-mini text-danger">
                      {e}
                    </p>
                  ))}
                  {r.client && !r.errors.length
                    ? r.changes.map((c) => (
                        <p key={c.column} className="text-mini text-muted">
                          <span className="font-medium text-fg">{c.column}:</span> {c.from ? `${c.from} → ` : ''}
                          <span className="text-fg">{c.to}</span>
                        </p>
                      ))
                    : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
