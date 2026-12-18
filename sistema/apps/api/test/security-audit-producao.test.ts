// Production server audit, 30/11/2026: Hostinger VPS running Ubuntu 24.04, Docker Compose, Caddy and
// PostgreSQL (agents security-producao-vps + security-infra-supply-chain).
//
// Configuration tests only. They do not use the database. They:
// - read the deploy kit (deploy/), the Dockerfiles, the CI workflow and the publishing guides;
// - render the effective compose file with `docker compose config` (no daemon needed);
// - run the secret generator, the backup script and the restore script in a sandbox, with real
//   gpg/openssl and a fake `docker` CLI.
//
// Tests named "FIXED" were findings of the audit (30/11/2026), fixed on 01/12/2026: they now guard the
// fix. An open finding would be `it.fails(...)` (states the desired property and fails until fixed).

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseEnv as parseApiEnv } from '../src/env';
import { errorText } from '../src/lib/mail-outbox';
import { MemoryMailer } from '../src/lib/mailer';
import { smtpTransportOptions } from '../src/lib/mailer-smtp';
import { sql } from 'drizzle-orm';
import { admin, createTestApp, resetDb } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const SISTEMA = path.resolve(here, '../../..');
const REPO = path.resolve(SISTEMA, '..');
const read = (rel: string): string => readFileSync(path.join(SISTEMA, rel), 'utf8');
const mode = (file: string): number => statSync(file).mode & 0o777;

function available(cmd: string, args: string[] = ['--version']): boolean {
  return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
}
const HAS_COMPOSE = available('docker', ['compose', 'version']);
const HAS_GPG = available('gpg');
const HAS_OPENSSL = available('openssl', ['version']);
const SHELLCHECK = process.env.SHELLCHECK ?? 'shellcheck';
const HAS_SHELLCHECK = available(SHELLCHECK);

const sandboxes: string[] = [];
/** Short path under the system temp dir: gpg-agent's socket path must stay under 108 bytes. */
function sandbox(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'efp-'));
  sandboxes.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

const SCRIPTS = ['install.sh', 'gerar-segredos.sh', 'atualizar.sh', 'backup.sh', 'restaurar.sh'].map((f) => `deploy/scripts/${f}`);
const SHELL_FILES = [...SCRIPTS, 'deploy/db-init/10-efficio.sh'];

// ------------------------------------------------------------------------------------------------
// docker-compose.prod.yml (effective configuration: anchors and merge keys resolved by compose)
// ------------------------------------------------------------------------------------------------

interface Port { target: number; published: string; protocol: string; host_ip?: string }
interface Volume { type: string; source?: string; target: string; read_only?: boolean }
interface Service {
  image?: string;
  build?: unknown;
  pull_policy?: string;
  user?: string;
  read_only?: boolean;
  privileged?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  network_mode?: string;
  pid?: string;
  ipc?: string;
  ports?: Port[];
  networks?: Record<string, unknown>;
  volumes?: Volume[];
  environment?: Record<string, string | null>;
  command?: string[];
  sysctls?: Record<string, string>;
  cpus?: number | string;
  logging?: { driver?: string; options?: Record<string, string> };
  deploy?: { resources?: { limits?: { memory?: string; pids?: number; cpus?: string } } };
}
interface Compose {
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean; enable_ipv6?: boolean }>;
}

let composeCache: Compose | undefined;
function compose(): Compose {
  if (!composeCache) {
    const r = spawnSync(
      'docker',
      ['compose', '--env-file', 'deploy/.env.example', '-f', 'deploy/docker-compose.prod.yml', 'config', '--format', 'json'],
      // Clean environment: the test runner's JWT_SECRET/DATABASE_URL must not leak into the interpolation.
      { cwd: SISTEMA, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir() } },
    );
    expect(r.status, r.stderr).toBe(0);
    composeCache = JSON.parse(r.stdout) as Compose;
  }
  return composeCache;
}
const LONG_RUNNING = ['db', 'api', 'caddy'];
const DB_CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'];

describe('docker-compose.prod.yml (source)', () => {
  it('has a single ports: block, the Caddy one (Docker publishes ports around ufw)', () => {
    const raw = read('deploy/docker-compose.prod.yml');
    expect(raw.match(/^\s+ports:/gm)).toHaveLength(1);
    expect(raw).toMatch(/caddy:[\s\S]*ports:\s*\n\s*- '0\.0\.0\.0:80:80'\s*\n\s*- '0\.0\.0\.0:443:443'/);
  });
});

describe.skipIf(!HAS_COMPOSE)('docker-compose.prod.yml (effective configuration)', () => {
  it('only Caddy publishes ports, and only 80 and 443 over TCP', () => {
    const c = compose();
    for (const [name, s] of Object.entries(c.services)) if (name !== 'caddy') expect(s.ports ?? [], name).toEqual([]);
    expect(c.services.caddy!.ports!.map((p) => `${p.published}:${p.target}/${p.protocol}`).sort()).toEqual(['443:443/tcp', '80:80/tcp']);
  });

  it('database: internal network only, no route out, SCRAM passwords; Caddy cannot reach it', () => {
    const c = compose();
    const nets = (s: string) => Object.keys(c.services[s]!.networks ?? {}).sort();
    expect(c.networks.interna?.internal).toBe(true);
    expect(nets('db')).toEqual(['interna']);
    expect(nets('migrate')).toEqual(['interna']);
    expect(nets('grants')).toEqual(['interna']);
    expect(nets('api')).toEqual(['borda', 'interna']);
    expect(nets('caddy')).toEqual(['borda']);
    const db = c.services.db!;
    expect(db.command).toContain('password_encryption=scram-sha-256');
    expect(db.environment?.POSTGRES_INITDB_ARGS).toContain('--auth-host=scram-sha-256');
  });

  it('every container: read-only root, cap_drop ALL, no-new-privileges, memory and pids limits, rotated logs', () => {
    for (const [name, s] of Object.entries(compose().services)) {
      expect(s.read_only, name).toBe(true);
      expect(s.cap_drop, name).toEqual(['ALL']);
      expect(s.security_opt, name).toContain('no-new-privileges:true');
      expect(Number(s.deploy?.resources?.limits?.memory), name).toBeGreaterThan(0);
      expect(s.deploy?.resources?.limits?.pids, name).toBeGreaterThan(0);
      expect(s.logging?.driver, name).toBe('local');
      expect(s.logging?.options?.['max-size'], name).toBeTruthy();
    }
  });

  it('no privileged mode, host namespace, Docker socket, writable host folder or extra capability', () => {
    for (const [name, s] of Object.entries(compose().services)) {
      expect(s.privileged ?? false, name).toBe(false);
      for (const ns of [s.network_mode, s.pid, s.ipc]) expect(ns, name).not.toBe('host');
      expect(['0', 'root', '0:0'], name).not.toContain(s.user ?? '');
      for (const v of s.volumes ?? []) {
        expect(v.source ?? '', name).not.toMatch(/docker\.sock/);
        if (v.type === 'bind') expect(v.read_only, `${name}: ${v.source}`).toBe(true);
      }
      if (name === 'db') {
        // The official entrypoint starts as root and switches to the postgres user.
        for (const cap of s.cap_add ?? []) expect(DB_CAPS).toContain(cap);
      } else {
        expect(s.cap_add ?? [], name).toEqual([]);
      }
      if (name === 'caddy') expect(s.sysctls).toEqual({ 'net.ipv4.ip_unprivileged_port_start': '0' });
      else expect(s.sysctls ?? {}, name).toEqual({});
    }
    expect(compose().services.grants!.user).toBe('70:70');
  });

  it('images: third-party ones pinned by digest; local ones built here and never pulled from a registry', () => {
    for (const [name, s] of Object.entries(compose().services)) {
      const image = s.image ?? '';
      if (image.startsWith('efficio-')) {
        expect(image, name).toMatch(/:local$/);
        expect(s.build !== undefined || s.pull_policy === 'never', name).toBe(true);
      } else {
        expect(image, name).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
      }
    }
  });

  it('API: production flags, least-privileged login, no maintenance secret; Caddy gets no secret at all', () => {
    const c = compose();
    const api = c.services.api!.environment!;
    expect(api.NODE_ENV).toBe('production');
    expect(api.SIGNUP_ENABLED).toBe('false');
    expect(api.REQUIRE_MFA).toBe('true');
    expect(api.TRUST_PROXY).toBe('1');
    // Plain connection only to the host "db" of the internal network (env.ts refuses any other host).
    expect(api.DATABASE_SSL).toBe('disable');
    expect(api.DATABASE_URL).toMatch(/^postgres:\/\/efficio:[^@]+@db:5432\/efficio$/);
    for (const key of ['POSTGRES_PASSWORD', 'EFFICIO_OWNER_DB_PASSWORD', 'EFFICIO_DB_PASSWORD']) expect(api).not.toHaveProperty(key);
    expect(JSON.stringify(api)).not.toContain('efficio_owner');
    // Only the one-shot services use the owner (DDL); the grants file runs as the owner too.
    expect(c.services.migrate!.environment!.DATABASE_URL).toMatch(/^postgres:\/\/efficio_owner:/);
    expect(c.services.grants!.environment!.PGUSER).toBe('efficio_owner');
    expect(Object.keys(c.services.caddy!.environment ?? {}).sort()).toEqual(['ACME_EMAIL', 'DOMAIN']);
  });

  it('FIXED B5: long-running containers have a CPU limit (1 vCPU shared with sshd)', () => {
    for (const name of LONG_RUNNING) {
      const s = compose().services[name]!;
      expect(s.cpus ?? s.deploy?.resources?.limits?.cpus, name).toBeTruthy();
    }
  });

  it('FIXED B2: PostgreSQL never writes bind parameters (personal data) of slow queries to its log', () => {
    // log_min_duration_statement=2000 logs the statement AND its parameters (log_parameter_max_length
    // defaults to -1, i.e. in full) in the db container log.
    expect(compose().services.db!.command).toContain('log_parameter_max_length=0');
  });

  it('FIXED B6: published ports bound to IPv4, or IPv6 enabled on the edge network (real client IP)', () => {
    // Without either, docker-proxy also listens on [::]:80/443 and every IPv6 client reaches the API as the
    // bridge gateway: one rate-limit bucket for all of them, no real IP in the audit trail.
    const c = compose();
    const ipv4Only = c.services.caddy!.ports!.every((p) => p.host_ip === '0.0.0.0');
    expect(ipv4Only || c.networks.borda?.enable_ipv6 === true).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------
// Caddy: TLS, security headers, redirects and the access log
// ------------------------------------------------------------------------------------------------

describe('Caddyfile', () => {
  const caddy = read('deploy/Caddyfile');
  /** `handle` blocks with one level of nested braces. */
  const handles = [...caddy.matchAll(/^\thandle[^{\n]*\{\n((?:[^{}]|\{[^{}]*\})*)\n\t\}/gm)].map((m) => m[0]);
  const header = (name: string): string => caddy.match(new RegExp(`^\\s*${name} "([^"]+)"`, 'm'))?.[1] ?? '';

  it('admin API off, HTTP/1.1 and HTTP/2 only, no TLS downgrade, plain HTTP only for the loopback health check', () => {
    expect(caddy).toMatch(/^\tadmin off$/m);
    expect(caddy).toMatch(/^\t\tprotocols h1 h2$/m);
    // Caddy's defaults: TLS 1.2+ with AEAD suites only. Nothing may lower them.
    expect(caddy).not.toMatch(/\btls1\.[01]\b|\bciphers\b|\binsecure_skip_verify\b/);
    const sites = [...caddy.matchAll(/^(\S[^\n]*?) \{$/gm)].map((m) => m[1]);
    expect(sites).toEqual(['(seguranca)', 'www.{$DOMAIN}', '{$DOMAIN}', 'http://:8081']);
    expect(caddy).toMatch(/http:\/\/:8081 \{\n\tbind 127\.0\.0\.1\n\trespond \/healthz "ok" 200\n\}/);
  });

  it('headers: HSTS of 1 year or more with subdomains, nosniff, anti-framing, referrer and permissions policies, CSP from the build', () => {
    const hsts = header('Strict-Transport-Security');
    expect(Number(hsts.match(/max-age=(\d+)/)?.[1])).toBeGreaterThanOrEqual(31_536_000);
    expect(hsts).toContain('includeSubDomains');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('Referrer-Policy')).toMatch(/^(same-origin|no-referrer|strict-origin(-when-cross-origin)?)$/);
    expect(header('Permissions-Policy')).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/);
    expect(caddy).toMatch(/^\timport \/etc\/caddy\/csp\.caddy$/m);
  });

  it('every block that serves files sends the headers; www redirects permanently to the apex over HTTPS; no Server banner', () => {
    const fileBlocks = handles.filter((h) => h.includes('file_server'));
    expect(fileBlocks).toHaveLength(2);
    for (const h of fileBlocks) expect(h).toContain('import seguranca');
    expect(caddy).toMatch(/www\.\{\$DOMAIN\} \{\n\timport seguranca\n\theader -Server\n\tredir https:\/\/\{\$DOMAIN\}\{uri\} permanent\n\}/);
    const api = handles.find((h) => h.includes('reverse_proxy'))!;
    expect(api).toMatch(/reverse_proxy api:3333/);
    expect(api).toContain('header_down -Server');
    expect(api).toContain('header_down -X-Powered-By');
    expect(api).toMatch(/max_size 15MB/);
  });

  it('access log: no cookies, authorization, user agent, referer or forwarded IPs; IPs truncated; tokens and querystrings masked', () => {
    for (const h of ['User-Agent', 'Referer', 'Cookie', 'Authorization', 'X-Forwarded-For']) {
      expect(caddy).toContain(`request>headers>${h} delete`);
    }
    expect(caddy).toContain('resp_headers>Set-Cookie delete');
    for (const field of ['remote_ip', 'client_ip']) {
      expect(caddy).toMatch(new RegExp(`request>${field} ip_mask \\{\\n\\t+ipv4 24\\n\\t+ipv6 48\\n\\t+\\}`));
    }
    const rules = [...caddy.matchAll(/request>uri regexp "([^"]+)" "([^"]+)"/g)].map((m) => ({
      re: new RegExp(m[1]!),
      // Go's ${1} is JavaScript's $1.
      to: m[2]!.replace(/\$\{(\d+)\}/g, '$$$1'),
    }));
    const mask = (uri: string) => rules.reduce((u, r) => u.replace(r.re, r.to), uri);
    expect(mask('/o/AbC123_tok-en')).toBe('/o/***');
    expect(mask('/convite/tok')).toBe('/convite/***');
    expect(mask('/api/public/onboarding/tok/confirm')).toBe('/api/public/onboarding/***/confirm');
    expect(mask('/api/invites/tok/accept')).toBe('/api/invites/***/accept');
    expect(mask('/api/open-finance/webhooks/pluggy/s3cr3t')).toBe('/api/open-finance/webhooks/pluggy/***');
    expect(mask('/api/reports/receipts?from=2026-01-01&q=Fulano')).toBe('/api/reports/receipts?***');
    expect(mask('/api/clients')).toBe('/api/clients');
  });

  it('every public page of the web app that carries a token in the path is masked in the log', () => {
    const routes = read('apps/web/src/app/routes.tsx');
    const tokenPages = [...routes.matchAll(/path: '\/([\w-]+)\/:token'/g)].map((m) => m[1]!);
    expect(tokenPages.length).toBeGreaterThan(0);
    const alternatives = caddy.match(/request>uri regexp "\^\/\(([^)]+)\)/)![1]!.split('|');
    for (const page of tokenPages) expect(alternatives, page).toContain(page);
  });

  it('the two regexp filters on request>uri need Caddy 2.11+ (older versions keep only the last one: tokens unmasked)', () => {
    // Caddy 2.11 merges repeated regexp filters of one field into multi_regexp (httpcaddyfile
    // filterencoder.go); up to 2.10 the second silently replaced the first.
    // Two per logger: the site access log and the default logger (errors, B4), both with the same filter.
    const filters = caddy.split('format filter').slice(1);
    expect(filters).toHaveLength(2);
    for (const block of filters) expect(block.split(/\n\t*\}\n/)[0]!.match(/request>uri regexp/g)).toHaveLength(2);
    const [major, minor] = read('deploy/web.Dockerfile').match(/^FROM caddy:(\d+)\.(\d+)\./m)!.slice(1).map(Number);
    expect(major! > 2 || (major === 2 && minor! >= 11)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------
// CSP header generated from the production build (deploy/csp-header.mjs)
// ------------------------------------------------------------------------------------------------

describe('CSP header (deploy/csp-header.mjs)', () => {
  const generator = path.join(SISTEMA, 'deploy/csp-header.mjs');
  const runGenerator = (policy: string): { r: SpawnSyncReturns<string>; out: string } => {
    const dir = sandbox();
    const html = path.join(dir, 'index.html');
    const out = path.join(dir, 'csp.caddy');
    writeFileSync(html, `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head></html>`);
    const r = spawnSync(process.execPath, [generator, html, out], { encoding: 'utf8' });
    return { r, out: existsSync(out) ? readFileSync(out, 'utf8') : '' };
  };

  it('keeps scripts strict (hashes only), frames nothing and cannot be framed', async () => {
    // The same function vite.config.ts uses to inject the <meta> into dist/index.html.
    const csp = (await import(path.join(SISTEMA, 'apps/web/src/lib/csp.ts'))) as {
      contentSecurityPolicy: (o: { scriptHashes: string[] }) => string;
      THEME_SCRIPT_HASH: string;
    };
    const { r, out } = runGenerator(csp.contentSecurityPolicy({ scriptHashes: [csp.THEME_SCRIPT_HASH] }));
    expect(r.status, r.stderr).toBe(0);
    const policy = out.match(/^header Content-Security-Policy "([^"]+)"\n$/)![1]!;
    const directive = (name: string) => policy.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';
    expect(directive('script-src')).toMatch(/^script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')+$/);
    expect(policy).not.toMatch(/'unsafe-eval'|'wasm-unsafe-eval'/);
    expect(directive('default-src')).toBe("default-src 'self'");
    expect(directive('object-src')).toBe("object-src 'none'");
    expect(directive('base-uri')).toBe("base-uri 'self'");
    expect(directive('form-action')).toBe("form-action 'self'");
    expect(directive('frame-src')).toBe("frame-src 'none'");
    expect(directive('frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(policy.split('; ')).toContain('upgrade-insecure-requests');
  });

  it('refuses a policy that could break out of the Caddyfile, or one without frame-src', () => {
    // frame-src itself is rewritten to 'none', so the payload goes into another directive.
    expect(runGenerator("default-src 'self'} respond 200 {; frame-src 'none'").r.status).not.toBe(0);
    expect(runGenerator("default-src 'self'; script-src 'self'").r.status).not.toBe(0);
  });

  it('the web image fails the build on source maps and installs the generated header', () => {
    const dockerfile = read('deploy/web.Dockerfile');
    expect(dockerfile).toMatch(/find apps\/web\/dist -name '\*\.map'[^\n]*exit 1/);
    expect(dockerfile).toContain('node deploy/csp-header.mjs apps/web/dist/index.html /repo/csp.caddy');
    expect(dockerfile).toContain('COPY --from=build --chmod=0644 /repo/csp.caddy /etc/caddy/csp.caddy');
  });
});

// ------------------------------------------------------------------------------------------------
// Images
// ------------------------------------------------------------------------------------------------

describe('Dockerfiles', () => {
  const files = ['apps/api/Dockerfile', 'deploy/web.Dockerfile'];

  it.each(files)('%s: frontend and base images pinned by digest, numeric non-root user, health check, frozen lockfile, no secrets', (file) => {
    const df = read(file);
    expect(df).toMatch(/^# syntax=docker\/dockerfile:[\d.]+@sha256:[0-9a-f]{64}$/m);
    const froms = [...df.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]!);
    const stages = new Set([...df.matchAll(/^FROM \S+ AS (\S+)/gm)].map((m) => m[1]!));
    for (const image of froms) if (!stages.has(image)) expect(image).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    const users = [...df.matchAll(/^USER (\S+)$/gm)].map((m) => m[1]!);
    expect(users.at(-1)).toMatch(/^[1-9]\d{3,}:[1-9]\d{3,}$/);
    expect(df).toMatch(/^HEALTHCHECK /m);
    expect(df).toContain('--frozen-lockfile');
    expect(df).not.toMatch(/^(ARG|ENV)\s+[^\n]*(SECRET|PASSWORD|TOKEN|MASTER_KEY|API_KEY)/im);
    expect(df).not.toMatch(/(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba)?sh\b/);
  });

  it('build contexts leave out secrets, git, CI and tests', () => {
    const root = read('.dockerignore');
    for (const entry of ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '.git', '.github', '.claude', '**/test', 'deploy']) {
      expect(root.split('\n')).toContain(entry);
    }
    const web = read('deploy/web.Dockerfile.dockerignore').split('\n');
    expect(web[web.findIndex((l) => !l.startsWith('#') && l.trim() !== '')]).toBe('**');
    for (const entry of ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc', '**/*.test.ts']) expect(web).toContain(entry);
  });

  it('PostgreSQL: one pinned image in production, CI and development', () => {
    const digest = /postgres:16[\w.-]*@sha256:[0-9a-f]{64}/;
    const prod = read('deploy/docker-compose.prod.yml').match(new RegExp(digest, 'g'))!;
    expect(new Set(prod).size).toBe(1);
    expect(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8').match(digest)?.[0]).toBe(prod[0]);
    expect(read('docker-compose.yml').match(digest)?.[0]).toBe(prod[0]);
  });
});

// ------------------------------------------------------------------------------------------------
// Shell scripts
// ------------------------------------------------------------------------------------------------

describe('deploy scripts', () => {
  it.each(SHELL_FILES)('%s: bash strict mode, no eval, no curl|sh, .env read without executing it', (file) => {
    const sh = read(file);
    expect(sh.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(sh.split('\n').slice(0, 20)).toContain('set -euo pipefail');
    expect(sh).not.toMatch(/^\s*eval\b|\beval\s+["$]/m);
    expect(sh).not.toMatch(/(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba)?sh\b/);
    expect(sh).not.toMatch(/^\s*(source|\.)\s+[^\n]*\.env\b/m);
  });

  it('every script is executable', () => {
    for (const file of SHELL_FILES) expect(mode(path.join(SISTEMA, file)) & 0o100, file).toBeTruthy();
  });

  it.skipIf(!HAS_SHELLCHECK)('shellcheck -S style finds nothing', () => {
    const r = spawnSync(SHELLCHECK, ['-S', 'style', ...SHELL_FILES], { cwd: SISTEMA, encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('FIXED B3: no password on a command line (the host reads /proc/<pid>/cmdline of every container)', () => {
    // db-init/10-efficio.sh runs `psql -v owner_pw="$EFFICIO_OWNER_DB_PASSWORD" -v api_pw=...` on the first start.
    for (const file of SHELL_FILES) expect(read(file), file).not.toMatch(/-v\s+\w+="\$\w*PASSWORD/);
  });
});

// ------------------------------------------------------------------------------------------------
// gerar-segredos.sh, run in a sandbox
// ------------------------------------------------------------------------------------------------

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) env[m[1]!] = m[2]!.replace(/^'(.*)'$/, '$1');
  }
  return env;
}

function secretsSandbox(extraEnv: Record<string, string> = {}) {
  const root = sandbox();
  const deploy = path.join(root, 'deploy');
  mkdirSync(path.join(deploy, 'scripts'), { recursive: true });
  copyFileSync(path.join(SISTEMA, 'deploy/scripts/gerar-segredos.sh'), path.join(deploy, 'scripts/gerar-segredos.sh'));
  const passFile = path.join(root, 'segredos', 'backup.senha');
  const run = () =>
    spawnSync('bash', [path.join(deploy, 'scripts/gerar-segredos.sh')], {
      encoding: 'utf8',
      // No terminal: every question takes its default.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '', HOME: root, BACKUP_PASSPHRASE_FILE: passFile, ...extraEnv },
    });
  return { root, envFile: path.join(deploy, '.env'), passFile, run };
}

describe.skipIf(!HAS_OPENSSL)('gerar-segredos.sh (sandbox)', () => {
  it('creates .env and the backup passphrase readable only by the owner, with random secrets of 256 bits or more', () => {
    const s = secretsSandbox();
    const r = s.run();
    expect(r.status, r.stderr).toBe(0);
    expect(mode(s.envFile)).toBe(0o600);
    expect(mode(s.passFile)).toBe(0o600);
    expect(mode(path.dirname(s.passFile))).toBe(0o700);
    const env = parseEnv(readFileSync(s.envFile, 'utf8'));
    const db = [env.POSTGRES_PASSWORD, env.EFFICIO_OWNER_DB_PASSWORD, env.EFFICIO_DB_PASSWORD];
    for (const pw of db) expect(pw).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(db).size).toBe(3);
    expect(env.JWT_SECRET).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(Buffer.from(env.ENCRYPTION_MASTER_KEY!, 'base64')).toHaveLength(32);
    expect(Buffer.from(readFileSync(s.passFile, 'utf8'), 'base64')).toHaveLength(32);
    expect(env.DOMAIN).toBe('efficio.com.br');
    expect(env.SMTP_PASSWORD).toBe('');
  });

  it('never overwrites an existing .env (a new master key would make the encrypted data unreadable)', () => {
    const s = secretsSandbox();
    expect(s.run().status).toBe(0);
    const before = readFileSync(s.envFile, 'utf8');
    const again = s.run();
    expect(again.status).toBe(1);
    expect(readFileSync(s.envFile, 'utf8')).toBe(before);
  });

  it('rejects shell or .env injection in the answers and an unknown e-mail provider', () => {
    const answers: Record<string, string>[] = [{ DOMAIN: 'efficio.com.br;touch pwned' }, { EMAIL: "a@b.com'\nJWT_SECRET=x" }, { PROVEDOR: 'outro' }];
    for (const extra of answers) {
      const s = secretsSandbox(extra);
      expect(s.run().status, JSON.stringify(extra)).toBe(1);
      expect(existsSync(s.envFile)).toBe(false);
      expect(existsSync(path.join(s.root, 'pwned'))).toBe(false);
    }
  });

  it('the .env it writes satisfies every ${VAR:?} of the compose file (SMTP_PASSWORD is filled in by hand)', () => {
    const s = secretsSandbox();
    expect(s.run().status).toBe(0);
    const env = parseEnv(readFileSync(s.envFile, 'utf8'));
    const yaml = read('deploy/docker-compose.prod.yml').replace(/^\s*#.*$/gm, '');
    const required = new Set([...yaml.matchAll(/\$\{(\w+):\?/g)].map((m) => m[1]!));
    required.delete('SMTP_PASSWORD');
    for (const name of required) expect(env[name], name).toBeTruthy();
    const example = parseEnv(read('deploy/.env.example'));
    for (const name of Object.keys(env)) expect(example, name).toHaveProperty(name);
  });
});

// ------------------------------------------------------------------------------------------------
// backup.sh and restaurar.sh, run in a sandbox with a fake docker CLI (real gpg)
// ------------------------------------------------------------------------------------------------

/** Marker of personal data inside the fake dump: must never reach the disk unencrypted. */
const MARKER = 'DADO-PESSOAL-EM-CLARO-9f8e7d';

const FAKE_DOCKER = [
  '#!/usr/bin/env bash',
  '# Fake docker CLI: records every call and emulates pg_dump/pg_restore/psql of the db container.',
  'printf "%s\\n" "$*" >>"$FAKE_DOCKER_LOG"',
  'args=" $* "',
  'case "$args" in',
  '  *" pg_dump "*) printf "PGDMP %s\\n" "$FAKE_DUMP_MARKER" ;;',
  '  *" pg_restore "*"--list"*)',
  '    data="$(cat)"; [[ "$data" == PGDMP* ]] || exit 1',
  '    [[ "${FAKE_DUMP_NO_USERS:-}" == 1 ]] || echo "215; 0 16400 TABLE DATA public users postgres" ;;',
  '  *" pg_restore "*) data="$(cat)"; [[ "$data" == PGDMP* ]] || exit 1 ;;',
  '  *" psql "*) cat >/dev/null; echo " usuários | 1" ;;',
  'esac',
  'exit 0',
  '',
].join('\n');

function backupSandbox() {
  const root = sandbox();
  const deploy = path.join(root, 'deploy');
  mkdirSync(path.join(deploy, 'scripts'), { recursive: true });
  mkdirSync(path.join(deploy, 'sql'), { recursive: true });
  for (const f of ['backup.sh', 'restaurar.sh']) copyFileSync(path.join(SISTEMA, 'deploy/scripts', f), path.join(deploy, 'scripts', f));
  copyFileSync(path.join(SISTEMA, 'deploy/sql/grants-api.sql'), path.join(deploy, 'sql/grants-api.sql'));
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, 'bin/docker'), FAKE_DOCKER);
  chmodSync(path.join(root, 'bin/docker'), 0o755);
  const backups = path.join(root, 'backups');
  const passFile = path.join(root, 'segredos/backup.senha');
  mkdirSync(path.dirname(passFile), { mode: 0o700 });
  writeFileSync(passFile, spawnSync('openssl', ['rand', '-base64', '32'], { encoding: 'utf8' }).stdout.trim(), { mode: 0o600 });
  writeFileSync(
    path.join(deploy, '.env'),
    [`BACKUP_DIR=${backups}`, `BACKUP_PASSPHRASE_FILE=${passFile}`, 'RCLONE_REMOTE=', 'BACKUP_PING_URL=', ''].join('\n'),
    { mode: 0o600 },
  );
  const log = path.join(root, 'docker.log');
  const env = {
    PATH: `${path.join(root, 'bin')}:${process.env.PATH ?? ''}`,
    HOME: root,
    TMPDIR: root,
    FAKE_DOCKER_LOG: log,
    FAKE_DUMP_MARKER: MARKER,
  };
  const run = (script: string, args: string[] = [], input = '', extra: Record<string, string> = {}) =>
    spawnSync('bash', [path.join(deploy, 'scripts', script), ...args], { encoding: 'utf8', input, env: { ...env, ...extra } });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const gpg = (args: string[]) => {
    const home = mkdtempSync(path.join(root, 'g'));
    try {
      return spawnSync('gpg', ['--batch', '--quiet', '--pinentry-mode', 'loopback', '--passphrase-file', passFile, ...args], {
        env: { ...env, GNUPGHOME: home },
      });
    } finally {
      spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env: { ...env, GNUPGHOME: home }, stdio: 'ignore' });
    }
  };
  return { root, backups, daily: path.join(backups, 'diarios'), hourly: path.join(backups, 'horarios'), run, calls, gpg };
}

describe.skipIf(!HAS_GPG || !HAS_OPENSSL)('backup and restore (sandbox, fake docker, real gpg)', () => {
  it('backup: AES-256 with salted iterated S2K and integrity check, 0600 inside 0700, nothing in clear on disk, keeps 14 dailies', () => {
    const b = backupSandbox();
    mkdirSync(b.daily, { recursive: true });
    for (let d = 1; d <= 20; d++) writeFileSync(path.join(b.daily, `efficio-2025-01-${String(d).padStart(2, '0')}_0230.dump.gpg`), 'antigo');
    const r = b.run('backup.sh');
    expect(r.status, r.stderr).toBe(0);

    const files = readdirSync(b.daily).sort();
    expect(files).toHaveLength(14);
    expect(files).not.toContain('efficio-2025-01-07_0230.dump.gpg');
    const fresh = path.join(b.daily, files.at(-1)!);
    expect(fresh).toMatch(/efficio-\d{4}-\d{2}-\d{2}_\d{4}\.dump\.gpg$/);
    expect(mode(fresh)).toBe(0o600);
    for (const dir of [b.backups, b.hourly, b.daily, path.join(b.backups, 'semanais')]) expect(mode(dir)).toBe(0o700);
    expect(readdirSync(b.hourly)).toEqual([files.at(-1)]);
    expect(files.some((f) => f.endsWith('.parcial'))).toBe(false);
    for (const f of files) expect(readFileSync(path.join(b.daily, f)).includes(MARKER), f).toBe(false);

    // OpenPGP packets: SKESK with cipher 9 (AES-256), S2K mode 3 (salted + iterated) over SHA-256/512,
    // then an integrity-protected data packet (MDC or AEAD).
    const packets = b.gpg(['--list-packets', fresh]).stdout.toString();
    expect(packets).toMatch(/:symkey enc packet: version \d+, cipher 9, aead \d+, s2k 3, hash (8|10)/);
    expect(packets).toMatch(/mdc_method: 2|:aead encrypted packet:/);
    expect(b.gpg(['--decrypt', fresh]).stdout.toString()).toBe(`PGDMP ${MARKER}\n`);
    expect(b.calls()).toContain(`compose -f ${path.join(b.root, 'deploy/docker-compose.prod.yml')} --project-directory ${path.join(b.root, 'deploy')} exec -T db pg_dump -U postgres -d efficio --format=custom --compress=6`);
  });

  it('backup every 4 hours (02/12/2026): later runs of the day stay in horarios/ (last 18); only the first becomes the daily', () => {
    const b = backupSandbox();
    const today = spawnSync('date', ['+%F'], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(b.daily, { recursive: true });
    mkdirSync(b.hourly, { recursive: true });
    writeFileSync(path.join(b.daily, `efficio-${today}_0000.dump.gpg`), 'primeiro do dia');
    for (let h = 1; h <= 20; h++) writeFileSync(path.join(b.hourly, `efficio-2025-01-${String(h).padStart(2, '0')}_0230.dump.gpg`), 'antigo');
    const r = b.run('backup.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(b.daily)).toEqual([`efficio-${today}_0000.dump.gpg`]);
    const hourly = readdirSync(b.hourly).sort();
    expect(hourly).toHaveLength(18);
    expect(hourly.at(-1)).toMatch(new RegExp(`^efficio-${today}_\\d{4}\\.dump\\.gpg$`));
    expect(b.calls().some((c) => c.includes('run --rm -T migrate'))).toBe(false);
  });

  it('restore without a file takes the newest backup of horarios/ or diarios/', () => {
    const b = backupSandbox();
    expect(b.run('backup.sh').status).toBe(0);
    const newest = readdirSync(b.hourly)[0]!;
    writeFileSync(path.join(b.daily, 'efficio-2000-01-01_0230.dump.gpg'), 'antigo');
    const before = b.calls().length;
    expect(b.run('restaurar.sh', ['--teste'], 'SIM\n').status).toBe(0);
    expect(newest).toMatch(/^efficio-\d{4}/);
    expect(b.calls().slice(before).some((c) => c.includes('pg_restore'))).toBe(true);
  });

  it('backup: a dump without the users table is discarded and leaves nothing behind', () => {
    const b = backupSandbox();
    const r = b.run('backup.sh', [], '', { FAKE_DUMP_NO_USERS: '1' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('descartado');
    expect(readdirSync(b.daily)).toEqual([]);
    expect(readdirSync(b.hourly)).toEqual([]);
  });

  it('backup: refuses to run without the passphrase file (never writes an unencrypted dump)', () => {
    const b = backupSandbox();
    rmSync(path.join(b.root, 'segredos/backup.senha'));
    expect(b.run('backup.sh').status).toBe(1);
    expect(b.calls().some((c) => c.includes('pg_dump'))).toBe(false);
  });

  it('restore --teste: restores into a NEW database, reapplies the API grants and drops it; the database in use is never touched', () => {
    const b = backupSandbox();
    expect(b.run('backup.sh').status).toBe(0);
    const before = b.calls().length;
    const r = b.run('restaurar.sh', ['--teste'], 'SIM\n');
    expect(r.status, r.stderr).toBe(0);
    const calls = b.calls().slice(before);
    const restore = calls.find((c) => c.includes('pg_restore'))!;
    expect(restore).toMatch(/pg_restore -U postgres -d efficio_restaurado_\d{8}_\d{6} --exit-on-error$/);
    expect(calls.some((c) => c.includes('SET ROLE efficio_owner') && c.includes('-d efficio_restaurado_'))).toBe(true);
    expect(calls.join('\n')).not.toMatch(/RENAME|pg_terminate_backend|\bstop api\b/);
    expect(calls.at(-1)).toMatch(/DROP DATABASE "efficio_restaurado_\d{8}_\d{6}"/);
  });

  it('restore: a tampered backup is refused and the half-restored database is dropped', () => {
    const b = backupSandbox();
    expect(b.run('backup.sh').status).toBe(0);
    const original = path.join(b.daily, readdirSync(b.daily)[0]!);
    const tampered = path.join(b.root, 'adulterado.dump.gpg');
    const bytes = readFileSync(original);
    bytes[bytes.length - 5] = bytes[bytes.length - 5]! ^ 0xff;
    writeFileSync(tampered, bytes);
    const before = b.calls().length;
    const r = b.run('restaurar.sh', ['--teste', tampered], 'SIM\n');
    expect(r.status).not.toBe(0);
    const calls = b.calls().slice(before);
    expect(calls.at(-1)).toMatch(/DROP DATABASE IF EXISTS "efficio_restaurado_/);
    expect(calls.join('\n')).not.toMatch(/RENAME|REASSIGN/);
  });

  it('restore: nothing happens without the typed confirmation', () => {
    const b = backupSandbox();
    expect(b.run('backup.sh').status).toBe(0);
    const before = b.calls().length;
    expect(b.run('restaurar.sh', [], 'sim\n').status).toBe(1);
    expect(b.calls().slice(before)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// install.sh (server preparation) and the systemd units, read statically
// ------------------------------------------------------------------------------------------------

describe('install.sh and systemd', () => {
  const install = read('deploy/scripts/install.sh');
  const sshd = install.match(/sshd_config\.d\/00-efficio\.conf <<EOF\n([\s\S]*?)\nEOF/)?.[1] ?? '';
  const sshdOption = (name: string) => sshd.match(new RegExp(`^${name} (.+)$`, 'm'))?.[1];

  it('SSH: key only, no root, no password, few tries, only the efficio user; checked with sshd -t and applied only when a key exists', () => {
    expect(sshdOption('PermitRootLogin')).toBe('no');
    expect(sshdOption('PasswordAuthentication')).toBe('no');
    expect(sshdOption('KbdInteractiveAuthentication')).toBe('no');
    expect(sshdOption('AuthenticationMethods')).toBe('publickey');
    expect(Number(sshdOption('MaxAuthTries'))).toBeLessThanOrEqual(3);
    expect(sshdOption('AllowUsers')).toBe('$USUARIO');
    expect(sshdOption('X11Forwarding')).toBe('no');
    // "00-": read before 50-cloud-init.conf; in sshd the first value wins.
    expect(install).toMatch(/if \[\[ -s "\/home\/\$USUARIO\/\.ssh\/authorized_keys" \]\]; then\n\s+# 00-/);
    expect(install.indexOf('sshd -t')).toBeGreaterThan(install.indexOf('00-efficio.conf'));
    expect(install.indexOf('sshd -t')).toBeLessThan(install.indexOf('systemctl reload ssh'));
  });

  it('firewall: deny incoming, only 22 (rate limited), 80 and 443; fail2ban on sshd through journald', () => {
    expect(install).toContain('ufw default deny incoming');
    const rules = [...install.matchAll(/^ufw (allow|limit) (\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(rules).toEqual(['limit 22/tcp', 'allow 80/tcp', 'allow 443/tcp']);
    expect(install).toContain('ufw --force enable');
    const jail = install.match(/efficio-sshd\.local <<'EOF'\n([\s\S]*?)\nEOF/)![1]!;
    expect(jail).toMatch(/^\[sshd\]\nenabled\s+= true\nbackend\s+= systemd/);
    expect(install).toContain('python3-systemd');
  });

  it('automatic security updates with nightly reboot; Docker repository key checked by fingerprint; daemon with no-new-privileges and capped logs', () => {
    expect(install).toContain('APT::Periodic::Unattended-Upgrade "1";');
    expect(install).toContain('Unattended-Upgrade::Automatic-Reboot "true";');
    expect(install).toMatch(/systemctl enable --now unattended-upgrades/);
    expect(install).toMatch(/DOCKER_GPG_FPR=9DC858229FC7DD38854AE2D88D81803C0EBFCD88/);
    expect(install).toMatch(/if \[\[ "\$fpr" != "\$DOCKER_GPG_FPR" \]\]; then\n\s+rm -f \/etc\/apt\/keyrings\/docker\.asc/);
    expect(install).toContain('signed-by=/etc/apt/keyrings/docker.asc');
    const daemon = JSON.parse(install.match(/daemon\.json <<'EOF'\n([\s\S]*?)\nEOF/)![1]!) as Record<string, unknown>;
    expect(daemon['no-new-privileges']).toBe(true);
    expect(daemon['log-opts']).toEqual({ 'max-size': '10m', 'max-file': '5' });
  });

  it('FIXED M1: Docker Engine, containerd and runc (download.docker.com) are in the automatic updates', () => {
    // Ubuntu's 50unattended-upgrades only allows the distro's -security/ESM origins.
    expect(install).toMatch(/Allowed-Origins[\s\S]*Docker|Origins-Pattern[\s\S]*Docker/);
  });

  it('FIXED M1: the guide does not claim that Dependabot updates the Docker Engine of the server', () => {
    expect(read('docs/deploy-hostinger.md')).not.toMatch(/O Docker e as imagens base[^.]*Dependabot/);
  });

  it('FIXED B1: SSH limited to modern algorithms, and the effective configuration checked with sshd -T', () => {
    expect(sshdOption('KexAlgorithms')).toBeTruthy();
    expect(sshdOption('MACs')).toBeTruthy();
    expect(install).toMatch(/sshd -T/);
  });

  it('backup unit: runs as efficio (not root) with no-new-privileges, private /tmp and read-only system; timer catches up after downtime', () => {
    const unit = read('deploy/systemd/efficio-backup.service');
    for (const line of ['User=efficio', 'NoNewPrivileges=yes', 'PrivateTmp=yes', 'ProtectSystem=strict']) expect(unit.split('\n')).toContain(line);
    const timer = read('deploy/systemd/efficio-backup.timer');
    expect(timer).toContain('Persistent=true');
    expect(timer).toMatch(/OnCalendar=\*-\*-\* 02,06,10,14,18,22:30:00 America\/Sao_Paulo/);
  });

  it('database roles: owner and API login are not superusers; the API login does not inherit and has timeouts; PUBLIC loses CONNECT', () => {
    const init = read('deploy/db-init/10-efficio.sh');
    expect(init).toMatch(/CREATE ROLE efficio_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(init).toMatch(/CREATE ROLE efficio LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(init).toContain("ALTER ROLE efficio SET statement_timeout = '30s';");
    expect(init).toContain("ALTER ROLE efficio SET idle_in_transaction_session_timeout = '60s';");
    expect(init).toContain('REVOKE ALL ON DATABASE efficio FROM PUBLIC;');
    const grants = read('deploy/sql/grants-api.sql');
    expect(grants).toContain('GRANT SELECT, INSERT ON audit_logs TO efficio;');
    expect(grants).not.toMatch(/\b(transactions|contacts|accounts|tasks)\b[^;]*TO efficio/);
  });
});

// ------------------------------------------------------------------------------------------------
// Publishing guides (the owner is not technical: the steps themselves must lead to a safe server)
// ------------------------------------------------------------------------------------------------

describe('publishing guides', () => {
  const longGuide = read('docs/deploy-hostinger.md');
  const shortGuide = read('docs/publicar-passo-a-passo.md');

  it('2FA on the accounts that control the server and the domain, secrets kept offline, second session before closing root, restore test', () => {
    for (const guide of [longGuide, shortGuide]) {
      expect(guide).toMatch(/verificação em duas etapas[^\n]*Hostinger[^\n]*registro\.br|Hostinger[^\n]*registro\.br[^\n]*duas etapas/);
      expect(guide).toMatch(/chave mestra/);
      expect(guide).toContain('restaurar.sh --teste');
      expect(guide).toMatch(/(abra outro PowerShell|abra OUTRA)[^\n]*|antes de fechar a janela do root/i);
    }
    expect(longGuide).toMatch(/Test-NetConnection IP-DO-VPS -Port 5432/);
    expect(longGuide).toMatch(/Não crie AAAA/);
  });

  it('FIXED M2: the SSH key (equivalent to root on the server) is created with a passphrase', () => {
    // deploy-hostinger.md says "Enter em tudo" for ssh-keygen; publicar-passo-a-passo.md says nothing.
    expect(longGuide).not.toMatch(/Enter em tudo/);
    expect(shortGuide).toMatch(/frase-senha/);
  });
});

// ------------------------------------------------------------------------------------------------
// Supply chain: CI, Dependabot and pnpm
// ------------------------------------------------------------------------------------------------

describe('supply chain', () => {
  const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8');

  it('GitHub Actions: no default token permissions, actions pinned by SHA, no pull_request_target, checkout without credentials, verified downloads', () => {
    expect(ci).toMatch(/^permissions: \{\}$/m);
    expect(ci).not.toMatch(/^\s*pull_request_target\s*:/m);
    expect(ci).not.toMatch(/permissions:\s*\n\s+\w+: write/);
    const uses = [...ci.matchAll(/^\s+- uses: (\S+)(.*)$/gm)];
    expect(uses.length).toBeGreaterThan(0);
    for (const [, ref, comment] of uses) {
      expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      expect(comment).toMatch(/# v\d/);
    }
    const checkouts = uses.filter(([, ref]) => ref!.startsWith('actions/checkout@')).length;
    expect(ci.match(/persist-credentials: false/g)).toHaveLength(checkouts);
    expect(ci.match(/curl -sSfL/g)?.length).toBe(ci.match(/sha256sum -c -/g)?.length);
  });

  it('Dependabot watches the action SHAs, the image digests (Dockerfiles and compose) and npm', () => {
    const dependabot = readFileSync(path.join(REPO, '.github/dependabot.yml'), 'utf8');
    for (const eco of ['github-actions', 'docker', 'docker-compose', 'npm']) expect(dependabot).toContain(`package-ecosystem: ${eco}`);
    expect(dependabot).toContain('/sistema/deploy');
  });

  it('pnpm: pinned with hash, only esbuild may run install scripts, 24 h minimum release age, no git or tarball dependencies', () => {
    const pkg = JSON.parse(read('package.json')) as { packageManager: string };
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/);
    const ws = read('pnpm-workspace.yaml');
    expect(ws).toMatch(/onlyBuiltDependencies:\n {2}- esbuild\n(?! {2}-)/);
    expect(ws).toMatch(/^strictDepBuilds: true$/m);
    expect(Number(ws.match(/^minimumReleaseAge: (\d+)$/m)?.[1])).toBeGreaterThanOrEqual(1440);
    expect(ws).toMatch(/^blockExoticSubdeps: true$/m);
    expect(ws).toMatch(/^trustPolicy: no-downgrade$/m);
    const lock = read('pnpm-lock.yaml');
    expect(lock).toMatch(/^lockfileVersion: '9\.0'$/m);
    expect(lock).not.toMatch(/tarball:|git\+|codeload\.github\.com/);
  });
});

// ------------------------------------------------------------------------------------------------
// Auditoria 02/12/2026 (security-producao-vps + security-infra-supply-chain): só o que mudou desde
// 74b060a — backup a cada 4 horas (horarios/diarios/semanais), backup antes da atualização, Google Drive
// (GOOGLE_CLIENT_ID/SECRET, saída para oauth2/www.googleapis.com), entregas (/d/<token>) e os agendadores.
// `it.fails` = achado aberto: afirma a propriedade desejada e falha até a correção.
// ------------------------------------------------------------------------------------------------

/** Fake docker with a slow pg_dump (DUMP_SLEEP seconds between the two halves; TAG marks the run). */
const FAKE_DOCKER_SLOW = [
  '#!/usr/bin/env bash',
  'printf "%s\\n" "$*" >>"$FAKE_DOCKER_LOG"',
  'args=" $* "',
  'case "$args" in',
  '  *" pg_dump "*) printf "PGDMP %s-1\\n" "${TAG:-x}"; sleep "${DUMP_SLEEP:-0}"; printf "PGDMP %s-2\\n" "${TAG:-x}" ;;',
  '  *" pg_restore "*"--list"*) data="$(cat)"; [[ "$data" == PGDMP* ]] || exit 1; echo "215; 0 16400 TABLE DATA public users postgres" ;;',
  '  *" pg_restore "*) data="$(cat)"; [[ "$data" == PGDMP* ]] || exit 1 ;;',
  '  *" psql "*) cat >/dev/null; echo " usuários | 1" ;;',
  'esac',
  'exit 0',
  '',
].join('\n');

/** Logger blocks of the Caddyfile: each `format filter` with its own request>uri rules. */
function caddyLoggers(caddy: string): { name: string; mask: (uri: string) => string }[] {
  return [...caddy.matchAll(/\n(\t*)log( default)? \{\n([\s\S]*?)\n\1\}/g)].map((m) => {
    const rules = [...m[3]!.matchAll(/request>uri regexp "([^"]+)" "([^"]+)"/g)].map((r) => ({
      re: new RegExp(r[1]!),
      to: r[2]!.replace(/\$\{(\d+)\}/g, '$$$1'),
    }));
    return { name: m[2] ? 'log default (erros)' : 'log do site (acesso)', mask: (uri: string) => rules.reduce((u, r) => u.replace(r.re, r.to), uri) };
  });
}

describe('auditoria 02/12/2026 — backup a cada 4 h, Google Drive, entregas e agendadores', () => {
  const caddy = read('deploy/Caddyfile');

  it('Caddy: há os dois loggers e ambos tiram a querystring do callback OAuth do Google (code/state nunca no log)', () => {
    const loggers = caddyLoggers(caddy);
    expect(loggers.map((l) => l.name).sort()).toEqual(['log default (erros)', 'log do site (acesso)']);
    for (const l of loggers) {
      expect(l.mask('/api/public/drive/google/callback?code=4/0AQSTgQ-segredo&state=ws.user.1.n.mac&scope=x'), l.name).toBe(
        '/api/public/drive/google/callback?***',
      );
      expect(l.mask('/api/public/drive/google/callback?error=access_denied&state=s'), l.name).toBe('/api/public/drive/google/callback?***');
    }
  });

  it('CORRIGIDO P1 (Média): o log de ACESSO do site não mascara o token das entregas (/d/<token>, /api/public/deliveries/<token>)', () => {
    // Só o `log default` (linha 20) ganhou `d` e `api/public/deliveries`; o `log` do site (linha 75), que
    // registra TODA requisição, ficou com a regra antiga. O token vale 30 dias e abre os documentos do
    // cliente; no banco só existe o hash (token_hash), então o log é a única cópia em claro no servidor.
    // Os testes antigos não pegaram: um aplica as regras dos dois loggers juntas, o outro lê só a primeira.
    for (const l of caddyLoggers(caddy)) {
      expect(l.mask('/d/Tok3n_secreto-30dias'), l.name).toBe('/d/***');
      expect(l.mask('/api/public/deliveries/Tok3n_secreto-30dias'), l.name).toBe('/api/public/deliveries/***');
      expect(l.mask('/api/public/deliveries/Tok3n_secreto-30dias/files/0b7c6a3e-1111-4222-8333-944445555666'), l.name).toBe(
        '/api/public/deliveries/***/files/0b7c6a3e-1111-4222-8333-944445555666',
      );
    }
  });

  it('API: o log de requisição redige code/state do callback do Google (só chaves conhecidas mantêm valor)', async () => {
    const { sanitizeUrl } = (await import('../src/lib/log')) as { sanitizeUrl: (u: string) => string };
    const out = sanitizeUrl('/api/public/drive/google/callback?code=4/0AQSTgQ-segredo&state=ws.user.1.n.mac');
    expect(out).not.toContain('segredo');
    expect(out).not.toContain('mac');
    expect(out).toBe('/api/public/drive/google/callback?code=[redacted]&state=[redacted]');
  });

  it('CORRIGIDO P2 (Média): o log de requisição da API (pino, nível info) grava o token das entregas em claro', async () => {
    // apps/api/src/lib/log.ts sanitizeUrl mascara convites, onboarding e webhooks, mas não /public/deliveries/.
    // Com LOG_LEVEL=info, cada abertura e cada download do link entra no `docker compose logs api`.
    const { sanitizeUrl } = (await import('../src/lib/log')) as { sanitizeUrl: (u: string) => string };
    expect(sanitizeUrl('/api/public/deliveries/Tok3n_secreto-30dias')).not.toContain('Tok3n_secreto');
    expect(sanitizeUrl('/api/public/deliveries/Tok3n_secreto-30dias/files/0b7c6a3e-1111-4222-8333-944445555666')).not.toContain('Tok3n_secreto');
  });

  describe.skipIf(!HAS_GPG || !HAS_OPENSSL)('backup.sh (sandbox, docker falso, gpg real)', () => {
    /** Sandbox with fake rclone (always fails) and fake curl (records the monitor pings). */
    function withRemote() {
      const b = backupSandbox();
      const bin = path.join(b.root, 'bin');
      const pings = path.join(b.root, 'pings.log');
      writeFileSync(path.join(bin, 'rclone'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${b.root}/rclone.log"\nexit 1\n`);
      writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${pings}"\nexit 0\n`);
      chmodSync(path.join(bin, 'rclone'), 0o755);
      chmodSync(path.join(bin, 'curl'), 0o755);
      const envFile = path.join(b.root, 'deploy/.env');
      writeFileSync(
        envFile,
        readFileSync(envFile, 'utf8').replace('RCLONE_REMOTE=', 'RCLONE_REMOTE=gdrive:Efficio-backups').replace('BACKUP_PING_URL=', 'BACKUP_PING_URL=https://hc-ping.com/x'),
      );
      return { ...b, pings: () => (existsSync(pings) ? readFileSync(pings, 'utf8').trim().split('\n') : []) };
    }

    it('CORRIGIDO P3 (Média): a cópia fora do servidor falha e o monitor recebe "ok" no backup seguinte (falha escondida para sempre)', () => {
      // O rclone só roda no primeiro backup do dia; se ele falha, o status 1 suprime o ping daquele run,
      // mas os 5 runs seguintes do dia não tentam a cópia e mandam o ping de sucesso. Com o "check diário"
      // do guia (healthchecks.io), um rclone quebrado (token do Drive expirado) nunca alerta.
      const b = withRemote();
      const first = b.run('backup.sh');
      expect(first.status).toBe(1);
      expect(first.stderr).toContain('a cópia para gdrive:Efficio-backups falhou');
      expect(b.pings()).toEqual([]);
      const second = b.run('backup.sh');
      // Corrigido: o backup seguinte tenta a cópia de novo (e acusa a falha); sem cópia fora do servidor
      // no dia, nenhum ping de sucesso.
      expect(second.status).toBe(1);
      expect(b.pings()).toEqual([]);
    });

    it('CORRIGIDO P4 (Baixa): dois backups no mesmo minuto (timer + atualizar.sh ou manual) corrompem o arquivo já conferido', () => {
      // Sem flock e com o mesmo nome (.parcial e final só têm data e minuto): os dois gpg escrevem no mesmo
      // arquivo; o segundo confere, renomeia e o primeiro continua escrevendo no mesmo inode. O restaurar.sh
      // escolhe justamente esse (horarios/ vence diarios/ no empate do nome).
      const b = backupSandbox();
      writeFileSync(path.join(b.root, 'bin/docker'), FAKE_DOCKER_SLOW);
      const script = path.join(b.root, 'deploy/scripts/backup.sh');
      const r = spawnSync(
        'bash',
        [
          '-c',
          // Longe da virada do minuto, para os dois terem o mesmo carimbo.
          `while (( 10#$(date +%S) > 50 )); do sleep 1; done
           TAG=A DUMP_SLEEP=4 bash "${script}" >"${b.root}/a.out" 2>&1 &
           sleep 1
           TAG=B bash "${script}" >"${b.root}/b.out" 2>&1
           wait`,
        ],
        { encoding: 'utf8', env: { PATH: `${path.join(b.root, 'bin')}:${process.env.PATH ?? ''}`, HOME: b.root, TMPDIR: b.root, FAKE_DOCKER_LOG: path.join(b.root, 'docker.log') } },
      );
      expect(r.status).toBe(0);
      const files = [b.hourly, b.daily].flatMap((d) => readdirSync(d).map((f) => path.join(d, f)));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect(b.gpg(['--decrypt', f]).status, `${f}\n${readFileSync(path.join(b.root, 'a.out'), 'utf8')}`).toBe(0);
      expect(read('deploy/scripts/backup.sh')).toMatch(/\bflock\b/);
    }, 30_000);

    it('CORRIGIDO P5 (Baixa): o backup antes da atualização aplica as migrações NOVAS antes do `up` (o 1º do dia roda o migrate)', () => {
      // atualizar.sh: `dc build api` (efficio-api:local já é a versão nova) → backup.sh → `dc up`. No primeiro
      // backup do dia, backup.sh roda `dc run --rm -T migrate` (limpeza de retenção) com a imagem nova: as
      // migrações entram com a API antiga no ar, sem o serviço grants e com a saída descartada (>/dev/null);
      // o comentário "Falhou? Nada é alterado" deixa de valer.
      const atualizar = read('deploy/scripts/atualizar.sh');
      const build = atualizar.indexOf('dc build api');
      const call = atualizar.match(/^\s*if ! "\$DEPLOY_DIR\/scripts\/backup\.sh"(.*?); then$/m)!;
      const up = atualizar.indexOf('dc up -d');
      expect(build).toBeGreaterThan(0);
      expect(build).toBeLessThan(call.index!);
      expect(call.index!).toBeLessThan(up);
      const args = call[1]!.trim().split(/\s+/).filter(Boolean);
      const b = backupSandbox();
      const r = b.run('backup.sh', args);
      expect(r.status, r.stderr).toBe(0);
      // Propriedade desejada: chamado pelo atualizar.sh, o backup não roda o migrate.
      expect(b.calls().some((c) => c.includes('run --rm -T migrate'))).toBe(false);
    });

    it('CORRIGIDO P6 (Baixa): o primeiro do dia é copiado (cp -p) em vez de ligado: 40 cópias cheias do banco com anexos no disco do KVM 1', () => {
      // 18 horários + 14 diários + 8 semanais; o diário/semanal é o mesmo conteúdo do horário. Com o banco
      // de 1 GB são ~40 GB num disco de 50 GB (antes eram 22). Disco cheio derruba o PostgreSQL; o script só
      // avisa abaixo de 2 GB livres e grava mesmo assim. `ln` (mesmo inode, mesma permissão 0600) economiza.
      const b = backupSandbox();
      expect(b.run('backup.sh').status).toBe(0);
      const [name] = readdirSync(b.daily);
      expect(statSync(path.join(b.daily, name!)).ino).toBe(statSync(path.join(b.hourly, name!)).ino);
    });

    it('permissões continuam 0600/0700 nas três pastas; nada em claro; o .parcial não sobra', () => {
      const b = backupSandbox();
      expect(b.run('backup.sh').status).toBe(0);
      expect(b.run('backup.sh').status).toBe(0);
      for (const d of [b.backups, b.hourly, b.daily, path.join(b.backups, 'semanais')]) expect(mode(d)).toBe(0o700);
      for (const d of [b.hourly, b.daily, path.join(b.backups, 'semanais')]) {
        for (const f of readdirSync(d)) {
          expect(f).toMatch(/^efficio-\d{4}-\d{2}-\d{2}_\d{4}\.dump\.gpg$/);
          expect(mode(path.join(d, f))).toBe(0o600);
          expect(readFileSync(path.join(d, f)).includes(MARKER)).toBe(false);
        }
      }
      expect(readdirSync(b.daily)).toHaveLength(1);
    });
  });

  it('systemd: 6 horários fixos em America/Sao_Paulo, Persistent, e o serviço continua oneshot e endurecido (sem execução em paralelo pelo timer)', () => {
    const timer = read('deploy/systemd/efficio-backup.timer');
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 02,06,10,14,18,22:30:00 America\/Sao_Paulo$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    const unit = read('deploy/systemd/efficio-backup.service');
    for (const line of ['Type=oneshot', 'User=efficio', 'NoNewPrivileges=yes', 'PrivateTmp=yes', 'ProtectSystem=strict']) expect(unit).toContain(line);
  });

  it('.env.example: credenciais do Google vazias (nenhum segredo real versionado)', () => {
    const example = read('deploy/.env.example');
    expect(example).toMatch(/^GOOGLE_CLIENT_ID=$/m);
    expect(example).toMatch(/^GOOGLE_CLIENT_SECRET=$/m);
    expect(read('docs/deploy-hostinger.md')).not.toMatch(/GOCSPX-[\w-]{10,}|\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/);
  });

  describe.skipIf(!HAS_COMPOSE)('compose efetivo com o Google configurado', () => {
    const withGoogle = (): Compose => {
      const dir = sandbox();
      const envFile = path.join(dir, '.env');
      writeFileSync(
        envFile,
        read('deploy/.env.example').replace(/^GOOGLE_CLIENT_ID=$/m, 'GOOGLE_CLIENT_ID=id-de-teste').replace(/^GOOGLE_CLIENT_SECRET=$/m, 'GOOGLE_CLIENT_SECRET=segredo-de-teste'),
      );
      const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', 'deploy/docker-compose.prod.yml', 'config', '--format', 'json'], {
        cwd: SISTEMA,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir() },
      });
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout) as Compose;
    };

    it('a API sai para a internet (googleapis) pela rede borda; o banco continua só na rede interna sem saída', () => {
      const c = withGoogle();
      expect(Object.keys(c.services.api!.networks ?? {}).sort()).toEqual(['borda', 'interna']);
      expect(c.networks.borda?.internal ?? false).toBe(false);
      expect(c.networks.interna?.internal).toBe(true);
      expect(Object.keys(c.services.db!.networks ?? {})).toEqual(['interna']);
      expect(c.services.api!.environment!.GOOGLE_CLIENT_SECRET).toBe('segredo-de-teste');
      expect(c.services.caddy!.environment!.GOOGLE_CLIENT_SECRET).toBeUndefined();
    });

    it('CORRIGIDO P7 (Baixa): o contêiner migrate (fica parado e visível no docker inspect) também recebe GOOGLE_CLIENT_SECRET, que não usa', () => {
      // `migrate.environment` herda todo o &api-env; o cabeçalho do compose diz "cada serviço recebe só as
      // variáveis que usa". Correção: no migrate, GOOGLE_CLIENT_ID: '' e GOOGLE_CLIENT_SECRET: ''.
      const c = withGoogle();
      expect(c.services.migrate!.environment!.GOOGLE_CLIENT_SECRET ?? '').toBe('');
    });
  });
});

// ------------------------------------------------------------------------------------------------
// Auditoria 03/12/2026 — e-mail pelo Google Workspace (smtp.gmail.com:465, senha de app), DNS no
// Cloudflare, registro de e-mails com novas tentativas (timer de 60 s em app.ts), MAIL_DAILY_LIMIT.
// Testes "ACHADO" afirmam a propriedade desejada e FALHAM até a correção (ficam falhando de propósito).
// ------------------------------------------------------------------------------------------------

describe('auditoria 03/12/2026 — e-mail, DNS no Cloudflare e fila de novas tentativas', () => {
  const app = () => read('apps/api/src/app.ts');
  const outbox = () => read('apps/api/src/lib/mail-outbox.ts');
  const dns = () => read('docs/infra-dns-email.md');
  const guia = () => read('docs/publicar-passo-a-passo.md');
  const deploy = () => read('docs/deploy-hostinger.md');

  // --- verificado e correto ---------------------------------------------------------------------

  it('SMTP do Google: TLS implícito na 465 com certificado e nome verificados, TLS 1.2+, timeouts curtos, sem arquivo/URL nem log do diálogo', () => {
    const o = smtpTransportOptions({ from: 'nao-responda@efficio.com.br', host: 'smtp.gmail.com', port: 465, secure: true, user: 'u', password: 'p' });
    expect(o).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true, disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false });
    expect(o.tls).toEqual({ rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: 'smtp.gmail.com' });
    expect(o.connectionTimeout + o.greetingTimeout + o.socketTimeout).toBeLessThanOrEqual(60_000);
    // Porta 587 (sem TLS implícito): STARTTLS obrigatório.
    expect(smtpTransportOptions({ from: 'a@b.c', host: 'h', port: 587, secure: false, user: 'u', password: 'p' }).requireTLS).toBe(true);
  });

  it('timer de novas tentativas: só com JOBS_ENABLED, sem execução sobreposta, unref() e parado no fechamento', () => {
    const src = app();
    const jobs = src.slice(src.indexOf('if (jobsEnabledOf(env))'), src.indexOf('const redis ='));
    expect(jobs).toMatch(/setInterval\(/);
    expect(jobs).toMatch(/if \(retrying\) return;/);
    expect(jobs).toMatch(/\.finally\(\(\) => \(retrying = false\)\)/);
    expect(jobs).toMatch(/retryTimer\.unref/);
    expect(jobs).toMatch(/clearInterval\(retryTimer\)/);
    // O lote é limitado (50) e cada envio respeita o intervalo mínimo (uma conexão por vez).
    expect(outbox()).toMatch(/retryDue\(limit = 50\)/);
    expect(src).toMatch(/gapMs: env\.NODE_ENV === 'test' \? 0 : 1000/);
  });

  it('erro do servidor de e-mail vai para o registro numa linha, sem endereços e com até 300 caracteres', () => {
    const t = errorText(new Error('550-5.7.1 <cliente@exemplo.com.br>\r\nX-Injetado: 1 ' + 'a'.repeat(400)));
    expect(t).not.toMatch(/[\r\n]/);
    expect(t).not.toMatch(/cliente@exemplo/);
    expect(t.length).toBeLessThanOrEqual(300);
  });

  it('MAIL_DAILY_LIMIT: inteiro de 1 a 1.000.000 (valores inválidos derrubam a inicialização)', () => {
    const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/x', JWT_SECRET: 'x'.repeat(40), NODE_ENV: 'test' };
    expect(parseApiEnv({ ...base, MAIL_DAILY_LIMIT: '2000' }).MAIL_DAILY_LIMIT).toBe(2000);
    expect(parseApiEnv(base).MAIL_DAILY_LIMIT).toBeUndefined();
    for (const bad of ['0', '-1', '1.5', 'muito', '1000001']) expect(() => parseApiEnv({ ...base, MAIL_DAILY_LIMIT: bad }), bad).toThrow(/MAIL_DAILY_LIMIT/);
  });

  it('email_log (0039): a API recebe SELECT/INSERT/UPDATE/DELETE, nunca TRUNCATE/REFERENCES/TRIGGER; mesmos grants nos testes', () => {
    const grants = read('deploy/sql/grants-api.sql');
    expect(grants).toMatch(/^GRANT SELECT, INSERT, UPDATE, DELETE ON email_log TO efficio;$/m);
    const grantLines = grants.split('\n').filter((l) => /^\s*GRANT\b/i.test(l)).join('\n');
    expect(grantLines).not.toMatch(/TRUNCATE|REFERENCES|TRIGGER|ALL PRIVILEGES/i);
    expect(read('apps/api/test/db-roles.ts')).toMatch(/email_log: \['select', 'insert', 'update', 'delete'\]/);
    // Destinatário, assunto e conteúdo guardado para nova tentativa vão cifrados com a chave do escritório.
    expect(outbox()).toMatch(/cipher\.encrypt\(TABLE, 'recipient'/);
    expect(outbox()).toMatch(/cipher\.encrypt\(TABLE, 'payload'/);
  });

  it('DNS documentado: site "DNS only" (o Caddy emite o certificado), sem AAAA, SPF -all, DKIM 2048, DMARC p=reject', () => {
    const d = dns();
    expect(d).toMatch(/\| efficio\.com\.br \| A \| [\d.]+ \| DNS only \|/);
    expect(d).toMatch(/\| www\.efficio\.com\.br \| A \| [\d.]+ \| DNS only \|/);
    expect(d).not.toMatch(/\| AAAA \|/);
    expect(d).toMatch(/v=spf1 include:_spf\.google\.com -all/);
    expect(d).toMatch(/chave 2048 bits/);
    expect(d).toMatch(/v=DMARC1; p=reject/);
  });

  it('.env.example e guias: nenhuma senha de app real (16 letras) versionada', () => {
    for (const f of ['deploy/.env.example', 'apps/api/.env.example', 'docs/deploy-hostinger.md', 'docs/publicar-passo-a-passo.md', 'docs/infra-dns-email.md']) {
      expect(read(f), f).not.toMatch(/SMTP_PASSWORD=['"]?(?:[a-z]{4} ?){4}['"]?\s*$/m);
    }
  });

  // --- achados (falham até a correção) ------------------------------------------------------------

  it('CORRIGIDO E1 (Média): a cota diária da conta do Google (2.000/dia, compartilhada por TODOS os escritórios) não é aplicada — um escritório esgota e para a redefinição de senha dos outros', async () => {
    // MAIL_DAILY_LIMIT só aparece na tela (modules/workspaces/email-log.ts). As entregas aceitam 30/min por
    // membro (deliveries/routes.ts:53), com vários e-mails por cliente: um membro sozinho passa de 2.000 em
    // ~1 h e o Google suspende o envio da conta por até 24 h — convites, redefinição de senha e avisos de
    // segurança param para todos. Correção mínima: no OutboxMailer, antes de entregar, contar os enviados
    // nas últimas 24 h (email_log) e recusar/adiar os tipos não críticos acima de ~90% do limite (reservando
    // a sobra para 'security' e 'invite'), mais um teto diário por escritório.
    const inner = new MemoryMailer();
    // The count is the whole server's: start from an empty log (other test files leave sent rows).
    await admin().execute(sql`truncate email_log`);
    const a = await createTestApp({ mailer: inner, mailDailyLimit: 3 });
    try {
      for (let i = 0; i < 4; i++) {
        await a.platform.mailer
          .send({ to: `cliente${i}@exemplo.com.br`, subject: `Entrega ${i}`, text: 'x', meta: { kind: 'delivery' } })
          .catch(() => undefined);
      }
      await a.platform.mailer.send({ to: 'dono@exemplo.com.br', subject: 'Redefinição de senha', text: 'x', meta: { kind: 'security' } }).catch(() => undefined);
      const subjects = inner.outbox.map((m) => m.subject);
      expect(subjects).toContain('Redefinição de senha');
      expect(subjects.filter((s) => s.startsWith('Entrega')).length).toBeLessThan(4);
    } finally {
      await resetDb(a);
      await a.close();
    }
  });

  it.skipIf(!HAS_COMPOSE)('CORRIGIDO E2 (Baixa): MAIL_DAILY_LIMIT do .env não chega à API (falta no x-api-env do compose e no .env.example)', () => {
    // O cabeçalho do compose manda: "Nova variável: acrescente aqui e no deploy/.env.example". Sem isso,
    // quem ajustar o limite (ex.: conta com cota menor) vê sempre 2.000 em Configurações › E-mails.
    const dir = sandbox();
    const envFile = path.join(dir, '.env');
    writeFileSync(envFile, `${read('deploy/.env.example')}\nMAIL_DAILY_LIMIT=500\n`);
    const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', 'deploy/docker-compose.prod.yml', 'config', '--format', 'json'], {
      cwd: SISTEMA,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir() },
    });
    expect(r.status, r.stderr).toBe(0);
    const c = JSON.parse(r.stdout) as Compose;
    expect(c.services.api!.environment!.MAIL_DAILY_LIMIT).toBe('500');
    expect(read('deploy/.env.example')).toMatch(/^MAIL_DAILY_LIMIT=/m);
  });

  it('CORRIGIDO E3 (Baixa): ao reiniciar a API (cada atualizar.sh) os e-mails em andamento se perdem e a linha fica "sending" para sempre', () => {
    // server.ts: SIGTERM → app.close() → o pool do banco fecha sem esperar o OutboxMailer (idle() existe
    // "para testes e desligamento", mas ninguém chama). retryDue só pega 'retrying': uma linha 'sending'
    // (inclusive de e-mail com retry: true, como o resumo diário) nunca é reenviada nem marcada 'failed'.
    // Correção: no onClose, `await outbox.idle()` (com teto de ~15 s) ANTES de fechar o banco; em retryDue,
    // tratar 'sending' com mais de 15 min como tentativa falha (retrying se houver payload, senão failed).
    const src = app();
    const closeHooks = [...src.matchAll(/app\.addHook\('onClose', async \(\) => \{([\s\S]*?)\n {2,4}\}\);/g)].map((m) => m[1]!).join('\n');
    expect(closeHooks).toMatch(/outbox\.idle\(\)/);
    // Alguma rotina chamada pela fila trata as linhas 'sending' antigas (não só o INSERT inicial).
    expect(outbox()).toMatch(/where\([\s\S]{0,200}eq\(emailLog\.status, 'sending'\)/);
  });

  it.skipIf(!HAS_GPG || !HAS_OPENSSL || !existsSync('/run/lock'))(
    'CORRIGIDO E4 (Baixa): o backup do timer que cai durante o atualizar.sh roda o migrate da imagem NOVA com a API antiga no ar',
    () => {
      // atualizar.sh segura /run/lock/efficio-atualizar.lock (fd 9) do build ao `up`; backup.sh só usa a
      // própria trava (fd 8). O primeiro backup do dia (02:30) roda `dc run --rm -T migrate` (limpeza de
      // retenção) — se o build já trocou efficio-api:local, aplica as migrações novas antes do `up`, e o
      // "backup antes de migrar" do atualizar.sh sai já migrado (é o P5 pelo outro lado).
      // Correção: em backup.sh, só rodar o migrate se `flock -n` em /run/lock/efficio-atualizar.lock
      // conseguir a trava (senão: "atualização em andamento, limpeza fica para o up").
      const b = backupSandbox();
      const r = spawnSync('flock', ['/run/lock/efficio-atualizar.lock', 'bash', path.join(b.root, 'deploy/scripts/backup.sh')], {
        encoding: 'utf8',
        env: { PATH: `${path.join(b.root, 'bin')}:${process.env.PATH ?? ''}`, HOME: b.root, TMPDIR: b.root, FAKE_DOCKER_LOG: path.join(b.root, 'docker.log'), FAKE_DUMP_MARKER: MARKER },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(b.calls().filter((c) => / run --rm -T migrate/.test(c))).toEqual([]);
    },
  );

  // Aceito (03/12/2026, igual ao P7): o migrate precisa passar no env.ts; contêiner parado, sem portas.
  (HAS_COMPOSE ? it.fails : it.skip)('ACEITO E5 (Baixa): o contêiner migrate (fica parado, visível no docker inspect) recebe a senha de app do Google e o JWT_SECRET, que não usa', () => {
    // Mesmo caso do P7 (Google Drive). A senha de app envia como @efficio.com.br com DKIM válido (phishing
    // perfeito para os clientes) e lê a caixa nao-responda@. Correção mínima no serviço migrate:
    // SMTP_PASSWORD: 'migrate-nao-envia' e JWT_SECRET com um valor fixo que passe no env.ts (ou um perfil de
    // env próprio para o migrate, que não valide o mailer).
    const c = compose();
    const env = c.services.migrate!.environment!;
    const api = c.services.api!.environment!;
    expect(env.SMTP_PASSWORD).not.toBe(api.SMTP_PASSWORD);
    expect(env.JWT_SECRET).not.toBe(api.JWT_SECRET);
  });

  it('CORRIGIDO E6 (Média): os guias não pedem verificação em duas etapas no Cloudflare (onde está o DNS) nem no administrador do Google Workspace', () => {
    // Quem entra no Cloudflare troca o A (site falso com certificado válido emitido pelo próprio Caddy dele) e o
    // MX (recebe os e-mails de voce@efficio.com.br, inclusive links de redefinição); o super administrador do
    // Workspace redefine a senha de qualquer conta, cria senhas de app e lê a caixa nao-responda@.
    // Correção: em publicar-passo-a-passo.md (passo 1) e deploy-hostinger.md (§1 e checklist §12), incluir
    // "Cloudflare" e "administrador do Google (admin.google.com)" na lista de contas com duas etapas.
    for (const [nome, texto] of [['publicar-passo-a-passo.md', guia()], ['deploy-hostinger.md', deploy()]] as const) {
      const linhas2fa = texto.split('\n').filter((l) => /duas etapas/i.test(l)).join('\n');
      expect(linhas2fa, nome).toMatch(/Cloudflare/);
      expect(linhas2fa, nome).toMatch(/admin\.google\.com|administrador do Google|Workspace/i);
    }
  });

  it('CORRIGIDO E7 (Baixa): o guia curto manda criar o DNS no registro.br com SPF ~all e DMARC p=quarantine (o domínio está no Cloudflare com -all e p=reject)', () => {
    // Quem seguir o guia de novo (VPS novo, troca de IP) enfraquece a proteção contra e-mail falso em nome
    // do domínio e edita uma zona que não vale. Correção: apontar para o Cloudflare e para os valores de
    // docs/infra-dns-email.md.
    const g = guia();
    expect(g).not.toMatch(/include:_spf\.google\.com ~all/);
    expect(g).not.toMatch(/p=quarantine/);
    expect(g).toMatch(/Cloudflare/);
  });

  // Pendente do dono no painel do Cloudflare (docs/infra-dns-email.md, recomendações de 03/12/2026).
  it.fails('PENDENTE DO DONO E8 (Baixa): DMARC com pct=50 e nenhum registro CAA na zona', () => {
    // pct=50: metade das mensagens forjadas que falham no DMARC recebe só "quarantine" (spam), não "reject".
    // Sem CAA, qualquer autoridade certificadora pode emitir para efficio.com.br. Correção no Cloudflare:
    // DMARC sem pct (=100) e CAA `0 issue "letsencrypt.org"` (+ as do Cloudflare para mail./calendar., que
    // são Proxied) e `0 iodef "mailto:contato@efficio.com.br"`.
    const d = dns();
    expect(d).not.toMatch(/p=reject; pct=(?!100)\d+/);
    expect(d).toMatch(/\| CAA \|/);
  });

  // Pendente: gerar o SBOM de novo com o cdxgen (a geração foi bloqueada no ambiente da auditoria).
  it.fails('PENDENTE E9 (Baixa): o SBOM (docs/security/sbom.cdx.json, 19/11) não bate com o lockfile — lista react-router 8.5.0, corrigido para 8.5.3 em 01/12', () => {
    // Um scanner sobre o SBOM acusa as GHSA já corrigidas e não enxerga o que entrar depois.
    // Correção: regerar o SBOM a cada mudança do pnpm-lock.yaml (ex.: `pnpm sbom` / cdxgen no CI).
    const sbom = JSON.parse(read('docs/security/sbom.cdx.json')) as { components: { group?: string; name: string; version?: string }[] };
    const inSbom = new Set(sbom.components.filter((c) => c.version).map((c) => `${c.group ? `${c.group}/` : ''}${c.name}@${c.version}`));
    const lock = read('pnpm-lock.yaml');
    const section = lock.split('\npackages:\n')[1]!.split('\nsnapshots:\n')[0]!;
    const inLock = [...section.matchAll(/^ {2}'?(@?[^@\s']+)@([^:'(\s]+)'?:/gm)].map((m) => `${m[1]}@${m[2]}`);
    expect(inLock.filter((p) => !inSbom.has(p))).toEqual([]);
  });

  it('CORRIGIDO E10 (Baixa): "Atualização com problema" (deploy-hostinger.md §13) só ensina a voltar com git, mas a produção instala por ZIP', () => {
    // Sem .git em /opt/efficio/app, `git checkout <código>` falha no meio do incidente. Correção: um passo
    // para ZIP — guardar o ZIP anterior, extrair numa pasta limpa, copiar o .env e rodar atualizar.sh;
    // se a versão nova já migrou o banco, restaurar o backup "antes da atualização" (horarios/).
    const s13 = deploy().slice(deploy().indexOf('## 13.'));
    const item5 = s13.slice(s13.indexOf('5. **Atualização com problema**'), s13.indexOf('6. **'));
    expect(item5).toMatch(/ZIP|pacote/);
  });
});
