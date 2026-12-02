// CNAE in the client form (owner, 02/12/2026): typing the 7 digits of a subclass (4752100 or 4752-1/00) and
// leaving the field fills "4752-1/00 — Comércio varejista…" from the official IBGE table (`GET /api/cnae/:code`).

import type { CnaeLookupResult } from '@effinance/shared';
import { api } from './api';
import { toastError } from './notify';

/** The 7 digits when the field holds only a code (a description already typed is left alone). */
export function cnaeCodeOnly(value: string): string | null {
  const v = value.trim();
  if (!/^[\d.\-/\s]+$/.test(v)) return null;
  const digits = v.replace(/\D/g, '');
  return digits.length === 7 ? digits : null;
}

/** Fills the field with the official label when it holds only a code. */
export async function fillCnae(value: string, set: (label: string) => void): Promise<void> {
  const code = cnaeCodeOnly(value);
  if (!code) return;
  try {
    set((await api<CnaeLookupResult>(`/cnae/${code}`)).label);
  } catch (error) {
    toastError(error);
  }
}
