// The account the current screen shows (Extrato with an account selected, 14/12/2026): a new receita/despesa
// opened from anywhere (quick bar, palette) starts on it. Without one, the office's default account.
import { useEffect } from 'react';

let current: string | null = null;

export function screenAccount(): string | null {
  return current;
}

/** While the screen is mounted, new transactions start on `accountId`. */
export function useScreenAccount(accountId: string | null | undefined): void {
  useEffect(() => {
    current = accountId ?? null;
    return () => {
      if (current === (accountId ?? null)) current = null;
    };
  }, [accountId]);
}
