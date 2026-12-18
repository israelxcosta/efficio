// Auditoria 13/12/2026 — servidor de produção e cadeia de suprimentos (do zero).
// Testes estáticos: leem o kit de deploy (compose, Dockerfiles, Caddyfile, scripts, SQL, systemd), o
// CI, o lockfile e o pacote que vai para o VPS, e provam cada regra. Não usam o banco.
// `OK:` prova uma defesa (passa). `FALHA:` prova um achado (fica falhando até a correção).
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { contentSecurityPolicy } from '../../web/src/lib/csp';

const SISTEMA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO = path.resolve(SISTEMA, '..');
const read = (rel: string) => readFileSync(path.join(SISTEMA, rel), 'utf8');
const git = (...args: string[]) => {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

const COMPOSE = read('deploy/docker-compose.prod.yml');
const CADDY = read('deploy/Caddyfile');
const API_DOCKERFILE = read('apps/api/Dockerfile');
const WEB_DOCKERFILE = read('deploy/web.Dockerfile');
const SCRIPTS = ['install.sh', 'gerar-segredos.sh', 'atualizar.sh', 'backup.sh', 'restaurar.sh'];
const script = (name: string) => read(`deploy/scripts/${name}`);
/** Código sem as linhas de comentário (os comentários citam comandos que não rodam). */
const code = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*(#|\/\/|--)/.test(l))
    .join('\n');

/** Bloco de um serviço do compose (de `  nome:` até o próximo serviço ou chave de topo). */
function service(name: string): string {
  const lines = COMPOSE.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) throw new Error(`serviço ${name} ausente`);
  const end = lines.findIndex((l, i) => i > start && (/^ {2}[a-z][\w-]*:/.test(l) || /^\S/.test(l)));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}
const SERVICES = ['db', 'migrate', 'grants', 'api', 'caddy'];

/** Bloco `log { ... }` do site principal do Caddyfile (o log de acesso). */
function siteAccessLog(): string {
  const site = CADDY.slice(CADDY.indexOf('{$DOMAIN} {'));
  const start = site.indexOf('\tlog {');
  const end = site.indexOf('\n\t}\n', start);
  return site.slice(start, end);
}
/** Os filtros `request>uri regexp "<re>" "<repl>"` do log, aplicados como o Caddy (ReplaceAll em ordem). */
function caddyUriFilter(block: string): (uri: string) => string {
  const rules = [...block.matchAll(/request>uri regexp "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"/g)].map(
    ([, re, repl]) => [new RegExp(re!, 'g'), repl!.replace(/\$\{(\d+)\}/g, '$$$1')] as const,
  );
  return (uri) => rules.reduce((u, [re, repl]) => u.replace(re, repl), uri);
}

describe('docker-compose.prod.yml — contêineres e rede', () => {
  it('OK: só o Caddy publica portas (o banco e a API nunca ficam expostos fora do Docker)', () => {
    for (const s of SERVICES.filter((s) => s !== 'caddy')) expect(service(s), s).not.toMatch(/^\s+ports:/m);
    expect(service('caddy')).toMatch(/ports:\n\s+- '0\.0\.0\.0:80:80'\n\s+- '0\.0\.0\.0:443:443'\n/);
    // Nada de network_mode: host (passaria por cima do isolamento de rede e do ufw).
    expect(COMPOSE).not.toMatch(/network_mode|pid:\s*host|ipc:\s*host|privileged:\s*true/);
  });

  it('OK: o banco fica só na rede interna, sem rota para a internet', () => {
    expect(COMPOSE).toMatch(/networks:\n(?:\s+#.*\n)*\s+interna:\n\s+internal: true/);
    expect(service('db')).toMatch(/networks: \[interna\]/);
    expect(service('migrate')).toMatch(/networks: \[interna\]/);
    expect(service('grants')).toMatch(/networks: \[interna\]/);
    expect(service('caddy')).toMatch(/networks: \[borda\]/);
  });

  it('OK: todo serviço herda read_only, cap_drop ALL, no-new-privileges e log com rotação', () => {
    const anchor = COMPOSE.slice(COMPOSE.indexOf('x-hardening: &hardening'), COMPOSE.indexOf('x-api-env'));
    expect(anchor).toMatch(/read_only: true/);
    expect(anchor).toMatch(/cap_drop: \[ALL\]/);
    expect(anchor).toMatch(/no-new-privileges:true/);
    expect(anchor).toMatch(/logging: \*logging/);
    expect(COMPOSE).toMatch(/max-size: 10m/);
    for (const s of SERVICES) expect(service(s), s).toMatch(/<<: \*hardening/);
    // Só o banco devolve capabilities (entrypoint oficial: root → postgres), e nenhuma de rede/admin.
    const added = [...COMPOSE.matchAll(/cap_add: \[([^\]]*)\]/g)].map((m) => m[1]);
    expect(added).toEqual(['CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID']);
    expect(COMPOSE).not.toMatch(/SYS_ADMIN|NET_ADMIN|NET_RAW|SYS_PTRACE|NET_BIND_SERVICE/);
  });

  it('OK: sem docker.sock nem pasta do host gravável (só db-init e sql, somente leitura)', () => {
    expect(COMPOSE).not.toMatch(/docker\.sock/);
    const binds = [...COMPOSE.matchAll(/^\s+- (\.{1,2}\/[^:\s]+|\/[^:\s]+):(\/\S+)$/gm)].map((m) => m[0].trim());
    expect(binds).toEqual(['- ./db-init:/docker-entrypoint-initdb.d:ro', '- ./sql:/sql:ro']);
  });

  it('OK: imagens de registro fixadas por tag + digest; as locais nunca são baixadas', () => {
    const images = [...COMPOSE.matchAll(/^\s+image: (\S+)/gm)].map((m) => m[1]!);
    for (const img of images) {
      if (img.endsWith(':local')) continue;
      expect(img, img).toMatch(/^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    }
    expect(service('migrate')).toMatch(/pull_policy: never/);
  });

  it('OK: limites de memória e de processos em todos os serviços; healthcheck no db, api e caddy', () => {
    for (const s of SERVICES) {
      expect(service(s), s).toMatch(/memory: \d+[mg]/);
      expect(service(s), s).toMatch(/pids: \d+/);
    }
    for (const s of ['db', 'api', 'caddy']) expect(service(s), s).toMatch(/healthcheck:\n(?:\s+#.*\n)*\s+test:/);
  });

  it('OK: segredos obrigatórios (${VAR:?}) e a senha do dono do banco só no db, migrate e grants', () => {
    for (const v of ['POSTGRES_PASSWORD', 'EFFICIO_OWNER_DB_PASSWORD', 'EFFICIO_DB_PASSWORD', 'JWT_SECRET', 'ENCRYPTION_MASTER_KEY', 'DOMAIN']) {
      expect(COMPOSE, v).toMatch(new RegExp(`\\$\\{${v}:\\?`));
      expect(COMPOSE, `${v} sem valor padrão`).not.toMatch(new RegExp(`\\$\\{${v}:-`));
    }
    const apiEnv = COMPOSE.slice(COMPOSE.indexOf('x-api-env: &api-env'), COMPOSE.indexOf('\nservices:'));
    expect(apiEnv).toMatch(/DATABASE_URL: postgres:\/\/efficio:\$\{EFFICIO_DB_PASSWORD:\?\}@db:5432\/efficio/);
    expect(apiEnv).not.toMatch(/EFFICIO_OWNER_DB_PASSWORD|POSTGRES_PASSWORD/);
    expect(service('api')).not.toMatch(/EFFICIO_OWNER_DB_PASSWORD/);
    expect(service('caddy')).not.toMatch(/PASSWORD|SECRET|MASTER_KEY/);
  });

  it('OK: produção com MFA obrigatório, cadastro fechado, 1 proxy confiável e Open Finance desligado', () => {
    expect(COMPOSE).toMatch(/NODE_ENV: production/);
    expect(COMPOSE).toMatch(/REQUIRE_MFA: 'true'/);
    expect(COMPOSE).toMatch(/SIGNUP_ENABLED: 'false'/);
    expect(COMPOSE).toMatch(/TRUST_PROXY: '1'/);
    expect(COMPOSE).toMatch(/OPEN_FINANCE_PROVIDER: disabled/);
    expect(COMPOSE).toMatch(/MAILER: smtp/);
  });

  it('OK: PostgreSQL com scram-sha-256 e log de consultas lentas sem parâmetros (dados pessoais)', () => {
    expect(service('db')).toMatch(/--auth-host=scram-sha-256/);
    expect(service('db')).toMatch(/password_encryption=scram-sha-256/);
    expect(service('db')).toMatch(/log_parameter_max_length=0/);
  });
});

describe('Dockerfiles e contexto de build', () => {
  it('OK: imagens base e frontend do BuildKit fixadas por digest', () => {
    for (const [name, text] of [['api', API_DOCKERFILE], ['web', WEB_DOCKERFILE]] as const) {
      expect(text, name).toMatch(/^# syntax=docker\/dockerfile:[\d.]+@sha256:[0-9a-f]{64}$/m);
      const froms = [...text.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]!);
      for (const f of froms.filter((f) => f.includes(':'))) expect(f, `${name}: ${f}`).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });

  it('OK: usuário numérico não root, HEALTHCHECK e lockfile congelado nas duas imagens', () => {
    expect(API_DOCKERFILE).toMatch(/^USER 10001:10001$/m);
    expect(WEB_DOCKERFILE).toMatch(/^USER 10002:10002$/m);
    for (const t of [API_DOCKERFILE, WEB_DOCKERFILE]) {
      expect(t).toMatch(/^HEALTHCHECK /m);
      expect(t).toMatch(/pnpm install --frozen-lockfile/);
      expect(t).not.toMatch(/^\s*(ARG|ENV)\s+\S*(SECRET|PASSWORD|TOKEN|KEY)\b/im);
    }
    // A API: só dependências de produção, sem o seed (senha conhecida) e sem gerenciadores de pacote.
    expect(API_DOCKERFILE).toMatch(/deploy --prod/);
    expect(API_DOCKERFILE).toMatch(/rm -f apps\/api\/dist\/seed\.js/);
    expect(API_DOCKERFILE).toMatch(/rm -rf \/usr\/local\/lib\/node_modules\/npm/);
    expect(API_DOCKERFILE).toMatch(/ENV NODE_ENV=production/);
    // Download no build só com checksum.
    for (const add of API_DOCKERFILE.match(/^ADD .*$/gm) ?? []) expect(add).toMatch(/--checksum=sha256:[0-9a-f]{64}/);
    // O Caddy roda sem nenhuma capability (a de arquivo do binário sai) e sem source maps no site.
    expect(WEB_DOCKERFILE).toMatch(/setcap -r \/usr\/bin\/caddy/);
    expect(WEB_DOCKERFILE).toMatch(/-name '\*\.map'.*exit 1/);
  });

  it('ACEITO (baixa, 14/12/2026): tini sem versão fixada no apk — a base é fixada por digest e o pacote vem do Alpine 3.24 da própria base', () => {
    // Fixar `tini=<versão>` quebraria o build quando o Alpine publicar a correção seguinte (o índice só
    // guarda a versão atual). Risco aceito: a imagem base é fixada por digest e o Dependabot a atualiza.
    expect(API_DOCKERFILE).toMatch(/FROM node:[^\n]*@sha256:[0-9a-f]{64}/);
    expect(API_DOCKERFILE).toMatch(/apk add --no-cache tini/);
  });

  it('OK: .dockerignore da API exclui segredos, git, .claude, testes, docs e o kit de deploy', () => {
    const ignore = read('.dockerignore');
    for (const p of ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc', '.git', '.claude', '**/test', '**/*.test.ts', 'deploy', 'docs'])
      expect(ignore.split('\n'), p).toContain(p);
    const web = read('deploy/web.Dockerfile.dockerignore');
    expect(web.split('\n')[2] ?? web).toBeDefined();
    expect(web).toMatch(/^\*\*$/m); // lista branca: tudo fora, só o necessário volta
    for (const p of ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc', '**/*.test.ts', '**/*.test.tsx'])
      expect(web.split('\n'), p).toContain(p);
    expect(web).not.toMatch(/^!\.git|^!deploy\/\.env|^!\.claude/m);
  });
});

describe('Caddyfile — TLS, cabeçalhos e registros', () => {
  it('OK: sem API de administração, HTTP/3 desligado e healthcheck só no loopback', () => {
    expect(CADDY).toMatch(/^\tadmin off$/m);
    expect(CADDY).toMatch(/protocols h1 h2/);
    expect(CADDY).toMatch(/http:\/\/:8081 \{\n\tbind 127\.0\.0\.1/);
    // TLS: nenhuma diretiva rebaixa o padrão do Caddy (TLS 1.2+ com suítes modernas).
    expect(CADDY).not.toMatch(/protocols tls1\.[01]|ciphers|tls internal|insecure_skip_verify/);
  });

  it('OK: HSTS ≥ 1 ano com includeSubDomains, nosniff, DENY, Referrer/Permissions-Policy e CSP', () => {
    const snip = CADDY.slice(CADDY.indexOf('(seguranca) {'), CADDY.indexOf('www.{$DOMAIN}'));
    const hsts = snip.match(/Strict-Transport-Security "max-age=(\d+); includeSubDomains"/);
    expect(Number(hsts?.[1])).toBeGreaterThanOrEqual(31536000);
    expect(snip).toMatch(/X-Content-Type-Options "nosniff"/);
    expect(snip).toMatch(/X-Frame-Options "DENY"/);
    expect(snip).toMatch(/Referrer-Policy "same-origin"/);
    expect(snip).toMatch(/Permissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\)/);
    expect(snip).toMatch(/import \/etc\/caddy\/csp\.caddy/);
    // Todo bloco que serve o site importa os cabeçalhos; a API usa os do helmet.
    const site = CADDY.slice(CADDY.indexOf('{$DOMAIN} {'));
    expect(site.match(/handle \/assets\/\* \{\n\t\timport seguranca/)).not.toBeNull();
    expect(site.match(/handle \{\n\t\timport seguranca/)).not.toBeNull();
    expect(CADDY).toMatch(/www\.\{\$DOMAIN\} \{\n\timport seguranca\n\theader -Server\n\tredir https:\/\/\{\$DOMAIN\}\{uri\} permanent/);
    expect(read('apps/api/src/app.ts')).toMatch(/hsts: hstsPolicy\(env\.NODE_ENV === 'production'\)/);
  });

  it('OK: corpo da API limitado a 15 MB e cabeçalhos de versão removidos', () => {
    expect(CADDY).toMatch(/request_body \{\n\t\t\tmax_size 15MB/);
    expect(CADDY).toMatch(/header_down -Server/);
    expect(CADDY).toMatch(/header_down -X-Powered-By/);
  });

  it('OK: a CSP do cabeçalho (csp-header.mjs) não libera script inline, bloqueia frames e embutir', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'csp-'));
    const policy = contentSecurityPolicy({ scriptHashes: ["'sha256-Tx3gv5eNbn+Hf+VoVYfVEoj6NuvY41vj9EhirVY+UE4='"] });
    writeFileSync(path.join(dir, 'index.html'), `<html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head></html>`);
    const r = spawnSync(process.execPath, [path.join(SISTEMA, 'deploy/csp-header.mjs'), path.join(dir, 'index.html'), path.join(dir, 'csp.caddy')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const header = readFileSync(path.join(dir, 'csp.caddy'), 'utf8');
    const scriptSrc = header.match(/script-src ([^;]+)/)?.[1] ?? '';
    expect(scriptSrc).not.toMatch(/unsafe-inline|unsafe-eval|\*|https?:/);
    expect(header).toMatch(/frame-ancestors 'none'/);
    expect(header).toMatch(/frame-src 'none'/);
    expect(header).toMatch(/object-src 'none'/);
    expect(header).toMatch(/base-uri 'self'/);
    expect(header).toMatch(/upgrade-insecure-requests/);
  });

  it('OK: o log de acesso mascara os tokens dos links públicos, a querystring e o IP', () => {
    const block = siteAccessLog();
    const mask = caddyUriFilter(block);
    const cases: [string, string][] = [
      ['/d/AbCdEf0123456789_-tok', '/d/***'],
      ['/o/AbCdEf0123456789_-tok', '/o/***'],
      ['/convite/AbCdEf0123456789', '/convite/***'],
      ['/api/public/deliveries/AbCdEf0123456789/files/9f1c', '/api/public/deliveries/***/files/9f1c'],
      ['/api/public/onboarding/AbCdEf0123456789/confirm', '/api/public/onboarding/***/confirm'],
      ['/api/invites/AbCdEf0123456789/accept', '/api/invites/***/accept'],
      ['/api/open-finance/webhooks/pluggy/SEGREDO123', '/api/open-finance/webhooks/pluggy/***'],
      ['/api/public/drive/google/callback?code=4/0Ab&state=xyz', '/api/public/drive/google/callback?***'],
    ];
    for (const [uri, expected] of cases) expect(mask(uri), uri).toBe(expected);
    for (const h of ['User-Agent', 'Referer', 'Cookie', 'Authorization', 'X-Forwarded-For'])
      expect(block, h).toMatch(new RegExp(`request>headers>${h} delete`));
    expect(block).toMatch(/resp_headers>Set-Cookie delete/);
    expect(block).toMatch(/request>remote_ip ip_mask \{\n\t+ipv4 24/);
    expect(block).toMatch(/request>client_ip ip_mask \{\n\t+ipv4 24/);
    // O log padrão (erros do proxy) usa o mesmo filtro de URI.
    const def = CADDY.slice(CADDY.indexOf('log default {'), CADDY.indexOf('(seguranca)'));
    for (const [uri, expected] of cases) expect(caddyUriFilter(def)(uri), `default: ${uri}`).toBe(expected);
  });

  it('OK (corrigido 14/12/2026): o log de acesso grava o Content-Disposition da resposta (nome do arquivo do cliente)', () => {
    // Downloads de anexos (/api/tasks/.../attachments/...) e de entregas (/api/public/deliveries/<token>/files/<id>)
    // respondem `content-disposition: attachment; filename="<nome do arquivo>"` (deliveries/routes.ts:111,
    // tasks/routes.ts:228 e :439). O Caddy registra todos os resp_headers no log de acesso; só o
    // Set-Cookie é apagado. Provado com o caddy 2.11.9 da imagem: "Content-Disposition":["attachment;
    // filename=\"holerite-maria-silva-123.456.789-00.pdf\""] aparece no log. Correção:
    // `resp_headers>Content-Disposition delete` (ou `resp_headers delete`) no log de acesso.
    expect(siteAccessLog()).toMatch(/resp_headers(>Content-Disposition)? delete\b/);
  });

  it('OK (corrigido 14/12/2026): o log de acesso grava em claro o CNPJ consultado (/api/cnpj/<cnpj>), que a API mascara', () => {
    // apps/api/src/lib/log.ts mascara `/cnpj/<n>` ("who the office's clients are"), mas o Caddy grava a
    // URI antes: "uri":"/api/cnpj/12345678000199" (provado com o caddy da imagem). Correção: incluir
    // `api/cnpj` na alternância do primeiro `request>uri regexp` (nos dois blocos de log).
    expect(read('apps/api/src/lib/log.ts')).toMatch(/\\\/cnpj\\\//);
    expect(caddyUriFilter(siteAccessLog())('/api/cnpj/12345678000199')).toBe('/api/cnpj/***');
  });
});

describe('scripts do kit (install, gerar-segredos, atualizar, backup, restaurar, db-init)', () => {
  const all = [...SCRIPTS.map((s) => `deploy/scripts/${s}`), 'deploy/db-init/10-efficio.sh'];

  it('OK: todos com bash estrito (set -euo pipefail), sem eval, sem curl|sh e sem executar o .env', () => {
    for (const f of all) {
      const t = read(f);
      expect(t.split('\n')[0], f).toBe('#!/usr/bin/env bash');
      expect(t, f).toMatch(/^set -euo pipefail$/m);
      const c = code(t);
      expect(c, f).not.toMatch(/\beval\b/);
      expect(c, f).not.toMatch(/(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba)?sh\b/);
      expect(c, f).not.toMatch(/^\s*(source|\.)\s+["$]*\{?ENV_FILE|^\s*(source|\.)\s+\S*\.env\b/m);
    }
  });

  it('OK: shellcheck -S style sem nenhum aviso', () => {
    const candidates = [
      process.env.SHELLCHECK,
      '/tmp/claude-0/-home-user-efficio/b7474d0d-1c85-5ad0-a019-6fbdcb5c3257/scratchpad/venv/bin/shellcheck',
      'shellcheck',
    ].filter(Boolean) as string[];
    const bin = candidates.find((c) => (c.includes('/') ? existsSync(c) : spawnSync(c, ['--version']).status === 0));
    expect(bin, 'shellcheck não encontrado (defina SHELLCHECK)').toBeDefined();
    const r = spawnSync(bin!, ['-S', 'style', ...all], { cwd: SISTEMA, encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('OK: install.sh — SSH só com chave e sem root, ufw 22/80/443, fail2ban, atualizações e Docker verificado', () => {
    const t = script('install.sh');
    for (const o of ['PermitRootLogin no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'AuthenticationMethods publickey', 'AllowUsers $USUARIO', 'X11Forwarding no', 'MaxAuthTries 3'])
      expect(t, o).toContain(o);
    expect(t).toMatch(/KexAlgorithms sntrup761x25519-sha512@openssh\.com,curve25519-sha256/);
    expect(t).not.toMatch(/Ciphers [^\n]*(cbc|3des|arcfour)/);
    expect(t).toMatch(/sshd -T/); // confere a configuração efetiva
    expect(t).toMatch(/ufw default deny incoming/);
    const rules = [...t.matchAll(/^ufw (allow|limit) (\S+)/gm)].map((m) => m[2]);
    expect(rules).toEqual(['22/tcp', '80/tcp', '443/tcp']);
    expect(t).toMatch(/\[sshd\]\nenabled {2}= true/);
    expect(t).toMatch(/APT::Periodic::Unattended-Upgrade "1"/);
    // Chave do repositório da Docker conferida pela impressão digital antes de usar.
    expect(t).toMatch(/DOCKER_GPG_FPR=9DC858229FC7DD38854AE2D88D81803C0EBFCD88/);
    expect(t).toMatch(/if \[\[ "\$fpr" != "\$DOCKER_GPG_FPR" \]\]/);
    expect(t).toMatch(/"no-new-privileges": true/);
    expect(t).toMatch(/"live-restore": true/);
    expect(t).toMatch(/install -d -o "\$USUARIO" -g "\$USUARIO" -m 700 "\$BASE\/backups" "\$BASE\/segredos"/);
  });

  it('OK: gerar-segredos.sh — entropia suficiente, umask 077, chmod 600 e nunca sobrescreve o .env', () => {
    const t = script('gerar-segredos.sh');
    expect(t).toMatch(/if \[\[ -e "\$ENV_FILE" \]\]; then[\s\S]{0,200}exit 1/);
    expect(t).toMatch(/^umask 077$/m);
    expect(t).toMatch(/chmod 600 "\$ENV_FILE"/);
    expect(t).toMatch(/chmod 600 "\$PASS_FILE"/);
    for (const v of ['POSTGRES_PASSWORD', 'EFFICIO_OWNER_DB_PASSWORD', 'EFFICIO_DB_PASSWORD'])
      expect(t, v).toMatch(new RegExp(`${v}="\\$\\(openssl rand -hex 32\\)"`)); // 256 bits
    expect(t).toMatch(/JWT_SECRET="\$\(openssl rand -base64 48/); // 384 bits
    expect(t).toMatch(/ENCRYPTION_MASTER_KEY="\$\(openssl rand -base64 32/); // 256 bits
    expect(t).toMatch(/openssl rand -base64 32 \| tr -d '\\n' >"\$PASS_FILE"/);
    // Valores digitados não quebram o .env (sem aspas simples na senha; domínio/e-mails validados).
    expect(t).toMatch(/\[\[ "\$valor" =~ \^\[A-Za-z0-9\.@_\+-\]\+\$ \]\]/);
    expect(t).toMatch(/SMTP_PASSWORD" == \*"'"\*/);
    expect(t).toMatch(/read -r -s -p/); // senha do e-mail sem eco
  });

  it('OK: backup.sh — AES-256 simétrico, sem dump em claro no disco, permissões 700/600, trava e rotação', () => {
    const t = script('backup.sh');
    expect(t).toMatch(/pg_dump -U postgres -d efficio --format=custom[^\n]*\n\s*\| gpg "\$\{gpg_opts\[@\]\}" --symmetric --cipher-algo AES256/);
    expect(t).toMatch(/--passphrase-file "\$PASS_FILE"/); // senha nunca na linha de comando
    expect(t).not.toMatch(/--passphrase [^-]/);
    expect(t).toMatch(/^umask 077$/m);
    expect(t).toMatch(/chmod 700 "\$BACKUP_DIR"/);
    expect(t).toMatch(/flock -w 3600 8/);
    expect(t).toMatch(/MANTER_HORARIOS=\d+\nMANTER_DIARIOS=\d+\nMANTER_SEMANAIS=\d+/);
    expect(t).toMatch(/GNUPGHOME="\$\(mktemp -d\)"/);
    expect(t).toMatch(/trap limpar EXIT/);
    // Valores do .env lidos por grep (não executados) e o número validado antes de virar argumento.
    expect(t).toMatch(/RCLONE_KEEP_DAYS" =~ \^\[0-9\]\+\$/);
  });

  it('OK (corrigido 14/12/2026): backup.sh — a conferência (gpg --decrypt | pg_restore --list) quebra o próprio backup quando o dump passa de ~200 KB', () => {
    // `pg_restore --list` lê só o índice (TOC) do dump custom e sai; o gpg, ainda escrevendo, recebe
    // EPIPE ("gpg: error writing to '-': Broken pipe", status 2). Com `set -o pipefail` + `set -e`, a
    // atribuição `lista="$(...)"` falha, o script sai com 2 e o trap apaga o arquivo: NENHUM backup é
    // guardado. Provado com o backup.sh real (compose do kit, postgres:16.15 do digest): dump de 61 KB e
    // 179 KB = ok; com 400 KB de anexos (bytea) = exit 2, nada gravado. O atualizar.sh, que exige o
    // backup, também passa a recusar toda atualização. Correção mínima: consumir o resto do fluxo,
    // ex. `| dc exec -T db sh -c 'pg_restore --list; cat >/dev/null'`.
    const t = script('backup.sh');
    const verify = t.match(/lista="\$\((.*)\)"/)?.[1] ?? '';
    expect(verify).toMatch(/gpg .*--decrypt/);
    expect(verify, 'o leitor precisa drenar o fluxo inteiro (ex.: `; cat >/dev/null`)').toMatch(/cat >\s*\/dev\/null|pg_restore --list \/\S+/);
  });

  it('OK (mecanismo do achado acima): em bash estrito, um leitor que sai cedo derruba o pipeline produtor', () => {
    // Reproduz sem banco a semântica do backup.sh: o produtor (≙ gpg) recebe SIGPIPE quando o leitor
    // (≙ pg_restore --list, que só lê o índice) termina antes do fim.
    const r = spawnSync('bash', ['-c', 'set -euo pipefail; lista="$(head -c 4000000 /dev/zero | head -c 10 | wc -c)"; echo "lista=$lista"'], { encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toMatch(/lista=/);
  });

  it('OK (corrigido 14/12/2026): backup.sh — a cópia fora do servidor pode ser apagada com a credencial que fica no servidor', () => {
    // A retenção do remoto é feita pelo próprio servidor (`rclone delete --min-age ...`), então o token
    // do rclone guardado no VPS tem permissão de apagar. Quem tomar o servidor (ou um ransomware) apaga
    // os backups locais E os remotos. Correção: remoto só de escrita (ex.: bucket S3/B2 com Object Lock
    // ou chave sem delete) e retenção pelo ciclo de vida do provedor, não pelo servidor.
    // 15/12: a retenção do remoto existe, mas vem desligada (0) e só se liga pelo .env; nunca purge/sync.
    const b = code(script('backup.sh'));
    expect(b).not.toMatch(/rclone (purge|sync|deletefile)/);
    expect(b).toMatch(/ler_env RCLONE_KEEP_DAYS 0\)/);
    expect(b).toMatch(/ler_env RCLONE_KEEP_WEEKLY_DAYS 0\)/);
    expect(read('deploy/.env.example')).toMatch(/^RCLONE_KEEP_DAYS=0$/m);
  });

  it('OK (corrigido 14/12/2026): o monitor do backup vem desligado (BACKUP_PING_URL vazio): uma falha do timer passa despercebida', () => {
    // gerar-segredos.sh grava BACKUP_PING_URL= e o .env.example o chama de opcional. Somado ao achado da
    // conferência, o backup pode parar de existir sem ninguém saber. Correção: tornar o monitor um passo
    // obrigatório do guia (ou OnFailure= no efficio-backup.service mandando e-mail).
    const svc = read('deploy/systemd/efficio-backup.service');
    const gerar = script('gerar-segredos.sh');
    const alerta = /OnFailure=/.test(svc) || !/^BACKUP_PING_URL=$/m.test(gerar);
    expect(alerta).toBe(true);
  });

  it('OK: restaurar.sh — restaura num banco novo, valida o que vai para o SQL e só troca com confirmação', () => {
    const t = script('restaurar.sh');
    expect(t).toMatch(/novo="efficio_restaurado_\$\(date \+%Y%m%d_%H%M%S\)"/);
    expect(t).toMatch(/confirmar RESTAURAR/);
    expect(t).toMatch(/if \(\( teste \)\); then[\s\S]*DROP DATABASE/);
    expect(t).toMatch(/\[\[ "\$id" =~ \^\[0-9a-f\]\{8\}-/); // UUID validado antes de entrar no DELETE
    expect(t).toMatch(/\[\[ ! "\$corte" =~ \^\[0-9\]\{4\}/); // data validada antes de entrar no SELECT
    expect(t).toMatch(/REASSIGN OWNED BY efficio TO efficio_owner/);
    expect(t).toMatch(/grants_api "\$novo"/);
    expect(t).toMatch(/--exit-on-error/);
  });

  it('OK: atualizar.sh — uma atualização por vez, backup ANTES da migração e para se o backup falhar', () => {
    const t = script('atualizar.sh');
    expect(t).toMatch(/flock -n 9/);
    expect(t).toMatch(/git -C "\$DEPLOY_DIR" pull --ff-only/);
    expect(t).toMatch(/dc config --quiet/);
    const backup = t.indexOf('scripts/backup.sh" --antes-de-atualizar');
    const up = t.indexOf('dc up -d --remove-orphans');
    expect(backup).toBeGreaterThan(0);
    expect(up).toBeGreaterThan(backup);
    expect(t).toMatch(/if ! "\$DEPLOY_DIR\/scripts\/backup\.sh" --antes-de-atualizar; then[\s\S]{0,200}exit 1/);
    expect(t).toMatch(/State\.Health\.Status/);
  });

  it('OK: db-init — papéis separados, senhas fora da linha de comando, API sem herança e com timeouts', () => {
    const t = read('deploy/db-init/10-efficio.sh');
    expect(t).toMatch(/\\getenv owner_pw EFFICIO_OWNER_DB_PASSWORD/);
    expect(t).toMatch(/<<'SQL'/); // heredoc literal: nada do ambiente é interpolado pelo bash
    expect(t).toMatch(/CREATE ROLE efficio_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(t).toMatch(/CREATE ROLE efficio LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(t).toMatch(/GRANT effinance_app TO efficio WITH INHERIT FALSE, SET TRUE/);
    expect(t).toMatch(/ALTER ROLE efficio SET statement_timeout/);
    expect(t).toMatch(/ALTER ROLE efficio SET idle_in_transaction_session_timeout/);
    expect(t).toMatch(/REVOKE ALL ON DATABASE efficio FROM PUBLIC/);
  });

  it('OK: grants-api.sql — a API não recebe nada nas tabelas financeiras nem apaga a auditoria', () => {
    const t = code(read('deploy/sql/grants-api.sql'));
    expect(t).toMatch(/REVOKE ALL ON ALL TABLES IN SCHEMA public FROM efficio/);
    expect(t).toMatch(/REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
    expect(t).toMatch(/GRANT SELECT, INSERT ON audit_logs TO efficio;/);
    const granted = [...t.matchAll(/GRANT [A-Z, ]+ ON\s+([\w,\s]+?)\s+TO efficio/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim()));
    for (const fin of ['transactions', 'contacts', 'accounts', 'tasks', 'deliveries', 'client_documents', 'recurrences'])
      expect(granted, fin).not.toContain(fin);
    expect(t).not.toMatch(/GRANT [^;]*\bALL\b[^;]*TO efficio/);
    expect(t).not.toMatch(/(UPDATE|DELETE|TRUNCATE)[^;]*audit_logs/);
  });

  it('OK: o timer do backup roda como efficio (não root), sem novos privilégios', () => {
    const svc = read('deploy/systemd/efficio-backup.service');
    expect(svc).toMatch(/^User=efficio$/m);
    expect(svc).toMatch(/^NoNewPrivileges=yes$/m);
    expect(svc).toMatch(/^PrivateTmp=yes$/m);
    expect(read('deploy/systemd/efficio-backup.timer')).toMatch(/Persistent=true/);
  });
});

describe('segredos no repositório', () => {
  it('OK: nenhum arquivo de segredo versionado (.env real, chave privada, certificado, .npmrc, dump)', () => {
    const files = git('ls-files').split('\n').filter(Boolean);
    const bad = files.filter((f) => /(^|\/)\.env($|\.(?!example$))|\.(pem|key|p12|pfx|gpg|dump|tfstate)$|(^|\/)(id_rsa|id_ed25519)|(^|\/)\.npmrc$/.test(f));
    expect(bad).toEqual([]);
    expect(files).toContain('sistema/deploy/.env.example');
  });

  it('OK: nenhuma chave AWS/GitHub/Google/Slack/Mercado Pago, chave privada ou JWT nos arquivos versionados', () => {
    const pattern =
      'AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|' +
      'xox[baprs]-[0-9A-Za-z-]{10,}|-----BEGIN ([A-Z]+ )?PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}|' +
      'GOCSPX-[A-Za-z0-9_-]{20,}|APP_USR-[0-9a-f-]{20,}|sk_live_[0-9A-Za-z]{20,}|hooks\\.slack\\.com/services/T';
    const hits = git('grep', '-nIE', pattern, '--', '.', ':!**/pnpm-lock.yaml', ':!sistema/apps/api/test/security-audit-2026-12-13-producao.test.ts');
    expect(hits).toBe('');
  });

  it('OK: deploy/.env.example só tem marcadores (nenhum valor com cara de segredo gerado)', () => {
    const env = read('deploy/.env.example');
    for (const line of env.split('\n').filter((l) => /^[A-Z_]+=/.test(l))) {
      const value = line.slice(line.indexOf('=') + 1).replace(/^'|'$/g, '');
      expect(value, line).not.toMatch(/^[0-9a-f]{32,}$|^[A-Za-z0-9+/]{40,}={0,2}$|^[A-Za-z0-9_-]{43,}$/);
    }
    expect(env).toMatch(/^JWT_SECRET=gerado-pelo-script$/m);
    expect(env).toMatch(/^ENCRYPTION_MASTER_KEY=gerado-pelo-script$/m);
    for (const ig of [read('.gitignore'), readFileSync(path.join(REPO, '.gitignore'), 'utf8')]) {
      expect(ig).toMatch(/^\.env$/m);
      expect(ig).toMatch(/^\.env\.\*$/m);
      expect(ig).toMatch(/^!\.env\.example$/m);
    }
  });
});

describe('dependências (pnpm) e cadeia de suprimentos', () => {
  it('OK: pnpm fixado por versão + sha512; só o esbuild roda script de instalação; quarentena de 24 h', () => {
    expect(JSON.parse(read('package.json')).packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/);
    const ws = read('pnpm-workspace.yaml');
    expect(ws).toMatch(/onlyBuiltDependencies:\n {2}- esbuild\n(?! {2}-)/);
    expect(ws).toMatch(/^strictDepBuilds: true$/m);
    expect(Number(ws.match(/^minimumReleaseAge: (\d+)$/m)?.[1])).toBeGreaterThanOrEqual(1440);
    expect(ws).toMatch(/^blockExoticSubdeps: true$/m);
    expect(ws).toMatch(/^trustPolicy: no-downgrade$/m);
  });

  it('OK: lockfile v9 só com pacotes do registro com integridade sha512 (sem git, tarball ou link)', () => {
    const lock = read('pnpm-lock.yaml');
    expect(lock.startsWith("lockfileVersion: '9.0'")).toBe(true);
    expect(lock).not.toMatch(/tarball:|git\+|github:|codeload\.github|(?<![A-Za-z])file:|link:(?!\.\.\/\.\.\/packages)/);
    const resolutions = lock.match(/resolution: \{[^}]*\}/g) ?? [];
    expect(resolutions.length).toBeGreaterThan(100);
    for (const r of resolutions) expect(r).toMatch(/integrity: sha512-/);
  });

  it('OK: nenhuma dependência de produção por URL/git, sem `latest`/`*` e sem scripts de ciclo de vida', () => {
    for (const f of ['package.json', 'apps/api/package.json', 'apps/web/package.json', 'packages/shared/package.json']) {
      const pkg = JSON.parse(read(f));
      for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }) as [string, string][]) {
        expect(range, `${f} ${name}`).not.toMatch(/^(\*|latest|https?:|git|github:|file:)/);
      }
      for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) expect(pkg.scripts?.[hook], `${f} ${hook}`).toBeUndefined();
    }
  });
});

describe('GitHub Actions e Dependabot', () => {
  const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8');

  it('OK: token sem permissão no topo, cada job só contents: read, sem pull_request_target nem segredos', () => {
    expect(ci).toMatch(/^permissions: \{\}$/m);
    const perms = [...ci.matchAll(/^ {4}permissions:\n((?: {6}.+\n)+)/gm)].map((m) => m[1]!.trim());
    expect(perms.length).toBeGreaterThanOrEqual(5);
    for (const p of perms) expect(p).toBe('contents: read');
    expect(code(ci)).not.toMatch(/pull_request_target|workflow_run/);
    expect(ci).not.toMatch(/\$\{\{\s*secrets\./);
    // Nada de texto controlado pelo autor do PR interpolado num `run:` (injeção de script).
    expect(ci).not.toMatch(/\$\{\{\s*github\.(event\.(pull_request|issue|comment|head_commit)|head_ref)/);
  });

  it('OK: ações de terceiros fixadas por SHA completo, checkout sem credencial persistida, binários com sha256', () => {
    const uses = [...ci.matchAll(/uses: (\S+)/g)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(5);
    for (const u of uses) expect(u, u).toMatch(/@[0-9a-f]{40}$/);
    const checkouts = ci.match(/uses: actions\/checkout@\S+[^\n]*\n(?:\s+with:\n(?:\s{10}.+\n)+)?/g) ?? [];
    for (const c of checkouts) expect(c).toMatch(/persist-credentials: false/);
    expect(ci).toMatch(/sha256sum -c -/g);
    expect(ci).toMatch(/pnpm install --frozen-lockfile/);
    expect(ci).toMatch(/shellcheck -S style deploy\/scripts\/\*\.sh deploy\/db-init\/\*\.sh/);
    expect(ci).toMatch(/gitleaks/);
    const dep = readFileSync(path.join(REPO, '.github/dependabot.yml'), 'utf8');
    for (const eco of ['github-actions', 'docker', 'docker-compose', 'npm']) expect(dep).toContain(`package-ecosystem: ${eco}`);
  });
});

describe('pacote ZIP de deploy (git archive)', () => {
  it('OK (corrigido 14/12/2026): o pacote leva testes, .claude/agents e os relatórios de segurança, ao contrário do que o guia promete', () => {
    // docs/deploy-hostinger.md: "pacote ... gerado a partir da versão final, sem senhas nem arquivos de
    // teste". Mas o .gitattributes só marca export-ignore em duas pastas de skills: `git archive HEAD`
    // leva 229 arquivos de teste, 263 de sistema/.claude e 54 de sistema/docs/security (pentests com o
    // passo a passo de ataques antigos) para /opt/efficio/app. Correção: `export-ignore` para
    // sistema/apps/*/test, **/*.test.*, sistema/.claude, sistema/.agents, sistema/docs/security (e um
    // script versionado que gere o ZIP + VERSAO.txt + SHA-256).
    const attr = (f: string) => git('check-attr', 'export-ignore', '--', f).trim().endsWith(': set');
    for (const f of [
      'sistema/apps/api/test/helpers.ts',
      'sistema/apps/web/src/features/deliveries/deliveries.test.tsx',
      'sistema/.claude/agents/security-producao-vps.md',
      'sistema/docs/security/threat-model.md',
    ])
      expect(attr(f), f).toBe(true);
  });

  it('OK: o pacote não leva .env nem nada ignorado (git archive só exporta arquivos versionados)', () => {
    const tracked = git('ls-files').split('\n');
    expect(tracked).not.toContain('sistema/deploy/.env');
    expect(tracked).not.toContain('sistema/apps/api/.env');
  });
});
