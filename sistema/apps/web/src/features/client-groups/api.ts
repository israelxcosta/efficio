import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ClientGroup, ClientGroupInput, ClientGroupListResponse } from '@effinance/shared';
import { api } from '@/lib/api';

// Groups of companies (owner, 14/12/2026): every member reads; `registry` writes. A change reaches the
// recurring tasks (which clients they apply to) and the registry report.

const KEY = ['client-groups'] as const;

function invalidate(qc: QueryClient) {
  return Promise.all([KEY, ['tasks']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export function useClientGroups(options: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: KEY, queryFn: () => api<ClientGroupListResponse>('/client-groups'), enabled: options.enabled ?? true });
}

export function useSaveClientGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: ClientGroupInput }) =>
      id ? api<ClientGroup>(`/client-groups/${id}`, { method: 'PUT', body: input }) : api<ClientGroup>('/client-groups', { method: 'POST', body: input }),
    onSuccess: () => void invalidate(qc),
  });
}

export function useDeleteClientGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/client-groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => void invalidate(qc),
  });
}
