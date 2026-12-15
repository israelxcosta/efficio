/**
 * Código de barras e linha digitável do boleto Bradesco (manual "Cobrança Bradesco — layout CNAB 400",
 * capítulos "Montagem dos Dados do Código de Barras", "Linha Digitável" e "Fator de Vencimento").
 * Pure functions, no Node-only imports (the demo runs this module in the browser).
 */
import { bradescoNossoNumeroDv } from './cnab400-bradesco';

const BASE_1997 = Date.UTC(1997, 9, 7); // data-base 07/10/1997
const DAY = 86_400_000;

/** Fator de vencimento: days since 07/10/1997; from 22/02/2025 (day 10 000) it starts again at 1000. */
export function dueFactor(dueDate: string): string {
  const [y, m, d] = dueDate.split('-').map(Number) as [number, number, number];
  const days = Math.round((Date.UTC(y, m - 1, d) - BASE_1997) / DAY);
  if (days < 1000) throw new Error(`Vencimento fora do intervalo do fator: ${dueDate}`);
  const factor = days <= 9999 ? days : ((days - 10_000) % 9000) + 1000;
  return String(factor).padStart(4, '0');
}

/** Módulo 10 of the digitable-line fields: weights 2,1,2,1… from the right, products > 9 add their digits. */
export function mod10(digits: string): string {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    const p = Number(digits[i]) * weight;
    sum += p > 9 ? Math.floor(p / 10) + (p % 10) : p;
    weight = weight === 2 ? 1 : 2;
  }
  return String((10 - (sum % 10)) % 10);
}

/** Barcode check digit: módulo 11, weights 2..9 from the right; 0, 1 or > 9 become 1. */
export function barcodeDv(digits43: string): string {
  let sum = 0;
  let weight = 2;
  for (let i = digits43.length - 1; i >= 0; i--) {
    sum += Number(digits43[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return dv === 0 || dv === 1 || dv > 9 ? '1' : String(dv);
}

export interface BarcodeInput {
  agency: string; // 4 digits, no DV
  carteira: string; // 2 digits (09)
  nossoNumero: number; // 11 digits, no DV
  account: string; // 7 digits, no DV
  dueDate: string; // YYYY-MM-DD
  amount: number; // cents
}

const digitsOnly = (v: string) => v.replace(/\D/g, '');
const pad = (v: string | number, n: number) => String(v).padStart(n, '0');

/** Campo livre Bradesco: agência(4) + carteira(2) + nosso número(11) + conta(7) + zero. */
export function freeField(i: Pick<BarcodeInput, 'agency' | 'carteira' | 'nossoNumero' | 'account'>): string {
  const agency = pad(digitsOnly(i.agency), 4);
  const carteira = pad(digitsOnly(i.carteira), 2).slice(-2);
  const account = pad(digitsOnly(i.account), 7);
  const nn = pad(i.nossoNumero, 11);
  if (agency.length !== 4 || account.length !== 7 || nn.length !== 11) throw new Error('Agência, conta ou nosso número fora do tamanho');
  return `${agency}${carteira}${nn}${account}0`;
}

/** The 44 digits of the barcode. */
export function barcodeDigits(i: BarcodeInput): string {
  if (!Number.isInteger(i.amount) || i.amount < 0 || i.amount > 99_999_999_99) throw new Error('Valor do boleto inválido');
  const tail = `${dueFactor(i.dueDate)}${pad(i.amount, 10)}${freeField(i)}`;
  const head = '2379';
  return `${head}${barcodeDv(head + tail)}${tail}`;
}

/** Linha digitável, formatted as the bank prints it: `23790.03102 40031.772003 28009.527905 7 10010000000000`. */
export function digitableLine(barcode: string): string {
  if (!/^\d{44}$/.test(barcode)) throw new Error('Código de barras deve ter 44 dígitos');
  const f1 = barcode.slice(0, 4) + barcode.slice(19, 24);
  const f2 = barcode.slice(24, 34);
  const f3 = barcode.slice(34, 44);
  const c1 = f1 + mod10(f1);
  const c2 = f2 + mod10(f2);
  const c3 = f3 + mod10(f3);
  return `${c1.slice(0, 5)}.${c1.slice(5)} ${c2.slice(0, 5)}.${c2.slice(5)} ${c3.slice(0, 5)}.${c3.slice(5)} ${barcode[4]} ${barcode.slice(5, 19)}`;
}

/** "Carteira / Nosso número" as printed: `09/00000000001-1`. */
export function printedNossoNumero(carteira: string, nossoNumero: number): string {
  const c = pad(digitsOnly(carteira), 2).slice(-2);
  return `${c}/${pad(nossoNumero, 11)}-${bradescoNossoNumeroDv(c, nossoNumero)}`;
}

/** Agência DV (módulo 11, weights 5,4,3,2; 10 → P, 11 → 0), used only when the settings carry none. */
export function bradescoAgencyDv(agency: string): string {
  const a = pad(digitsOnly(agency), 4);
  const sum = [5, 4, 3, 2].reduce((s, w, i) => s + Number(a[i]) * w, 0);
  const dv = 11 - (sum % 11);
  return dv === 10 ? 'P' : dv === 11 ? '0' : String(dv);
}

/**
 * Interleaved 2 of 5: the bar/space widths ("n" narrow, "w" wide) of the whole symbol, starting with a
 * bar: start nnnn, one pair of digits at a time (first digit in the bars, second in the spaces), stop wnn.
 */
const I25: Record<string, string> = {
  '0': 'nnwwn',
  '1': 'wnnnw',
  '2': 'nwnnw',
  '3': 'wwnnn',
  '4': 'nnwnw',
  '5': 'wnwnn',
  '6': 'nwwnn',
  '7': 'nnnww',
  '8': 'wnnwn',
  '9': 'nwnwn',
};

export function interleaved2of5(digits: string): string {
  if (!/^\d+$/.test(digits) || digits.length % 2) throw new Error('2 de 5 intercalado exige quantidade par de dígitos');
  let out = 'nnnn';
  for (let i = 0; i < digits.length; i += 2) {
    const bars = I25[digits[i]!]!;
    const spaces = I25[digits[i + 1]!]!;
    for (let k = 0; k < 5; k++) out += bars[k]! + spaces[k]!;
  }
  return out + 'wnn';
}
