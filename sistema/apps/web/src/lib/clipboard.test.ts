// Owner's rule (19/12/2026): numeric data is copied with its digits only (`copyDigits`); texts keep `copyText`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyDigits, copyText } from './clipboard';

function stubClipboard() {
  const writeText = vi.fn(async (_: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  return writeText;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('copyDigits', () => {
  it('copies only the digits of CNPJ, CPF, registrations, phone, CEP and a digitable line', async () => {
    const writeText = stubClipboard();
    const cases: [string, string][] = [
      ['11.222.333/0001-81', '11222333000181'],
      ['529.982.247-25', '52998224725'],
      ['110.042.490.114', '110042490114'],
      ['(11) 98765-4321', '11987654321'],
      ['01310-100', '01310100'],
      ['23793.38128 60000.000003 00000.000400 1 84340000010000', '23793381286000000000300000000400184340000010000'],
    ];
    for (const [value, digits] of cases) {
      expect(await copyDigits(value)).toBe(true);
      expect(writeText).toHaveBeenLastCalledWith(digits);
    }
  });

  it('copies nothing without a digit', async () => {
    const writeText = stubClipboard();
    expect(await copyDigits('—')).toBe(false);
    expect(await copyDigits(null)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('copyText keeps the text as it is (links, e-mails, messages)', async () => {
    const writeText = stubClipboard();
    await copyText('https://efficio.com.br/convite/abc-123');
    expect(writeText).toHaveBeenLastCalledWith('https://efficio.com.br/convite/abc-123');
  });
});
