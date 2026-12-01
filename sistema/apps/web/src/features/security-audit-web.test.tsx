// Front-end security audit (security-react-web, 2026-11-30). Complements web-security-audit.test.tsx
// and phase23-security.test.tsx (not repeated here). Tests named "CORRIGIDO" were findings (fixed on
// 01/12/2026) and now guard against regressions; the others guard what was already right.
//
//   cd apps/web && npx vitest run src/features/security-audit-web.test.tsx
//   # optional, against a production build:
//   SEC_WEB_DIST=/caminho/do/dist npx vitest run src/features/security-audit-web.test.tsx
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, matchPath } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOnboardingDocument, type PublicOnboardingResponse } from '@effinance/shared';
import { contentSecurityPolicy, inlineScriptHashes } from '@/lib/csp';
import { csvCell, toCsv } from '@/lib/csv';
import { DEMO_LOGIN } from '@/lib/demo';
import { qk } from '@/lib/query-keys';
import { resolveCheckoutUrl, safeInternalPath } from '@/lib/safe-url';
import { useInvoice } from './cards/api';
import { useClient, useClientFees } from './clients/api';
import { readLayout, layoutStorageKey } from './dashboard/layout/layout-store';
import { mailtoUrl } from './onboarding/onboarding-logic';
import PublicOnboardingPage from './onboarding/pages/public-onboarding';
import { HOME_BOARD, HOME_BOARD_NO_FEES } from './tasks/home-board';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const WEB = fileURLToPath(new URL('../..', import.meta.url));
const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const ID = '44444444-4444-4444-8444-444444444444';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// ---------------------------------------------------------------------------------------------
// Static scan of the production sources (src/**, without tests and the in-browser demo API)
// ---------------------------------------------------------------------------------------------

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Code without comments (`//` after a URL scheme or inside a string literal is kept). */
function code(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const sources = walk(SRC)
  .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.includes('/demo/') && !p.endsWith('test-fixtures.ts'))
  .map((path) => ({ path: relative(SRC, path), text: code(path) }));

describe('static scan: DOM sinks, links that open tabs, browser storage', () => {
  it('sources were found (the scan is not vacuous)', () => {
    expect(sources.length).toBeGreaterThan(300);
  });

  it('no raw HTML or code execution sinks anywhere in the app', () => {
    const sinks = /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\s*\(|\bsrcDoc\b|setTimeout\(\s*['"`]|['"`]javascript:/;
    expect(sources.filter((s) => sinks.test(s.text)).map((s) => s.path)).toEqual([]);
  });

  it('every target="_blank" carries rel="noopener noreferrer"; window.open drops the opener', () => {
    const bad: string[] = [];
    for (const s of sources) {
      for (const m of s.text.matchAll(/target=["{]['"]?_blank/g)) {
        const start = s.text.lastIndexOf('<', m.index);
        const end = s.text.indexOf('>', m.index);
        if (!/rel=["{]['"]?noopener noreferrer/.test(s.text.slice(start, end))) bad.push(`${s.path}@${m.index}`);
      }
      for (const m of s.text.matchAll(/window\.open\(([^;\n]*)/g)) {
        if (!m[1]!.includes('noopener') && !/\.opener\s*=\s*null/.test(s.text)) bad.push(`${s.path}: window.open(${m[1]})`);
      }
    }
    expect(bad).toEqual([]);
  });

  // The session is httpOnly cookies + an in-memory bearer token. Storage keeps only screen
  // preferences; a new file using it must be reviewed (add it here after checking what it keeps).
  const STORAGE_FILES = [
    'components/layout/area-memory.ts', // last page per area (validated paths), cleared on logout
    'features/billing/subscription-banner.tsx', // "trial banner closed"
    'features/dashboard/layout/layout-store.ts', // size/cell/visibility of the cards
    'features/reports/components/collection-message-dialog.tsx', // 'due' | 'previous'
    'features/site/components/site-header.tsx', // announce bar closed
    'features/tasks/components/task-group.tsx', // collapsed group buckets
    'features/tasks/pages/home.tsx', // "Primeiros passos" hidden
    'features/tasks/url-state.ts', // list view and department id
    'lib/active-month.ts',
    'lib/list-density.ts',
    'lib/theme.tsx',
  ];

  it('only reviewed files touch localStorage/sessionStorage, and none stores credentials or personal data', () => {
    const users = sources.filter((s) => /\b(localStorage|sessionStorage)\b/.test(s.text));
    expect(users.map((s) => s.path).filter((p) => !STORAGE_FILES.includes(p))).toEqual([]);
    const sensitive = /token|jwt|bearer|refresh|password|senha|secret|segredo|cpf|mfa|otp|recovery|recupera|cookie/i;
    for (const s of users) {
      for (const line of s.text.split('\n').filter((l) => /\.setItem\(/.test(l))) expect(line, s.path).not.toMatch(sensitive);
    }
    // The API client and the auth screens never persist anything.
    expect(sources.filter((s) => (s.path === 'lib/api.ts' || s.path.startsWith('features/auth/')) && /Storage\b/.test(s.text)).map((s) => s.path)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// CSP: the header the server sends keeps scripts strict (no 'unsafe-inline'/'unsafe-eval')
// ---------------------------------------------------------------------------------------------

describe('CSP of the production build and of the Caddy header (deploy/csp-header.mjs)', () => {
  const indexHtml = readFileSync(join(WEB, 'index.html'), 'utf8');

  it('index.html has no inline event handlers or javascript: URLs (only the hashed theme script)', () => {
    expect(indexHtml).not.toMatch(/\son[a-z]+\s*=/i);
    expect(indexHtml).not.toMatch(/javascript:/i);
    expect(indexHtml.match(/<script\b(?![^>]*\bsrc=)/g)).toHaveLength(1);
  });

  it('the header generated from the built <meta> stays strict and adds the header-only directives', async () => {
    // Same injection as the cspMeta() plugin of vite.config.ts.
    const policy = contentSecurityPolicy({ scriptHashes: await inlineScriptHashes(indexHtml) });
    const built = indexHtml.replace(/<meta charset="UTF-8" \/>/i, (tag) => `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    const dir = mkdtempSync(join(tmpdir(), 'sec-web-csp-'));
    writeFileSync(join(dir, 'index.html'), built);
    execFileSync(process.execPath, [join(REPO, 'deploy/csp-header.mjs'), join(dir, 'index.html'), join(dir, 'csp.caddy')], { stdio: 'pipe' });
    const header = readFileSync(join(dir, 'csp.caddy'), 'utf8');
    const value = header.match(/^header Content-Security-Policy "(.+)"\n$/)![1]!;
    const d = new Map(value.split(';').map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k!, v]));
    const script = d.get('script-src')!;
    expect(script[0]).toBe("'self'");
    expect(script.slice(1).every((s) => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(s))).toBe(true);
    for (const weak of ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", "'strict-dynamic'", 'data:', 'blob:', '*', 'https:']) expect(script).not.toContain(weak);
    expect(d.get('frame-ancestors')).toEqual(["'none'"]);
    expect(d.get('frame-src')).toEqual(["'none'"]);
    expect(d.get('object-src')).toEqual(["'none'"]);
    expect(d.get('base-uri')).toEqual(["'self'"]);
    expect(d.has('upgrade-insecure-requests')).toBe(true);
  });

  const DIST = process.env.SEC_WEB_DIST;
  it.skipIf(!DIST || !existsSync(DIST))('production dist: no demo credentials, no source maps, CSP <meta> without eval', () => {
    const files = walk(DIST!);
    expect(files.filter((f) => f.endsWith('.map'))).toEqual([]);
    const text = files.filter((f) => /\.(js|html|css|txt|json)$/.test(f)).map((f) => readFileSync(f, 'utf8'));
    for (const needle of [DEMO_LOGIN!.email, DEMO_LOGIN!.password, 'effinance-demo-session', 'sourceMappingURL', 'electric-sql']) {
      expect(text.some((t) => t.includes(needle)), needle).toBe(false);
    }
    const html = readFileSync(join(DIST!, 'index.html'), 'utf8');
    const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)![1]!;
    expect(meta).not.toMatch(/unsafe-eval|wasm-unsafe-eval/);
    expect(meta.match(/script-src ([^;]+)/)![1]).not.toContain("'unsafe-inline'");
  });
});

// ---------------------------------------------------------------------------------------------
// Redirects and links built from data
// ---------------------------------------------------------------------------------------------

describe('redirects and links built from data', () => {
  const APP = 'https://app.efficio.com.br';

  it.each([
    '/%2F%2Fevil.example',
    '/%5C%5Cevil.example',
    '/.//evil.example',
    '/..//evil.example',
    '/%2e%2e//evil.example',
    '/./%2F/evil.example',
    ' //evil.example',
    '/　/evil.example',
    '/ /evil.example',
    '/@evil.example',
    '/javascript:alert(1)',
  ])('a post-login `from` of %j never leaves the origin', (from) => {
    expect(new URL(safeInternalPath(from), APP).origin).toBe(APP);
  });

  it.each([
    'https://mercadopago.com.br.evil.example/checkout',
    'https://evilmercadopago.com.br/checkout',
    'https://mercadopago.com.br@evil.example/',
    'https://mercadopago.com.br:8443/checkout',
    'https://xn--mercadopag-ffb.com.br/checkout',
    'https://evil.example/configuracoes?aba=assinatura&simular=pro#//mercadopago.com.br',
  ])('checkout %j never sends the browser to another host', (raw) => {
    const target = resolveCheckoutUrl(raw, `${APP}/configuracoes?aba=assinatura`);
    expect(target === null || target.kind === 'internal').toBe(true);
  });

  it('mailto of the onboarding: an e-mail from the registry cannot add recipients or headers', () => {
    const url = mailtoUrl('ana@x.com,evil@y.com?bcc=spy@z.com&subject=x', 'Assunto', 'Corpo');
    const [to, query] = url.slice('mailto:'.length).split('?');
    expect(to).not.toMatch(/[,?&;]/);
    expect([...new URLSearchParams(query).keys()]).toEqual(['subject', 'body']);
  });

  it('CSV export: formulas hidden behind newlines, NBSP or quotes stay text', () => {
    expect(csvCell('\n=HYPERLINK("http://x")')).toBe(`"'\n=HYPERLINK(""http://x"")"`);
    expect(csvCell(' @SUM(A1)')).toBe(`"' @SUM(A1)"`);
    expect(csvCell('"=1+1')).toBe('"""=1+1"');
    const csv = toCsv(['Descrição'], [['=cmd|\' /C calc\'!A0'], ['-2+3']]);
    expect(csv.split('\r\n').slice(1, 3)).toEqual([`"'=cmd|' /C calc'!A0"`, `"'-2+3"`]);
  });
});

// ---------------------------------------------------------------------------------------------
// Adjustable boards (Início, Minha área, Painel): permission and tampered storage
// ---------------------------------------------------------------------------------------------

describe('adjustable boards: a stored layout cannot bring back a card the person may not see', () => {
  it('the fees card stays off the Início of someone without `finance`, whatever the storage holds', () => {
    const stored = JSON.stringify({
      v: 2,
      visible: { fees: true, __proto__: { polluted: true } },
      sizes: { fees: { c: 4, r: 6 }, __proto__: { c: 1, r: 1 } },
      cells: { 4: { fees: { x: 0, y: 0 } }, 2: { fees: { x: 0, y: 0 } }, 1: { fees: { x: 0, y: 0 } } },
      prefs: { fluxoModo: '<img src=x onerror=alert(1)>', __proto__: { isAdmin: true } },
    });
    const key = layoutStorageKey(ID, 'user-1', HOME_BOARD.storagePrefix);
    const layout = readLayout(key, 'business', { getItem: () => stored }, HOME_BOARD_NO_FEES.specs);
    expect(JSON.stringify(layout)).not.toContain('fees');
    expect(layout.prefs).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
    // Per workspace and per person: another office or user never reads this layout.
    expect(key).toBe(`effinance.tasks.home-board.v1:${ID}:user-1`);
  });
});

// ---------------------------------------------------------------------------------------------
// CORRIGIDO W1 — public onboarding: the tab title (history, "Baixar PDF" file name) carries the CPF
// of an MEI legal name. The contract already strips it (contractDocumentTitle, spec §13.9).
// ---------------------------------------------------------------------------------------------

describe('CORRIGIDO W1: public onboarding page title', () => {
  const TOKEN = 'a'.repeat(43);

  function renderPublic(name: string) {
    const document = buildOnboardingDocument({
      template: null,
      overrides: null,
      office: { name: 'Efficio Contabilidade', logo: null },
      client: { name, tradeName: null, cnpj: '11222333000181', taxRegime: 'mei', clientSince: '2026-12-01', employees: 0, unions: [] },
      recurring: [],
      updatedAt: '2026-11-18T12:00:00Z',
      today: '2026-11-18',
    } as unknown as Parameters<typeof buildOnboardingDocument>[0]);
    const qc = new QueryClient();
    qc.setQueryData<PublicOnboardingResponse>(qk.publicOnboarding(TOKEN), { document, expiresAt: '2026-12-18T12:00:00Z', confirmedAt: null });
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/o/${TOKEN}`]}>
          <Routes>
            <Route path="/o/:token" element={<PublicOnboardingPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('CORRIGIDO W1 (Baixa, CWE-359): <title> never carries a CPF from an MEI legal name', () => {
    for (const name of ['João da Silva 12345678901', 'JOÃO DA SILVA 123.456.789-01']) {
      const html = renderPublic(name);
      expect(html).toContain('noindex, nofollow');
      const title = html.match(/<title>([^<]*)<\/title>/)![1]!;
      expect(title).toContain('Onboarding');
      expect(title).not.toMatch(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// CORRIGIDO W2 — client-side path traversal: values from the address are interpolated into API paths
// without the uuid/month check the rest of the app uses (useTask: `enabled: isUuid(id)`).
// `isSafeApiPath` refuses `..`, `?` and `#`, but a raw `/` adds segments, so the request goes to
// another resource of the API with the victim's session.
// ---------------------------------------------------------------------------------------------

describe('CORRIGIDO W2: ids from the URL turned into API paths', () => {
  const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Runs the real hooks (SSR registers their queries) and returns what each query would request. */
  function mount(hooks: () => void): QueryClient {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Probe() {
      hooks();
      return null;
    }
    renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    return qc;
  }

  /** URL the query requests; null when the hook keeps it disabled or the client refuses the path. */
  async function requested(qc: QueryClient, queryKey: QueryKey): Promise<string | null> {
    const query = qc.getQueryCache().find({ queryKey, exact: true });
    if (!query || (query.options as { enabled?: unknown }).enabled === false) return null;
    fetchMock.mockClear();
    await query.fetch().catch(() => undefined);
    return fetchMock.mock.calls[0]?.[0] ?? null;
  }

  it('CORRIGIDO W2a (Baixa, CWE-22): `?fatura=` of /cartoes/:id must be a month before reaching the API', async () => {
    // card-detail.tsx:43 — `params.get('fatura')` goes straight to useInvoice.
    const month = new URLSearchParams('fatura=2026-11%2Fpay').get('fatura')!;
    const qc = mount(() => useInvoice(ID, month));
    const url = await requested(qc, qk.invoice(ID, month));
    expect(url === null || new RegExp(`^/api/credit-cards/${ID}/invoices/\\d{4}-\\d{2}$`).test(url), `useInvoice → ${url}`).toBe(true);
  });

  it('CORRIGIDO W2b (Baixa, CWE-22): /relatorios/cliente/:id must be a uuid before reaching the API', async () => {
    // client-report.tsx:54-59 — React Router decodes %2F inside a param.
    const id = matchPath('/relatorios/cliente/:id', `/relatorios/cliente/${ID}%2Ffees`)!.params.id!;
    expect(id).toBe(`${ID}/fees`);
    const qc = mount(() => {
      useClient(id);
      useClientFees(id);
    });
    const client = await requested(qc, qk.client(id));
    const fees = await requested(qc, qk.clientFees(id));
    expect(client === null || new RegExp(`^/api/clients/${UUID}$`).test(client), `useClient → ${client}`).toBe(true);
    expect(fees === null || new RegExp(`^/api/clients/${UUID}/fees$`).test(fees), `useClientFees → ${fees}`).toBe(true);
  });
});
