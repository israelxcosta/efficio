// Auditoria de segurança do NAVEGADOR (apps/web) — 15/12/2026, foco nas telas bancárias (boletos, cobrança).
// Convenção: `OK:` prova uma defesa (passa); `FALHA:` prova um achado (fica falhando até a correção).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { downloadable, fileNameFromDisposition } from '@/lib/api';
import { contentSecurityPolicy, THEME_SCRIPT_HASH } from '@/lib/csp';
import { safeImageSrc } from '@/lib/image';
import { readRetornoFile } from './boletos/components/files-tab';

const WEB = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(WEB, 'src');
const SISTEMA = join(WEB, '../..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const BANK_FILES = [
  ...walk(join(SRC, 'features/boletos')).filter((f) => /\.tsx?$/.test(f) && !/test/.test(f)),
  join(SRC, 'features/settings/tabs/billing-tab.tsx'),
  join(SRC, 'features/office/components/office-tab.tsx'),
  ...walk(join(SRC, 'features/transactions')).filter((f) => /\.tsx?$/.test(f) && !/test/.test(f)),
];

describe('telas bancárias: sinks de DOM', () => {
  it('OK: nenhum dangerouslySetInnerHTML/innerHTML/eval/new Function/javascript: nas telas de boleto, cobrança, escritório e lançamentos', () => {
    for (const f of BANK_FILES) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|\beval\(|new Function\(|javascript:/);
    }
  });

  it('OK: nenhum href/src/window.open vindo de dado do boleto nas telas de boleto e cobrança', () => {
    for (const f of BANK_FILES.filter((x) => /boletos|billing-tab/.test(x))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/\bhref=|window\.open|location\.(href|assign)/);
    }
  });

  it('OK: logo do escritório só renderiza data URI de imagem raster', () => {
    expect(safeImageSrc('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(safeImageSrc('javascript:alert(1)')).toBeNull();
    expect(safeImageSrc('https://evil.example/x.png')).toBeNull();
    expect(safeImageSrc('data:image/png;base64,iVBORw0KGgo=')).not.toBeNull();
  });
});

describe('downloads (remessa .REM/.TST, retorno, PDF)', () => {
  it('OK: nome do Content-Disposition não escapa do diretório nem leva aspas/controle', () => {
    for (const header of [
      `attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`,
      `attachment; filename="..\\..\\evil.bat"`,
      `attachment; filename*=UTF-8''a%0d%0ab.REM`,
      `attachment; filename="x‮gpj.exe"`,
    ]) {
      const { fileName } = downloadable(new Blob(['x']), fileNameFromDisposition(header, 'arquivo'));
      expect(fileName).not.toMatch(/[\/\\\u0000-\u001f‮"]/);
      expect(fileName.startsWith('.')).toBe(false);
    }
  });

  it('OK: blob de tipo ativo (html/svg/xml) sai como octet-stream; PDF e texto seguem', () => {
    for (const t of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml']) {
      expect(downloadable(new Blob(['<script>'], { type: t }), 'a.REM').blob.type).toBe('application/octet-stream');
    }
    expect(downloadable(new Blob(['%PDF'], { type: 'application/pdf' }), 'a.pdf').blob.type).toBe('application/pdf');
  });

  it('OK: saveBlob usa <a download rel=noopener> e revoga a URL; nunca abre o blob em janela', () => {
    const api = read('lib/api.ts');
    expect(api).toMatch(/a\.download = file\.fileName/);
    expect(api).toMatch(/URL\.revokeObjectURL/);
    expect(api).not.toMatch(/window\.open/);
  });

  it('OK: a remessa é baixada como Blob (bytes intactos), não como texto', () => {
    expect(read('features/boletos/api.ts')).toMatch(/apiDownload\(`\/boletos\/files\/\$\{id\}\/download`/);
  });
});

describe('retorno (upload do arquivo do banco)', () => {
  it('CORRIGIDO (Baixa, W1): o navegador checa tamanho e extensão antes de ler o arquivo', () => {
    const tab = read('features/boletos/components/files-tab.tsx');
    expect(tab).toMatch(/file\.size\s*[>]/);
    expect(tab).toMatch(/\.ret/i);
    expect(tab).toMatch(/endsWith\(|\.test\(file\.name\)|extension/i);
    expect(tab).not.toMatch(/file\.text\(\)/);
  });

  it('CORRIGIDO (Baixa, W1): readRetornoFile recusa extensão errada e arquivo grande sem ler, e decodifica windows-1252 (uma posição por byte)', async () => {
    let read = false;
    const fake = (name: string, size: number, bytes = new Uint8Array()) =>
      ({ name, size, arrayBuffer: async () => ((read = true), bytes.buffer) }) as unknown as File;
    expect(await readRetornoFile(fake('retorno.txt', 10))).toEqual({ error: expect.stringContaining('.RET') });
    expect(await readRetornoFile(fake('CB131226.RET', 2_000_001))).toEqual({ error: expect.stringContaining('2 MB') });
    expect(read).toBe(false);
    // "SÃO" in windows-1252 is 3 bytes (0xC3 = Ã): the text keeps 3 positions, as the CNAB columns need.
    const res = await readRetornoFile(fake('cb131226.ret', 3, new Uint8Array([0x53, 0xc3, 0x4f])));
    expect(res).toEqual({ content: 'SÃO' });
    expect(read).toBe(true);
  });
});

describe('gates de permissão na UI (a API é a fonte da verdade)', () => {
  it('OK: gerar remessa, importar retorno, recusar remessa, salvar cobrança e arquivo de teste estão atrás de WriteGate', () => {
    expect(read('features/boletos/components/generate-tab.tsx').match(/<WriteGate scope="finance">/g)?.length).toBeGreaterThanOrEqual(2);
    expect(read('features/boletos/components/files-tab.tsx').match(/<WriteGate scope="finance">/g)?.length).toBeGreaterThanOrEqual(1);
    // Recusar a remessa: só a dona (office), como na API (M6).
    expect(read('features/boletos/components/files-tab.tsx').match(/<WriteGate scope="finance" permission="office">/g)?.length).toBe(1);
    expect(read('features/settings/tabs/billing-tab.tsx').match(/<WriteGate scope="finance" permission="office">/g)?.length).toBe(2);
  });

  it('CORRIGIDO (Baixa, W2): o filho direto do WriteGate em RejectMenu é o gatilho do menu (cloneElement(disabled) o desabilita)', () => {
    const tab = read('features/boletos/components/files-tab.tsx');
    const reject = tab.slice(tab.indexOf('function RejectMenu'), tab.indexOf('Boletos › Arquivos'));
    expect(reject).not.toMatch(/<WriteGate[^>]*>\s*<div>/);
    expect(reject).toMatch(/<WriteGate scope="finance" permission="office">\s*<DropdownMenuTrigger asChild>/);
  });
});

describe('cabeçalhos e CSP', () => {
  const caddy = readFileSync(join(SISTEMA, 'deploy/Caddyfile'), 'utf8');
  it('OK: CSP de produção sem unsafe-eval, sem unsafe-inline em script, objeto/base/form travados', () => {
    const csp = contentSecurityPolicy({ scriptHashes: [THEME_SCRIPT_HASH], header: true });
    expect(csp).toMatch(/script-src 'self' 'sha256-/);
    expect(csp).not.toMatch(/script-src[^;]*(unsafe-eval|unsafe-inline|wasm-unsafe-eval)/);
    expect(csp).toMatch(/object-src 'none'/);
    expect(csp).toMatch(/base-uri 'self'/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).toMatch(/connect-src 'self'(;|$)/);
  });
  it('OK: Caddy envia HSTS, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy e importa a CSP; some Content-Disposition do log', () => {
    for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"', 'Referrer-Policy "same-origin"', 'Permissions-Policy', 'import /etc/caddy/csp.caddy', 'resp_headers>Content-Disposition delete']) {
      expect(caddy).toContain(h);
    }
  });
});

describe('build de produção não leva a demo nem dados bancários de exemplo', () => {
  it('OK: vite build (produção) sem credencial demo, PGlite, source map nem seed', () => {
    const out = mkdtempSync(join(tmpdir(), 'web-prod-'));
    try {
      execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: WEB, stdio: 'pipe', timeout: 240_000 });
      const files = walk(out);
      expect(files.some((f) => f.endsWith('.map'))).toBe(false);
      for (const f of files.filter((x) => /\.(js|html|css|txt)$/.test(x))) {
        const text = readFileSync(f, 'utf8');
        expect(text, f).not.toMatch(/demo12345|israel@efficio|pglite|PGlite/);
        expect(text, f).not.toMatch(/sourceMappingURL/);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 300_000);
});
