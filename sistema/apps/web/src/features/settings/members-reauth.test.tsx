// Membros (audit 15/12/2026, H2): inviting, resending an invite and changing a member's role or permissions
// now ask for the password when the session is old (422 `reauth_required`). The screen's mutations go
// through the API client, which opens "Confirme que é você" (ReauthDialog) and replays the request once
// — the same flow as the data export. Cancelling surfaces the API's message.
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REAUTH_REQUIRED_MESSAGE } from '@effinance/shared';
import { errorMessage, onReauthRequired, setBearerToken } from '@/lib/api';
import { useCreateInvite, useResendInvite, useSaveMemberPermissions, useUpdateMemberRole } from '@/features/workspaces/api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const REAUTH = { error: 'reauth_required', message: REAUTH_REQUIRED_MESSAGE, details: { reauthRequired: true, mfa: false } };

type Hooks = {
  create: ReturnType<typeof useCreateInvite>;
  resend: ReturnType<typeof useResendInvite>;
  role: ReturnType<typeof useUpdateMemberRole>;
  permissions: ReturnType<typeof useSaveMemberPermissions>;
};

/** The screen's mutation hooks, taken from one render (the mutations run outside React). */
function membersHooks(): Hooks {
  let hooks: Hooks | null = null;
  function Probe() {
    hooks = { create: useCreateInvite(), resend: useResendInvite(), role: useUpdateMemberRole(), permissions: useSaveMemberPermissions() };
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Probe />
    </QueryClientProvider>,
  );
  return hooks!;
}

describe('Membros: reautenticação ao conceder acesso', () => {
  const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setBearerToken(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    onReauthRequired(null);
  });

  const cases: [string, (h: Hooks) => Promise<unknown>, string, string][] = [
    ['convidar', (h) => h.create.mutateAsync({ name: 'Bruno', email: 'bruno@x.com', role: 'editor', overrides: {}, dailyDigest: true }), 'POST', '/api/workspaces/current/invites'],
    ['reenviar convite', (h) => h.resend.mutateAsync('inv-1'), 'POST', '/api/workspaces/current/invites/inv-1/resend'],
    ['trocar papel', (h) => h.role.mutateAsync({ userId: 'u-2', role: 'viewer' }), 'PATCH', '/api/workspaces/current/members/u-2'],
    ['trocar permissões', (h) => h.permissions.mutateAsync({ userId: 'u-2', input: { overrides: { finance: false } } }), 'PUT', '/api/workspaces/current/members/u-2/permissions'],
  ];

  it.each(cases)('%s: o 422 abre a confirmação de senha e o pedido é refeito igual', async (_label, run, method, url) => {
    let confirmed = false;
    fetchMock.mockImplementation(async () => (confirmed ? json(200, { id: 'x', userId: 'u-2', role: 'viewer', overrides: {} }) : json(422, REAUTH)));
    const ask = vi.fn(async () => {
      confirmed = true;
      return true;
    });
    onReauthRequired(ask);
    await expect(run(membersHooks())).resolves.toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
    const calls = fetchMock.mock.calls.filter(([u]) => u === url);
    expect(calls).toHaveLength(2);
    expect(calls.map(([, init]) => init.method)).toEqual([method, method]);
    expect(calls[1]![1].body).toBe(calls[0]![1].body);
  });

  it.each(cases)('%s: cancelar a confirmação mostra a mensagem da API e não refaz o pedido', async (_label, run, _method, url) => {
    fetchMock.mockImplementation(async () => json(422, REAUTH));
    onReauthRequired(async () => false);
    const error = await run(membersHooks()).catch((e: unknown) => e);
    expect(errorMessage(error)).toBe(REAUTH_REQUIRED_MESSAGE);
    expect(fetchMock.mock.calls.filter(([u]) => u === url)).toHaveLength(1);
  });
});
