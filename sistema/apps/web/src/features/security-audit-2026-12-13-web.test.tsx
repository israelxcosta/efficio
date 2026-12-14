// Auditoria de segurança do NAVEGADOR (apps/web) — 13/12/2026, feita do zero.
// Convenção: `OK:` prova uma defesa (fica passando); `FALHA:` prova um achado (fica falhando até a correção).
// Relatório: scratchpad aud13/reports/web.md.

import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, MemoryRouter, Route, Routes, StaticRouterProvider } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fillDeliveryTemplate, parseClientImport, rolePermissions, type PublicDelivery } from '@effinance/shared';
import { downloadable, fileNameFromDisposition } from '@/lib/api';
import { allowedUrl, GOOGLE_CONSENT_HOSTS, isSafeApiPath, resolveCheckoutUrl, safeInternalPath, WHATSAPP_HOSTS } from '@/lib/safe-url';
import { contentSecurityPolicy, inlineScriptHashes, THEME_SCRIPT_HASH } from '@/lib/csp';
import { csvCell as webCsvCell, toCsv } from '@/lib/csv';
import { safeImageSrc } from '@/lib/image';
import { DEMO_LOGIN } from '@/lib/demo';
import { isSessionChange } from '@/lib/session-sync';
import { photosBelongToAnotherSession } from '@/lib/photo-cache';
import { qk } from '@/lib/query-keys';
import { mailtoUrl, whatsappUrl } from '@/features/onboarding/onboarding-logic';
import { whatsappHref } from '@/features/reports/delinquency-message';
import PublicDeliveryPage from '@/features/deliveries/pages/public-delivery';
import { routes } from '@/app/routes';
import { csvCell as apiTaskCsvCell } from '@api/modules/tasks/csv';
import { csvCell as apiAuditCsvCell } from '@api/modules/workspaces/audit-retention';
import { canManageSeries } from '@api/modules/tasks/task-recurrence';

const WEB = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(WEB, 'src');
const SISTEMA = join(WEB, '../..');

/** Production source files of the web (no tests, no demo: the demo is a separate, isolated build). */
function sourceFiles(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (path === join(SRC, 'demo')) continue;
      out.push(...sourceFiles(path));
    } else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** RFC 4180 reader with a fixed delimiter (how a spreadsheet in a "," locale splits a line). */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      cells.push(cell);
      cell = '';
    } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

const FORMULA = /^\s*[=+\-@]/;

// ---------------------------------------------------------------------------------------------------
// XSS: sinks do DOM
// ---------------------------------------------------------------------------------------------------

describe('XSS — sinks perigosos no código do navegador', () => {
  const files = sourceFiles();

  it('OK: nenhum dangerouslySetInnerHTML, innerHTML/outerHTML, insertAdjacentHTML, document.write, eval, new Function ou srcDoc', () => {
    const sinks = /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(|srcDoc|createContextualFragment/;
    const hits = files.filter((f) => sinks.test(readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')));
    expect(hits).toEqual([]);
  });

  it('OK: todo target="_blank" leva rel="noopener noreferrer" e todo window.open zera o opener', () => {
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) if (!/rel="noopener noreferrer"/.test(m[0])) bad.push(`${f}: ${m[0]}`);
      for (const m of text.matchAll(/window\.open\(/g)) {
        const line = text.slice(m.index!, text.indexOf('\n', m.index!));
        const after = text.slice(m.index!, m.index! + 900);
        if (!/'noopener,noreferrer'\)/.test(line) && !/\.opener = null/.test(after)) bad.push(`${f}: ${line}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('OK: nenhum token, senha, segredo de MFA ou código de recuperação vai para localStorage/sessionStorage', () => {
    const writes = files.flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/(?:localStorage|sessionStorage|storage\(\)\??|local\(\)\??)\.setItem\(([^;]*)\)/g)].map((m) => `${f}: ${m[1]}`),
    );
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((w) => /token|senha|password|secret|mfa|recovery|bearer|jwt|cookie/i.test(w))).toEqual([]);
  });

  it("OK: imagens vindas da API (logo, marca d'água) só entram em <img src> como data:image PNG/JPEG/WebP", () => {
    expect(safeImageSrc('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
    for (const evil of [
      'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
      'javascript:alert(1)',
      'https://rastreador.example/pixel.gif',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/png;base64,AAA="><script>alert(1)</script>',
    ])
      expect(safeImageSrc(evil)).toBeNull();
  });

  it('OK: página pública de entrega (/d/:token) mostra HTML vindo da API como texto e não põe o token no <title>', () => {
    const token = 'A'.repeat(20) + '_-' + 'b'.repeat(21);
    const payload = '<img src=x onerror=alert(document.cookie)><script>alert(1)</script>';
    const data: PublicDelivery = {
      officeName: `Escritório ${payload}`,
      clientName: `Cliente ${payload}`,
      title: `Folha ${payload}`,
      competence: '11/2026',
      expiresAt: '2027-01-01T00:00:00.000Z',
      files: [{ id: '00000000-0000-4000-8000-000000000001', name: `${payload}.pdf`, sizeBytes: 1234, contentType: 'application/pdf' }],
    };
    const qc = new QueryClient();
    qc.setQueryData(qk.publicDelivery(token), data);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/d/${token}?baixar=x`]}>
          <Routes>
            <Route path="/d/:token" element={<PublicDeliveryPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(html).toContain('Folha &lt;img src=x onerror=alert(document.cookie)&gt;');
    expect(html).not.toMatch(/<img|<script/i);
    expect(html).toContain('noindex, nofollow');
    const title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? '';
    expect(title).not.toContain(token);
  });

  it('OK: importação de clientes por CSV guarda HTML e fórmulas como texto puro (a prévia é JSX) e não trava com 1 MB hostil', () => {
    const header = 'CNPJ;Razão social;E-mail';
    const row = '60020568000104;"=cmd|\' /C calc\'!A0 <img src=x onerror=alert(1)>";contato@empresa.com.br';
    const parsed = parseClientImport(`﻿${header}\r\n${row}\r\n`);
    expect(parsed.rows).toHaveLength(1);
    expect(JSON.stringify(parsed.rows[0])).toContain('<img src=x onerror=alert(1)>');
    const dialog = readFileSync(join(SRC, 'features/clients/client-import-dialog.tsx'), 'utf8');
    expect(dialog).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    // 1 MB (limite do contrato) de aspas, separadores e quebras: o leitor é linear.
    const hostile = `${header}\r\n` + '"'.repeat(300_000) + ';'.repeat(300_000) + '\n'.repeat(300_000);
    const started = performance.now();
    // Recusado rápido pelo limite de colunas (auditoria 13/12/2026, N1) ou lido em tempo linear.
    try {
      parseClientImport(hostile.slice(0, 1_000_000));
    } catch (e) {
      expect(String(e)).toContain('colunas demais');
    }
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

// ---------------------------------------------------------------------------------------------------
// Redirecionamentos e URLs externas
// ---------------------------------------------------------------------------------------------------

describe('Redirecionamentos abertos e links externos', () => {
  it('OK: o "from" pós-login só aceita caminhos internos', () => {
    for (const evil of [
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      'https://evil.example/',
      'javascript:alert(1)',
      ' /x',
      '\\\\evil.example',
      '/\n/evil.example',
      'data:text/html,<script>alert(1)</script>',
    ])
      expect(safeInternalPath(evil)).toBe('/');
    expect(safeInternalPath('/extrato?conta=1#x')).toBe('/extrato?conta=1#x');
    // Codificado continua sendo caminho interno (o roteador não o trata como outra origem).
    expect(safeInternalPath('/%2F%2Fevil.example')).toBe('/%2F%2Fevil.example');
  });

  it('OK: checkoutUrl só vai ao provedor de pagamento (https, host exato ou subdomínio) ou a uma tela do app', () => {
    const here = 'https://app.exemplo.com.br/configuracoes?aba=assinatura';
    for (const evil of [
      'https://mercadopago.com.br.evil.example/checkout',
      'https://evil.example/?next=mercadopago.com.br',
      'https://user:pass@mercadopago.com.br/x',
      'http://www.mercadopago.com.br/x',
      'https://www.mercadopago.com.br:8443/x',
      'javascript:alert(1)//mercadopago.com.br',
      'data:text/html,x',
      '//evil.example/x',
    ])
      expect(resolveCheckoutUrl(evil, here)).toBeNull();
    expect(resolveCheckoutUrl('https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1', here)).toEqual({
      kind: 'external',
      href: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1',
    });
    // Origem alheia com rota de simulação: fica DENTRO do app (navegação interna), nunca sai.
    expect(resolveCheckoutUrl('https://evil.example/configuracoes?simular=pro', here)).toEqual({ kind: 'internal', path: '/configuracoes?simular=pro' });
  });

  it('OK: WhatsApp e consentimento do Google só em https e host exato', () => {
    expect(allowedUrl('https://wa.me/5511999998888?text=oi', WHATSAPP_HOSTS)).toBe('https://wa.me/5511999998888?text=oi');
    for (const evil of ['https://wa.me.evil.example/x', 'http://wa.me/1', 'javascript:alert(1)', 'https://x@wa.me/1', 'https://evil.example/wa.me'])
      expect(allowedUrl(evil, WHATSAPP_HOSTS)).toBeNull();
    for (const evil of ['https://accounts.google.com.evil.example/o', 'https://evil.example/accounts.google.com'])
      expect(allowedUrl(evil, GOOGLE_CONSENT_HOSTS)).toBeNull();
  });

  it('OK: mensagem e destinatário de wa.me/mailto vão codificados (sem injetar bcc, outro número ou parâmetro)', () => {
    const text = 'Oi & tchau #frag ?x=1 %0a\nlinha {{link}}';
    const wa = new URL(whatsappUrl('(11) 99999-8888', text)!);
    expect(wa.host).toBe('wa.me');
    expect(wa.pathname).toBe('/11999998888');
    expect([...wa.searchParams.keys()]).toEqual(['text']);
    expect(wa.searchParams.get('text')).toBe(text);
    expect(whatsappUrl('', text)).toBeNull();
    expect(whatsappHref('11 99999-8888&phone=5500000000000', 'x')).toBeNull();
    expect(new URL(whatsappHref('11 99999-8888', 'x&phone=1')!).searchParams.get('text')).toBe('x&phone=1');

    const mail = mailtoUrl('cliente@empresa.com.br?bcc=espiao@evil.example,outro@evil.example', 'Assunto\r\nBcc: x@evil.example', 'corpo&cc=a@b.c');
    const [address, query] = mail.slice('mailto:'.length).split('?');
    expect(address).not.toMatch(/[?,&]/);
    const params = new URLSearchParams(query);
    expect([...params.keys()]).toEqual(['subject', 'body']);
    expect(params.get('body')).toBe('corpo&cc=a@b.c');
  });

  it('OK: ids vindos da URL não viram outro endpoint da API (path traversal no cliente)', () => {
    for (const evil of ['/transactions/../../billing/cancel', '/transactions/%2e%2e/%2e%2e/billing', '/clients/..%2F..%2Fauth', '/clients/1?x=1', '/clients/1#a', '//evil.example', '/a\\b', '/clients/%ZZ'])
      expect(isSafeApiPath(evil)).toBe(false);
    expect(isSafeApiPath('/clients/00000000-0000-4000-8000-000000000001')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------
// Downloads e exportação CSV
// ---------------------------------------------------------------------------------------------------

describe('Downloads e CSV', () => {
  it('OK: saveBlob nunca entrega conteúdo ativo com o tipo original e limpa o nome do arquivo', () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/javascript', 'application/rss+xml'])
      expect(downloadable(new Blob(['<script>alert(1)</script>'], { type }), 'x').blob.type).toBe('application/octet-stream');
    expect(downloadable(new Blob(['%PDF'], { type: 'application/pdf' }), 'x').blob.type).toBe('application/pdf');
    const names = ['../../etc/passwd', '..\\..\\Windows\\win.ini', 'fatura‮fdp.exe', 'a<b>"c|d?.txt', '\u0000\u0007.bashrc', ''];
    expect(names.map((n) => downloadable(new Blob(['x']), n).fileName)).toEqual(['passwd', 'win.ini', 'faturafdp.exe', 'abcd.txt', 'bashrc', 'arquivo']);
    const fromHeader = fileNameFromDisposition(`attachment; filename*=UTF-8''..%2F..%2F.ssh%2Fauthorized_keys`, 'x');
    expect(downloadable(new Blob(['x']), fromHeader).fileName).toBe('authorized_keys');
  });

  it('OK: CSV exportado no navegador neutraliza fórmulas (= + - @ tab CR, com espaços antes) e mantém valores negativos', () => {
    for (const evil of ["=cmd|' /C calc'!A0", '+1+cmd|x', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '  =HYPERLINK("http://evil.example")', '\n=1', ' =1', '-1,5+cmd|x'])
      expect(webCsvCell(evil).slice(1, 2)).toBe("'");
    expect(webCsvCell('-212,03')).toBe('"-212,03"');
    // Toda célula entre aspas: em planilha com separador "," uma vírgula não abre célula nova.
    const csv = toCsv(['Cliente'], [['Padaria, =cmd|x!A0']]);
    for (const line of csv.replace(/^﻿/, '').trim().split('\r\n'))
      for (const cell of [...splitCsvLine(line, ';'), ...splitCsvLine(line, ',')]) expect(cell).not.toMatch(FORMULA);
  });

  it('OK (corrigido 14/12/2026): CSV da API (relatório de tarefas, trilha de auditoria) põe aspas em célula com vírgula — aberto com separador "," não vira fórmula', () => {
    // Título de tarefa / nome de cliente (qualquer membro) ou User-Agent (audit_logs.user_agent de quem age).
    const payload = "Folha, =cmd|' /C calc'!A0";
    const lines = [
      ['Tarefa', payload, 'Interna'].map(apiTaskCsvCell).join(';'),
      ['2026-12-13 10:00:00', 'Fulano', 'auth.login', 'user', null, '10.0.0.1', `Mozilla/5.0 ${payload}`, null].map(apiAuditCsvCell).join(';'),
    ];
    const formulaCells = lines.flatMap((line) => splitCsvLine(line, ',').filter((c) => FORMULA.test(c)));
    expect(formulaCells).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------
// CSP, cabeçalhos e logs do Caddy
// ---------------------------------------------------------------------------------------------------

describe('CSP e cabeçalhos (index.html, csp.ts, Caddyfile)', () => {
  const caddy = readFileSync(join(SISTEMA, 'deploy/Caddyfile'), 'utf8');

  it('OK: a CSP do cabeçalho (gerada como no web.Dockerfile) é estrita para scripts, frames, objetos, base e formulários', async () => {
    const indexHtml = readFileSync(join(WEB, 'index.html'), 'utf8');
    const hashes = await inlineScriptHashes(indexHtml);
    expect(hashes).toEqual([THEME_SCRIPT_HASH]);
    const dir = mkdtempSync(join(tmpdir(), 'aud13-csp-'));
    try {
      const html = indexHtml.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy({ scriptHashes: hashes })}" />`,
      );
      writeFileSync(join(dir, 'index.html'), html);
      execFileSync('node', [join(SISTEMA, 'deploy/csp-header.mjs'), join(dir, 'index.html'), join(dir, 'csp.caddy')]);
      const header = /"([^"]+)"/.exec(readFileSync(join(dir, 'csp.caddy'), 'utf8'))![1]!;
      const d = Object.fromEntries(header.split(';').map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
      expect(d['script-src']).toEqual(["'self'", THEME_SCRIPT_HASH]);
      expect(d['default-src']).toEqual(["'self'"]);
      expect(d['object-src']).toEqual(["'none'"]);
      expect(d['base-uri']).toEqual(["'self'"]);
      expect(d['form-action']).toEqual(["'self'"]);
      expect(d['frame-ancestors']).toEqual(["'none'"]);
      expect(d['frame-src']).toEqual(["'none'"]);
      expect(d['connect-src']).toEqual(["'self'"]);
      expect(header).not.toMatch(/unsafe-eval|wasm-unsafe-eval|\*/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('OK: o site e os assets recebem HSTS, nosniff, DENY, Referrer-Policy same-origin, Permissions-Policy e a CSP', () => {
    for (const h of [
      'Strict-Transport-Security "max-age=63072000; includeSubDomains"',
      'X-Content-Type-Options "nosniff"',
      'X-Frame-Options "DENY"',
      'Referrer-Policy "same-origin"',
      'Permissions-Policy "camera=(), microphone=(), geolocation=()',
      'import /etc/caddy/csp.caddy',
    ])
      expect(caddy).toContain(h);
    const site = caddy.slice(caddy.indexOf('{$DOMAIN} {'));
    expect(site.match(/handle \/assets\/\* \{[\s\S]*?import seguranca/)).not.toBeNull();
    expect(site.match(/handle \{[\s\S]*?import seguranca/)).not.toBeNull();
    expect(readFileSync(join(WEB, 'index.html'), 'utf8')).toContain('<meta name="referrer" content="same-origin" />');
  });

  it('OK: o log do Caddy mascara tokens de /o, /d, /convite, rotas públicas da API e webhook, e corta toda querystring', () => {
    const filters = [...caddy.matchAll(/request>uri regexp "([^"]+)" "([^"]+)"/g)].slice(0, 2).map((m) => [new RegExp(m[1]!), m[2]!.replace('${1}', '$1')] as const);
    expect(filters).toHaveLength(2);
    const mask = (uri: string) => filters.reduce((u, [re, to]) => u.replace(re, to), uri);
    const t = 'Zx9_secret-token-value-43-chars-aaaaaaaaaaa';
    for (const uri of [
      `/d/${t}`,
      `/o/${t}`,
      `/convite/${t}`,
      `/api/public/deliveries/${t}/files/abc`,
      `/api/public/onboarding/${t}/confirm`,
      `/api/invites/${t}/accept`,
      `/api/open-finance/webhooks/pluggy/${t}`,
      `/redefinir-senha?token=${t}`,
      `/api/drive/callback?code=${t}&state=${t}`,
    ])
      expect(mask(uri)).not.toContain(t);
    expect(caddy.match(/request>headers>Referer delete/g)?.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------
// Build de produção
// ---------------------------------------------------------------------------------------------------

describe('Build de produção (vite build)', () => {
  it('OK: sem conta/senha do demo, sem PGlite, sem source maps, com a CSP na <meta>', { timeout: 240_000 }, async () => {
    expect(DEMO_LOGIN).not.toBeNull(); // no modo de teste, as credenciais do demo (para procurar no bundle)
    const { build } = await import('vite');
    const out = mkdtempSync(join(tmpdir(), 'aud13-build-'));
    try {
      await build({ root: WEB, configFile: join(WEB, 'vite.config.ts'), mode: 'production', logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
      const files: string[] = [];
      const walk = (d: string) => readdirSync(d).forEach((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : files.push(join(d, n))));
      walk(out);
      expect(files.filter((f) => f.endsWith('.map'))).toEqual([]);
      const text = files.filter((f) => /\.(js|html|css|txt|json)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
      for (const leak of [DEMO_LOGIN!.email, DEMO_LOGIN!.password, 'PGlite', 'pglite-fs', 'seedDemo', '@demo.app', 'sourceMappingURL'])
        expect(text.includes(leak), `bundle contém ${leak.length} chars de dado do demo`).toBe(false);
      expect(readFileSync(join(out, 'index.html'), 'utf8')).toMatch(/<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Sessão, cache entre escritórios e mensagens de erro
// ---------------------------------------------------------------------------------------------------

describe('Sessão e erros', () => {
  it('OK: o canal entre abas só aceita o tipo da mudança (nunca token/objeto) e o cache sai ao trocar de sessão/escritório', () => {
    for (const v of ['login', 'logout', 'workspace']) expect(isSessionChange(v)).toBe(true);
    for (const v of [{ token: 'x' }, 'login ', 'token', null, 1]) expect(isSessionChange(v)).toBe(false);
    expect(photosBelongToAnotherSession('u1', null)).toBe(true);
    expect(photosBelongToAnotherSession('u1', { user: { id: 'u2' } })).toBe(true);
    expect(photosBelongToAnotherSession('u1', { user: { id: 'u1' } })).toBe(false);
    // Troca de escritório, login, convite e saída removem todo o cache (menos `me`) e a fila de mutações.
    const auth = readFileSync(join(SRC, 'features/auth/auth-context.tsx'), 'utf8');
    expect(auth).toMatch(/qc\.removeQueries\(notMe\);\s*qc\.getMutationCache\(\)\.clear\(\);/);
    for (const fn of ['switchWorkspace', 'clearSession', 'startSession', 'adopt']) expect(auth).toMatch(new RegExp(`const ${fn} = useCallback\\([\\s\\S]*?applySession\\(`));
    // O bearer fica só em memória.
    const api = readFileSync(join(SRC, 'lib/api.ts'), 'utf8');
    expect(api).toMatch(/let bearerToken: string \| null = null;/);
  });

  it('OK (corrigido 14/12/2026): toda rota de topo tem errorElement — erro de renderização/carregamento não cai na tela padrão do React Router (mensagem e pilha em inglês)', async () => {
    // A tela padrão (também no build de produção do react-router) imprime `error.message` e `error.stack`.
    const handler = createStaticHandler([
      {
        path: '/',
        loader: () => {
          throw new Error('detalhe interno: cliente 60.020.568/0001-04');
        },
        element: <p>ok</p>,
      },
    ]);
    const context = await handler.query(new Request('https://app.example/'));
    if (context instanceof Response) throw new Error('unexpected response');
    const html = renderToStaticMarkup(<StaticRouterProvider router={createStaticRouter(handler.dataRoutes, context)} context={context} hydrate={false} />);
    expect(html).toContain('Unexpected Application Error!');
    expect(html).toContain('detalhe interno: cliente 60.020.568/0001-04');
    // O app deveria trocar essa tela por uma própria (pt-BR, sem detalhes) na raiz e nas rotas públicas:
    const withBoundary = routes.filter((r) => r.errorElement || r.ErrorBoundary);
    expect(withBoundary.length).toBe(routes.length);
  });
});

// ---------------------------------------------------------------------------------------------------
// Permissões: só escondidas na tela × barradas no servidor
// ---------------------------------------------------------------------------------------------------

describe('Permissões da tela × servidor', () => {
  // DECISÃO DO DONO (pendente, 14/12/2026): exigir também page.recurring no servidor para gerir séries recorrentes.
  it('DECISÃO DO DONO: "Repetir"/gerir série recorrente fica escondido sem page.recurring, mas a API só confere registry', async () => {
    // A tela: task-hub.ts exige can('registry') && can('page.recurring').
    const hub = readFileSync(join(SRC, 'features/tasks/task-hub.ts'), 'utf8');
    expect(hub).toContain("can('registry') && can('page.recurring')");
    // O servidor (canManageSeries): membro com registry e SEM page.recurring gerencia série de outra pessoa.
    const permissions = { ...rolePermissions('editor'), registry: true, 'page.recurring': false };
    const ctx = { permissions, userId: 'u-membro', workspaceId: 'w', db: null } as unknown as Parameters<typeof canManageSeries>[0];
    const allowed = await canManageSeries(ctx, { assigneeId: 'u-outra-pessoa', departmentId: null }, null);
    // Comportamento atual (aceito até a decisão): o servidor só confere registry.
    expect(allowed).toBe(true);
  });

  it('OK: chaves de modelo de mensagem ({cliente}) só trocam texto; chaves desconhecidas e "{constructor}" ficam como escritas', () => {
    expect(fillDeliveryTemplate('Olá {cliente} {desconhecida}', { '{cliente}': 'Padaria <b>' })).toBe('Olá Padaria <b> {desconhecida}');
    expect(fillDeliveryTemplate('{constructor}', {})).toBe('{constructor}');
  });
});
