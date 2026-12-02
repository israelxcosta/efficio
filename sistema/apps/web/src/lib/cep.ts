// Address by CEP in the forms: once the 8 digits are typed, street, district, city and state come
// from `GET /api/cep/:cep` (number and complement stay with the person).

import { useRef } from 'react';
import type { CepLookupResult } from '@effinance/shared';
import { api } from './api';
import { toastError } from './notify';

export type AddressField = 'street' | 'district' | 'city' | 'state';
const FIELDS: readonly AddressField[] = ['street', 'district', 'city', 'state'];

/** Returns the handler to call with the CEP as typed (masked or not). */
export function useCepAutofill(fill: (field: AddressField, value: string) => void): (cep: string) => void {
  const last = useRef<string | null>(null);
  return (cep: string) => {
    const digits = cep.replace(/\D/g, '');
    if (digits.length !== 8) {
      last.current = null;
      return;
    }
    if (digits === last.current) return;
    last.current = digits;
    api<CepLookupResult>(`/cep/${digits}`)
      .then((address) => {
        for (const field of FIELDS) {
          const value = address[field];
          if (value) fill(field, value);
        }
      })
      .catch(toastError);
  };
}
