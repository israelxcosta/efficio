import { describe, expect, it } from 'vitest';
import {
  barcodeDigits,
  barcodeDv,
  bradescoAgencyDv,
  digitableLine,
  dueFactor,
  freeField,
  interleaved2of5,
  mod10,
  printedNossoNumero,
} from '../src/modules/boletos/boleto-barcode';

// Examples from the Bradesco CNAB 400 manual ("Fator de Vencimento", "Linha Digitável").
const MANUAL_FREE = '00310' + '4003177200' + '2800952790';
const MANUAL_BARCODE = '2379' + '7' + '1001' + '0000000000' + MANUAL_FREE;

describe('Boleto Bradesco: código de barras e linha digitável (manual)', () => {
  it('fator de vencimento: tabela de correlação do manual e a nova data-base de 22/02/2025', () => {
    expect(dueFactor('2000-07-03')).toBe('1000');
    expect(dueFactor('2000-07-05')).toBe('1002');
    expect(dueFactor('2002-05-01')).toBe('1667');
    expect(dueFactor('2010-11-17')).toBe('4789');
    expect(dueFactor('2025-02-21')).toBe('9999');
    expect(dueFactor('2025-02-22')).toBe('1000');
    expect(dueFactor('2025-02-23')).toBe('1001');
    expect(dueFactor('2025-02-24')).toBe('1002');
    expect(dueFactor('2027-01-15')).toBe(String(1000 + 692));
  });

  it('DAC módulo 10 dos três campos do exemplo do manual', () => {
    expect(mod10('237900310')).toBe('2');
    expect(mod10('4003177200')).toBe('3');
    expect(mod10('2800952790')).toBe('5');
  });

  it('linha digitável do exemplo do manual', () => {
    expect(digitableLine(MANUAL_BARCODE)).toBe('23790.03102 40031.772003 28009.527905 7 10010000000000');
  });

  it('DV do código de barras: módulo 11 sobre as 43 posições; 0, 1 ou > 9 viram 1', () => {
    const without = MANUAL_BARCODE.slice(0, 4) + MANUAL_BARCODE.slice(5);
    expect(barcodeDv(without)).toBe('7'); // the DV printed in the manual's example
    // A sum whose remainder makes 11 - r = 10 or 11 must give 1.
    for (let n = 0; n < 200; n++) {
      const d = barcodeDv(String(n).padStart(43, '0'));
      expect(d).not.toBe('0');
    }
  });

  it('campo livre: agência(4) + carteira(2) + nosso número(11) + conta(7) + 0', () => {
    expect(freeField({ agency: '0402', carteira: '09', nossoNumero: 1, account: '0072283' })).toBe('0402' + '09' + '00000000001' + '0072283' + '0');
  });

  it('o boleto do arquivo de teste CB151201 (R$ 950,00, vence 15/01/2027) fecha com a linha digitável', () => {
    const code = barcodeDigits({ agency: '0402', carteira: '09', nossoNumero: 1, account: '0072283', dueDate: '2027-01-15', amount: 95000 });
    expect(code).toHaveLength(44);
    expect(code.slice(0, 4)).toBe('2379');
    expect(code.slice(5, 9)).toBe(dueFactor('2027-01-15'));
    expect(code.slice(9, 19)).toBe('0000095000');
    expect(code.slice(19)).toBe('0402090000000000100722830');
    expect(code[4]).toBe(barcodeDv(code.slice(0, 4) + code.slice(5)));
    const line = digitableLine(code);
    expect(line.replace(/[^\d]/g, '')).toHaveLength(47);
    expect(line.split(' ')[4]).toBe(code.slice(5, 19));
  });

  it('nosso número impresso (carteira/número-DV) e DV da agência', () => {
    expect(printedNossoNumero('09', 1)).toBe('09/00000000001-1');
    expect(printedNossoNumero('09', 2)).toBe('09/00000000002-P');
    expect(bradescoAgencyDv('0402')).toBe('2');
  });

  it('2 de 5 intercalado: início nnnn, 5 barras e 5 espaços por par, fim wnn', () => {
    const bars = interleaved2of5(MANUAL_BARCODE);
    expect(bars).toHaveLength(4 + 44 * 5 + 3);
    expect(bars.startsWith('nnnn')).toBe(true);
    expect(bars.endsWith('wnn')).toBe(true);
    // Each digit has exactly 2 wide elements.
    expect((bars.match(/w/g) ?? []).length).toBe(44 * 2 + 1);
    expect(() => interleaved2of5('123')).toThrow();
  });
});
