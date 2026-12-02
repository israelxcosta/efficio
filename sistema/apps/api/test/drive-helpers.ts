// The Google Drive OAuth in tests: the state is bound to the browser's cookie (audit 02/12/2026).
import { bindingOf, DRIVE_OAUTH_COOKIE } from '../src/modules/drive/service';
import type { Res } from './helpers';

/** `Cookie` header with the binding secret set by `POST /drive/google/connect`. */
export function driveCookieOf(res: Res<unknown>): string {
  const c = res.raw.cookies.find((x) => x.name === DRIVE_OAUTH_COOKIE);
  if (!c) throw new Error('POST /drive/google/connect did not set the binding cookie');
  return `${DRIVE_OAUTH_COOKIE}=${c.value}`;
}

/** A fixed browser secret, its cookie and its binding (to sign states by hand). */
export const TEST_BROWSER_SECRET = 'b'.repeat(43);
export const TEST_BROWSER_COOKIE = `${DRIVE_OAUTH_COOKIE}=${TEST_BROWSER_SECRET}`;
export const testBinding = () => bindingOf(TEST_BROWSER_SECRET);
