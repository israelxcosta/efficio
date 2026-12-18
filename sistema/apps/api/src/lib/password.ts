import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const KEY_LENGTH = 64;
/**
 * OWASP Password Storage minimum for scrypt: N=2^14, r=8, p=5 — the same 16 MiB as before, ~5x the CPU
 * (~150 ms here). Raised from p=1 in the security audit of 15/12/2026 (M9; bank data). Every hash carries
 * its own parameters, so the old ones keep verifying; a successful login re-hashes them with these
 * (auth/service.ts, `outdatedPasswordHash`). The demo's alias (apps/web/src/demo/password.ts) uses
 * PBKDF2 and is not re-hashed. Login, reset and step-up are rate limited per IP and per account.
 */
const PARAMS = { N: 16384, r: 8, p: 5 } as const;

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Format: scrypt$N$r$p$saltB64$hashB64 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, KEY_LENGTH, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !n || !r || !p || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const key = await scryptAsync(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}
