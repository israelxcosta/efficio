import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DeliveryCreated,
  DeliveryInput,
  DeliveryTemplatesInput,
  DeliveryTemplatesResponse,
  DeliveryView,
  PublicDelivery,
} from '@effinance/shared';
import { api, apiDownload, saveBlob } from '@/lib/api';
import { qk } from '@/lib/query-keys';

// Deliveries to clients (docs/api.md → "Entregas ao cliente"): the office's templates, the deliveries of a
// task (send, history, revoke) and the public page the client opens.

export function useDeliveryTemplates(enabled = true) {
  return useQuery({
    queryKey: qk.deliveryTemplates,
    queryFn: () => api<DeliveryTemplatesResponse>('/deliveries/templates'),
    enabled,
  });
}

export function useSaveDeliveryTemplates() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DeliveryTemplatesInput) =>
      api<DeliveryTemplatesResponse>('/deliveries/templates', { method: 'PUT', body: input }),
    onSuccess: (data) => qc.setQueryData(qk.deliveryTemplates, data),
  });
}

export function useTaskDeliveries(taskId: string, enabled = true) {
  return useQuery({
    queryKey: qk.taskDeliveries(taskId),
    queryFn: () => api<DeliveryView[]>(`/tasks/${taskId}/deliveries`),
    enabled,
  });
}

export function useCreateDelivery(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DeliveryInput) =>
      api<DeliveryCreated>(`/tasks/${taskId}/deliveries`, { method: 'POST', body: input }),
    onSuccess: async (_data, input) => {
      await qc.invalidateQueries({ queryKey: qk.taskDeliveries(taskId) });
      // "Concluir com envio" changed the task: every list and the detail show it.
      if (input.conclude) await qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useRevokeDelivery(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (deliveryId: string) =>
      api<void>(`/tasks/${taskId}/deliveries/${deliveryId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.taskDeliveries(taskId) }),
  });
}

export function usePublicDelivery(token: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.publicDelivery(token),
    queryFn: () => api<PublicDelivery>(`/public/deliveries/${token}`),
    enabled,
    staleTime: Infinity,
    retry: false,
  });
}

/** Comprovante de entrega em PDF (the server names it Comprovante-CLIENTE-AAAA-MM-DD.pdf). */
export async function downloadDeliveryReceipt(taskId: string, deliveryId: string): Promise<void> {
  const { blob, fileName } = await apiDownload(
    `/tasks/${taskId}/deliveries/${deliveryId}/receipt`,
    {},
    'comprovante.pdf',
  );
  saveBlob(blob, fileName);
}

/** "Baixar tudo" of the public page: every file of the delivery in one zip. */
export async function downloadPublicZip(token: string, fallbackName: string): Promise<void> {
  const { blob, fileName } = await apiDownload(
    `/public/deliveries/${token}/zip`,
    {},
    fallbackName,
    { silent: true },
  );
  saveBlob(blob, fileName);
}
