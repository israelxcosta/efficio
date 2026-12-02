import { describe, expect, it } from 'vitest';
import { cnaeCodeOnly } from './cnae';

describe('CNAE in the client form', () => {
  it('looks up only a bare code of 7 digits (masked or not); a description already typed is left alone', () => {
    expect(cnaeCodeOnly('4752100')).toBe('4752100');
    expect(cnaeCodeOnly(' 4752-1/00 ')).toBe('4752100');
    expect(cnaeCodeOnly('47.52-1-00')).toBe('4752100');
    expect(cnaeCodeOnly('4752-1/00 — Comércio varejista')).toBeNull();
    expect(cnaeCodeOnly('47521')).toBeNull();
    expect(cnaeCodeOnly('')).toBeNull();
  });
});
