import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  Client,
  ClientFee,
  ClientFeeInput,
  ClientFeesResponse,
  ClientDocument,
  ClientDocumentsInput,
  ClientImportPreviewResponse,
  ClientImportResult,
  ClientInactivationInput,
  ClientInput,
  ClientListResponse,
  ClientRegistrationInput,
  ClientStatus,
  CnpjLookupResult,
  TaxRegime,
} from '@effinance/shared';
import { api } from '@/lib/api';
import { isUuid } from '@/lib/safe-url';
import { qk } from '@/lib/query-keys';

export type ClientListParams = {
  search?: string;
  status?: ClientStatus | 'all';
  taxRegime?: TaxRegime;
  page?: number;
  pageSize?: number;
};

export function useClients(params: ClientListParams = {}, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: qk.clients(params),
    queryFn: () => api<ClientListResponse>('/clients', { query: params }),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

export function useClient(id: string | null | undefined) {
  return useQuery({
    queryKey: qk.client(id ?? ''),
    queryFn: () => api<Client>(`/clients/${id}`),
    enabled: isUuid(id), // the id may come from the URL (audit 30/11/2026, W2b)
  });
}

/** Clients appear in the pickers (contacts) and in the receivables: refresh both. */
function invalidateClients(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['clients'] }),
    qc.invalidateQueries({ queryKey: ['contacts'] }),
    // Documents with expiry date (phase 3): the strip, the bell and the deadlines sheet.
    qc.invalidateQueries({ queryKey: ['deadlines'] }),
  ]);
}

export function useSaveClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: ClientInput }) =>
      id
        ? api<Client>(`/clients/${id}`, { method: 'PUT', body: input })
        : api<Client>('/clients', { method: 'POST', body: input }),
    // The variables may carry a typed access (`{ action: 'set', value }`): gone from the mutation
    // cache as soon as the form lets go of it (spec §13.8: accesses never linger in the page).
    gcTime: 0,
    onSuccess: () => invalidateClients(qc),
  });
}

/** Registration and fiscal data only (`clients` permission): `PATCH /clients/:id/registration`. */
export function useSaveClientRegistration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ClientRegistrationInput }) =>
      api<Client>(`/clients/${id}/registration`, { method: 'PATCH', body: input }),
    onSuccess: () => invalidateClients(qc),
  });
}

/** Documents and certificates (`clients` permission): the full list replaces the stored one. */
export function useSaveClientDocuments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ClientDocumentsInput }) =>
      api<ClientDocument[]>(`/clients/${id}/documents`, { method: 'PUT', body: input }),
    onSuccess: () => invalidateClients(qc),
  });
}

export function useDeleteClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/clients/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateClients(qc),
  });
}

export function useInactivateClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ClientInactivationInput }) =>
      api<Client>(`/clients/${id}/inactivate`, { method: 'POST', body: input }),
    onSuccess: () => invalidateClients(qc),
  });
}

export function useReactivateClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<Client>(`/clients/${id}/reactivate`, { method: 'POST', body: {} }),
    onSuccess: () => invalidateClients(qc),
  });
}

export function useClientFees(id: string | null | undefined) {
  return useQuery({
    queryKey: qk.clientFees(id ?? ''),
    queryFn: () => api<ClientFeesResponse>(`/clients/${id}/fees`),
    enabled: isUuid(id), // the id may come from the URL (audit 30/11/2026, W2b)
  });
}

/** Creates the next period, updates one (feeId) or removes the latest (input null). */
export function useSaveFee() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      clientId,
      feeId,
      input,
    }: {
      clientId: string;
      feeId?: string;
      input: ClientFeeInput | null;
    }): Promise<ClientFee | void> =>
      input === null
        ? api<void>(`/clients/${clientId}/fees/${feeId}`, { method: 'DELETE' })
        : feeId
          ? api<ClientFee>(`/clients/${clientId}/fees/${feeId}`, { method: 'PUT', body: input })
          : api<ClientFee>(`/clients/${clientId}/fees`, { method: 'POST', body: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['clients'] }),
  });
}

/** Company data from the Receita Federal (CNPJ digits). */
export function useCnpjLookup() {
  return useMutation({
    mutationFn: (cnpj: string) => api<CnpjLookupResult>(`/cnpj/${cnpj}`),
  });
}

/** Client import by CNPJ (13/12/2026): the preview changes nothing; the import applies the lines without errors. */
export function previewClientImport(content: string) {
  return api<ClientImportPreviewResponse>('/clients/import/preview', { method: 'POST', body: { content } });
}

export function useImportClients() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (content: string) => api<ClientImportResult>('/clients/import', { method: 'POST', body: { content } }),
    onSuccess: () => invalidateClients(qc),
  });
}
