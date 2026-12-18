import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { boletoPdfFileName } from '@effinance/shared';
import type {
  BillingSettings,
  Client,
  ClientListResponse,
  Boleto,
  BoletoFileListResponse,
  BoletoStatus,
  BoletoListResponse,
  BoletoPreviewResponse,
  GenerateRemessaResponse,
  ImportRetornoResponse,
} from '@effinance/shared';
import type { billingSettingsInputSchema } from '@effinance/shared';
import type { z } from 'zod';
import { api, apiDownload, saveBlob } from '@/lib/api';
import { invalidateFinancialData } from '@/lib/query-keys';

// Boletos Bradesco em lote (CNAB 400): settings, preview, remessa, boletos and files. Filters go as
// `query`: the API client refuses a path with "?".

/** What PUT /boletos/settings takes once the schema parsed the form (company code padded, DV null or text). */
export type BillingSettingsBody = z.output<typeof billingSettingsInputSchema>;

const KEY = ['boletos'] as const;

export function useBillingSettings() {
  return useQuery({ queryKey: [...KEY, 'settings'], queryFn: () => api<BillingSettings>('/boletos/settings') });
}

export function useSaveBillingSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BillingSettingsBody) => api<BillingSettings>('/boletos/settings', { method: 'PUT', body: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export interface PreviewParams {
  from: string;
  to: string;
  /** Empty = every client. */
  clientIds: string[];
}

export function fetchBoletoPreview({ from, to, clientIds }: PreviewParams): Promise<BoletoPreviewResponse> {
  return api<BoletoPreviewResponse>('/boletos/preview', { query: { from, to, clientIds: clientIds.length ? clientIds.join(',') : undefined } });
}

/** Runs only once "Ver prévia" set the params. */
export function useBoletoPreview(params: PreviewParams | null) {
  return useQuery({
    queryKey: [...KEY, 'preview', params],
    queryFn: () => fetchBoletoPreview(params!),
    enabled: params !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

export interface BoletosQuery {
  status?: BoletoStatus;
  from?: string;
  to?: string;
  page: number;
}

export function useBoletos(query: BoletosQuery) {
  return useQuery({
    queryKey: [...KEY, 'list', query],
    queryFn: () => api<BoletoListResponse>('/boletos', { query: { ...query } }),
    placeholderData: keepPreviousData,
  });
}

export function useRequestCancel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Boleto>(`/boletos/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useBoletoFiles() {
  return useQuery({ queryKey: [...KEY, 'files'], queryFn: () => api<BoletoFileListResponse>('/boletos/files') });
}

/** The file as the server keeps it (.REM / .RET), handed to the browser as a download. */
export async function downloadBoletoFile(id: string, fallbackName: string): Promise<void> {
  const { blob, fileName } = await apiDownload(`/boletos/files/${id}/download`, {}, fallbackName);
  saveBlob(blob, fileName);
}

/** Boleto em PDF (empresa emite): one boleto, named RAZAOSOCIAL-COMPETENCIA-VALOR-VENCIMENTO.pdf (the server's name first). */
export async function downloadBoletoPdf(boleto: Pick<Boleto, 'id' | 'client' | 'competence' | 'amount' | 'dueDate'>): Promise<void> {
  const fallback = boletoPdfFileName({ payerName: boleto.client.name, competence: boleto.competence, amount: boleto.amount, dueDate: boleto.dueDate });
  const { blob, fileName } = await apiDownload(`/boletos/${boleto.id}/pdf`, {}, fallback);
  saveBlob(blob, fileName);
}

/** Every open boleto of a remessa: a ZIP with one PDF per boleto (each named like the single download). */
export async function downloadRemessaPdf(fileId: string, fileName: string): Promise<void> {
  const res = await apiDownload(`/boletos/files/${fileId}/pdf`, {}, `boletos-${fileName.replace(/\.[^.]+$/, '')}.zip`);
  saveBlob(res.blob, res.fileName);
}

/** The ".TST" homologation file (fictitious payers): nothing is saved on the server. */
export async function downloadTestFile(): Promise<void> {
  const { blob, fileName } = await apiDownload('/boletos/test-file', { method: 'POST' }, 'teste.TST');
  saveBlob(blob, fileName);
}

/** "Gerar remessa": creates the file and downloads it. The receivables get locked, so the money screens refresh. */
export function useGenerateRemessa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { from: string; to: string; clientIds: string[]; keys: string[] }) => {
      const result = await api<GenerateRemessaResponse>('/boletos/remessa', {
        method: 'POST',
        body: { from: input.from, to: input.to, keys: input.keys, ...(input.clientIds.length ? { clientIds: input.clientIds } : {}) },
      });
      await downloadBoletoFile(result.fileId, result.name);
      return result;
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: KEY }), invalidateFinancialData(qc)]),
  });
}

/** The bank refused the whole remessa: its boletos still `sent` are rejected and the receivables unlock. */
export function useRejectRemessa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ rejected: number }>(`/boletos/files/${id}/reject`, { method: 'POST' }),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: KEY }), invalidateFinancialData(qc)]),
  });
}

export function useImportRetorno() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; content: string }) => api<ImportRetornoResponse>('/boletos/retorno', { method: 'POST', body: input }),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: KEY }), invalidateFinancialData(qc)]),
  });
}

/** The companies of the picker: the server searches (name, trade name, CNPJ) as the person types. */
export async function fetchClientOptions(search: string): Promise<Client[]> {
  const res = await api<ClientListResponse>('/clients', { query: { status: 'active', pageSize: 30, search: search || undefined } });
  return res.items;
}
