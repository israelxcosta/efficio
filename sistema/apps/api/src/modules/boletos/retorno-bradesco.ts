// Leitura endurecida do retorno CNAB 400 Bradesco (auditoria 15/12/2026: API-2, API-6, PT-04, DADOS15-3).
// Pure module (no I/O). The remessa side (cnab400-bradesco.ts) was approved by the bank and is frozen: this file
// only reads retornos and never changes what a remessa carries.

import { isISODate } from '@effinance/shared';
import type { ISODate, RetornoItem } from './cnab400-bradesco';

const RECORD = 400;

/**
 * The retorno as read for the baixa. `records`: the file's CNAB records (types 0, 1, 3 and 9 only), each padded
 * to 400 positions and joined by CRLF — the only part of the uploaded text that is stored (DADOS15-3).
 */
export type StrictRetorno = { companyCode: string; date: ISODate; items: RetornoItem[]; records: string };

/** A retorno that is not a well-formed Bradesco CNAB 400 file (the route answers 422). */
export class InvalidRetornoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRetornoError';
  }
}

const slice = (l: string, from: number, to: number) => l.slice(from - 1, to); // 1-based inclusive

function fromDdmmaa(value: string): ISODate | null {
  if (!/^\d{6}$/.test(value)) return null;
  const iso = `20${value.slice(4, 6)}-${value.slice(2, 4)}-${value.slice(0, 2)}`;
  return isISODate(iso) ? iso : null;
}

/**
 * Reads the retorno strictly: only records 0 (first line), 1, 3 (rateio, kept and not read) and 9 of at most 400
 * printable positions (ASCII and Latin-1 letters: the browser decodes the file as windows-1252). The numeric
 * fields read are digits only (blank = 0 for amounts) and the dates real calendar dates, so no sign, NaN or
 * Infinity reaches the baixa. Anything else throws {@link InvalidRetornoError}.
 */
export function parseRetornoStrict(text: string): StrictRetorno {
  const lines = text
    .replace(/\x1A/g, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  const first = lines[0] ?? '';
  if (!first.startsWith('02RETORNO01COBRANCA')) {
    throw new InvalidRetornoError('Arquivo invalido: nao e um retorno de cobranca CNAB 400 (esperado cabecalho 02RETORNO01COBRANCA).');
  }
  if (first.slice(76, 79) !== '237') throw new InvalidRetornoError('Arquivo invalido: o retorno nao e do Bradesco (banco 237).');
  let companyCode = '';
  let date = '';
  const items: RetornoItem[] = [];
  const records: string[] = [];
  const digitsAt = (l: string, n: number, from: number, to: number, what: string) => {
    const v = slice(l, from, to);
    if (!/^\d+$/.test(v)) throw new InvalidRetornoError(`Arquivo invalido: ${what} nao numerico na linha ${n}.`);
    return v;
  };
  const cents = (l: string, n: number, from: number, to: number, what: string) => {
    if (slice(l, from, to).trim() === '') return 0;
    const v = Number(digitsAt(l, n, from, to, what));
    if (!Number.isSafeInteger(v)) throw new InvalidRetornoError(`Arquivo invalido: ${what} fora do limite na linha ${n}.`);
    return v;
  };
  const dateAt = (l: string, n: number, from: number, to: number, what: string) => {
    const v = slice(l, from, to);
    if (v.trim() === '' || v === '000000') return null;
    const iso = fromDdmmaa(v);
    if (!iso) throw new InvalidRetornoError(`Arquivo invalido: ${what} invalida na linha ${n}.`);
    return iso;
  };
  for (const [index, raw] of lines.entries()) {
    const n = index + 1;
    const line = raw.replace(/\s+$/, '');
    if (line.length > RECORD || !/^[\x20-\x7E\xA0-\xFF]*$/.test(line)) {
      throw new InvalidRetornoError(`Arquivo invalido: a linha ${n} nao e um registro CNAB 400.`);
    }
    const kind = line[0];
    if (kind === '0' && index === 0) {
      companyCode = slice(line, 27, 46).trim();
      date = dateAt(line, n, 95, 100, 'data do arquivo') ?? '';
    } else if (kind === '1') {
      const reasonsRaw = slice(line, 319, 328).padEnd(10, ' ');
      const reasons: string[] = [];
      for (let i = 0; i < 10; i += 2) {
        const r = reasonsRaw.slice(i, i + 2);
        if (r.trim() !== '' && r !== '00') reasons.push(r);
      }
      items.push({
        nossoNumero: Number(digitsAt(line, n, 71, 81, 'nosso numero')),
        occurrence: digitsAt(line, n, 109, 110, 'ocorrencia'),
        occurrenceDate: dateAt(line, n, 111, 116, 'data da ocorrencia') ?? '',
        creditDate: dateAt(line, n, 296, 301, 'data do credito'),
        amount: cents(line, n, 153, 165, 'valor do titulo'),
        paid: cents(line, n, 254, 266, 'valor pago'),
        discount: cents(line, n, 241, 253, 'desconto'),
        interest: cents(line, n, 267, 279, 'juros'),
        fee: cents(line, n, 176, 188, 'tarifa'),
        reasons,
      });
    } else if (kind !== '3' && kind !== '9') {
      throw new InvalidRetornoError(`Arquivo invalido: a linha ${n} nao e um registro CNAB 400 (tipo 0, 1, 3 ou 9).`);
    }
    records.push(line.padEnd(RECORD, ' '));
  }
  return { companyCode, date, items, records: `${records.join('\r\n')}\r\n` };
}
