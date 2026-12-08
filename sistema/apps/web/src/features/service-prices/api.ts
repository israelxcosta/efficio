import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ServicePricesResponse } from '@effinance/shared';
import { api } from '@/lib/api';

const KEY = ['service-prices'] as const;

/** "Tabela de serviços": each task category with its price (null = not charged). */
export function useServicePrices() {
  return useQuery({ queryKey: KEY, queryFn: () => api<ServicePricesResponse>('/service-prices'), staleTime: 60_000 });
}

/** Sets a category's price; 0 removes it. */
export function useSetServicePrice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ categoryId, amount }: { categoryId: string; amount: number }) =>
      api<ServicePricesResponse>(`/service-prices/${categoryId}`, { method: 'PUT', body: { amount } }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
}
