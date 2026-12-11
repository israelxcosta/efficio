// Configurações › E-mails showed "Endereço inválido" (11/12/2026): the filters went inside the path and the
// API client refuses a path with "?". They go as `query` now, like every other screen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEmailLog } from './api';

describe('registro de e-mails', () => {
  const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('busca com os filtros na query, sem "Endereço inválido"', async () => {
    const body = { summary: { sentToday: 0, accountNearLimit: false, dailyLimit: 500, failedLast7Days: 0, retrying: 0 }, items: [], total: 0, page: 1, pageSize: 50 };
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expect(fetchEmailLog({ page: 1, pageSize: 50, status: 'failed' })).resolves.toEqual(body);
    const url = new URL(fetchMock.mock.calls[0]![0], 'https://efficio.test');
    expect(url.pathname).toBe('/api/workspaces/current/email-log');
    expect(Object.fromEntries(url.searchParams)).toEqual({ page: '1', pageSize: '50', status: 'failed' });
  });
});
