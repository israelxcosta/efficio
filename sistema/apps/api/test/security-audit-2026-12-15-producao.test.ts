// Auditoria 15/12/2026 — servidor de produção e cadeia de suprimentos (dados bancários, pdf-lib).
// Testes estáticos do kit de deploy, do CI e do lockfile. Não usam o banco.
// `OK:` prova uma defesa (passa). `FALHA:` prova um achado (fica falhando até a correção). Todos os achados desta rodada já estão corrigidos: os testes viraram regressão.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { decodeImageDataUri } from '../src/lib/images';

const SISTEMA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO = path.resolve(SISTEMA, '..');
const read = (rel: string) => readFileSync(path.join(SISTEMA, rel), 'utf8');
const code = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*(#|\/\/|--)/.test(l))
    .join('\n');

const COMPOSE = read('deploy/docker-compose.prod.yml');
const BACKUP = read('deploy/scripts/backup.sh');
const ATUALIZAR = read('deploy/scripts/atualizar.sh');
const LOCK = read('pnpm-lock.yaml');

function crc32(buf: Buffer): number {
  let crc = ~0;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])), 8 + data.length);
  return out;
}
/** PNG cinza de w×h só de zeros: poucos KB comprimidos, centenas de MB ao decodificar (pdf-lib/UPNG/pako). */
function pngBomb(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8 bits
  ihdr[9] = 0; // cinza
  const idat = zlib.deflateSync(Buffer.alloc((w + 1) * h), { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('auditoria 15/12/2026 — pdf-lib e logo do escritório', () => {
  it('OK: pdf-lib fixado em versão exata e com integrity no lockfile; sem scripts de instalação', () => {
    expect(JSON.parse(read('apps/api/package.json')).dependencies['pdf-lib']).toBe('1.17.1');
    expect(LOCK).toMatch(/pdf-lib@1\.17\.1:\n\s+resolution: \{integrity: sha512-/);
    expect(LOCK).toMatch(/pako@1\.0\.11:\n\s+resolution: \{integrity: sha512-/);
    expect(LOCK).toMatch(/'@pdf-lib\/upng@1\.0\.1':\n\s+resolution: \{integrity: sha512-/);
    expect(read('pnpm-workspace.yaml')).toMatch(/onlyBuiltDependencies:\n\s+- esbuild\n/);
  });

  it('PNG de ~250 KB (dentro do limite de 500 KB) com 16000x16000 px é recusado como logo (I1: bomba de pixels)', () => {
    // 249 KB comprimidos -> 256 MB decodificados por pdf-lib/UPNG (medido: 2,3 GB de RSS, 7 s de CPU bloqueando
    // o event loop; a API roda com limite de 512 MB). Só o tipo e a assinatura são conferidos hoje.
    const png = pngBomb(16000, 16000);
    expect(png.length).toBeLessThan(500 * 1024);
    const uri = `data:image/png;base64,${png.toString('base64')}`;
    expect(() => decodeImageDataUri(uri, 500 * 1024, 'grande')).toThrow();
  });
});

describe('auditoria 15/12/2026 — backups com dados bancários', () => {
  it('OK: backup cifrado com gpg AES256, senha em arquivo, umask 077, sem cópia em claro no disco', () => {
    const c = code(BACKUP);
    expect(c).toMatch(/--symmetric --cipher-algo AES256/);
    expect(c).toMatch(/--passphrase-file "\$PASS_FILE"/);
    expect(c).toMatch(/^umask 077$/m);
    expect(c).toMatch(/chmod 700 "\$BACKUP_DIR"/);
    expect(c).not.toMatch(/pg_dump[^|\n]*(-f|--file)\b/);
  });

  it('OK: no remoto só há copy e delete com --min-age, restrito a efficio-*.dump.gpg e a pasta própria (nunca sync/purge/move)', () => {
    const c = code(BACKUP);
    expect(c).not.toMatch(/rclone (sync|purge|move|deletefile|cleanup)/);
    const deletes = c.split('\n').filter((l) => /rclone delete/.test(l));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('--min-age');
    expect(deletes[0]).toContain("--include 'efficio-*.dump.gpg'");
    // recusa remoto sem pasta (raiz do Drive) e caminho com ..
    expect(c).toContain('não aponta para uma pasta própria');
    expect(c).toContain('--dry-run');
  });

  it('I2: atualizar.sh mostra /opt/efficio/BACKUP_FALHOU, gravado pela unit de falha do backup', () => {
    expect(code(ATUALIZAR)).toMatch(/-e \/opt\/efficio\/BACKUP_FALHOU/);
    expect(read('deploy/systemd/efficio-backup-falhou.service')).toContain('/opt/efficio/BACKUP_FALHOU');
    expect(code(BACKUP)).toContain('rm -f /opt/efficio/BACKUP_FALHOU');
  });

  it('I3: RCLONE_KEEP_DAYS e RCLONE_KEEP_WEEKLY_DAYS são aplicados no remoto e o guia só promete isso', () => {
    const c = code(BACKUP);
    expect(c).toMatch(/retencao_remota diarios "\$RCLONE_KEEP_DAYS"/);
    expect(c).toMatch(/retencao_remota semanais "\$RCLONE_KEEP_WEEKLY_DAYS"/);
    const guia = read('docs/deploy-hostinger.md');
    expect(guia).toContain('--simular-retencao');
    expect(guia).not.toMatch(/Cópias com mais de 60 dias são apagadas do Drive\n/);
  });

  it('I5: units do backup endurecidas sem perder o que o backup usa (docker, rede, /opt/efficio)', () => {
    for (const f of ['efficio-backup.service', 'efficio-backup-falhou.service']) {
      const u = read(`deploy/systemd/${f}`);
      for (const d of ['NoNewPrivileges=yes', 'PrivateDevices=yes', 'ProtectSystem=strict', 'CapabilityBoundingSet=', 'RestrictAddressFamilies=', 'RestrictSUIDSGID=yes', 'ReadWritePaths=/opt/efficio']) {
        expect(u).toContain(d);
      }
    }
    const b = read('deploy/systemd/efficio-backup.service');
    expect(b).toMatch(/RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6/); // socket do Docker + rede (rclone)
    expect(b).toContain('/run/lock'); // trava compartilhada com o atualizar.sh
  });
});

describe('auditoria 15/12/2026 — compose e CI (regressão)', () => {
  it('OK: nenhum serviço além do caddy publica portas; db só na rede interna', () => {
    expect(COMPOSE.match(/^\s+ports:/gm)?.length).toBe(1);
    const db = COMPOSE.slice(COMPOSE.indexOf('\n  db:'), COMPOSE.indexOf('\n  migrate:'));
    expect(db).toContain('networks: [interna]');
    expect(COMPOSE).toMatch(/interna:\n\s+internal: true/);
  });

  it('OK: CI com token mínimo, ações fixadas por SHA, gitleaks e osv-scanner', () => {
    const ci = code(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8'));
    expect(ci).toMatch(/^permissions: \{\}$/m);
    expect(ci).not.toContain('pull_request_target');
    const usos = [...ci.matchAll(/uses: (\S+)/g)].map((m) => m[1]!);
    for (const u of usos) expect(u).toMatch(/@[0-9a-f]{40}$/);
    expect(ci).toContain('gitleaks');
    expect(ci).toContain('osv-scanner');
  });
});
