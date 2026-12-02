import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

// The office's Google Drive (owner only; docs/api.md → "Google Drive do escritório").

export interface DriveStatus {
  available: boolean;
  connected: boolean;
  accountEmail: string | null;
  connectedAt: string | null;
  connectedByName: string | null;
  lastError: string | null;
  pending: number;
}

const KEY = ['drive', 'status'] as const;

export function useDriveStatus(enabled = true) {
  return useQuery({ queryKey: KEY, queryFn: () => api<DriveStatus>('/drive'), enabled });
}

export function useConnectDrive() {
  return useMutation({ mutationFn: () => api<{ url: string }>('/drive/google/connect', { method: 'POST' }) });
}

export function useDisconnectDrive() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => api<void>('/drive', { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}

export function useSyncDrive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ uploaded: number; failed: number }>('/drive/sync', { method: 'POST' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['tasks', 'detail'] });
    },
  });
}
