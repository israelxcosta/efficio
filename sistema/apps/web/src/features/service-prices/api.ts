import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ServiceAdjustmentInput, ServiceAdjustmentResponse, ServicePriceInput, ServicePricesResponse } from '@effinance/shared';
import { api } from '@/lib/api';

const KEY = ['service-prices'] as const;

/** "Tabela de serviços": each task category with its price periods (vigências). */
export function useServicePrices() {
  return useQuery({ queryKey: KEY, queryFn: () => api<ServicePricesResponse>('/service-prices'), staleTime: 60_000 });
}

/** A new period (no `periodId`) or the edit of one. */
export function useSaveServicePrice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ categoryId, periodId, input }: { categoryId: string; periodId?: string; input: ServicePriceInput }) =>
      periodId
        ? api<ServicePricesResponse>(`/service-prices/${categoryId}/periods/${periodId}`, { method: 'PATCH', body: input })
        : api<ServicePricesResponse>(`/service-prices/${categoryId}/periods`, { method: 'POST', body: input }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
}

/** Removes the most recent period of a category. */
export function useDeleteServicePrice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ categoryId, periodId }: { categoryId: string; periodId: string }) =>
      api<ServicePricesResponse>(`/service-prices/${categoryId}/periods/${periodId}`, { method: 'DELETE' }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
}

/** The yearly adjustment: `apply: false` previews. */
export function useAdjustServicePrices() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ServiceAdjustmentInput) => api<ServiceAdjustmentResponse>('/service-prices/adjust', { method: 'POST', body: input }),
    onSuccess: (data) => {
      if (data.applied) void qc.invalidateQueries({ queryKey: KEY });
    },
  });
}
