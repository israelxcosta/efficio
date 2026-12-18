// Leitura de um arquivo de remessa já guardado: o que o banco registrou para cada boleto (auditoria 15/12/2026,
// M5/PT-03). Pure module (no I/O). Only reads; the remessa builder (cnab400-bradesco.ts, approved by the bank)
// is frozen and does not depend on this file.

import { isISODate } from '@effinance/shared';
import type { ISODate } from './cnab400-bradesco';

/** What the remessa registered for one boleto (detail record type 1, occurrence 01). */
export type RemessaRecord = {
  nossoNumero: number;
  carteira: string; // 2 digits
  agency: string; // 4 digits
  account: string; // 7 digits
  accountDv: string;
  fineBps: number;
  dueDate: ISODate;
  amount: number;
  issueDate: ISODate;
  interestPerDay: number;
  discount: number;
  payer: { document: string; name: string; address: string; zipCode: string };
};

const slice = (l: string, from: number, to: number) => l.slice(from - 1, to); // 1-based inclusive

function fromDdmmaa(value: string): ISODate | null {
  if (!/^\d{6}$/.test(value)) return null;
  const iso = `20${value.slice(4, 6)}-${value.slice(2, 4)}-${value.slice(0, 2)}`;
  return isISODate(iso) ? iso : null;
}

/**
 * The boletos a remessa registered (detail records type 1 with occurrence 01), by nosso número, read from the
 * positions of the Bradesco CNAB 400 layout: carteira 22–24, agência 25–29, conta 30–36, DV 37, multa 66–70,
 * nosso número 71–81, vencimento 121–126, valor 127–139, emissão 151–156, juros/dia 161–173, desconto
 * 180–192, pagador 219–334. Lines that do not fit are skipped.
 */
export function parseRemessaRecords(content: string): Map<number, RemessaRecord> {
  const out = new Map<number, RemessaRecord>();
  const num = (l: string, from: number, to: number) => {
    const v = slice(l, from, to);
    return /^\d+$/.test(v) ? Number(v) : null;
  };
  for (const line of content.replace(/\x1A/g, '').split(/\r?\n/)) {
    if (line.length < 394 || line[0] !== '1' || slice(line, 109, 110) !== '01') continue;
    const nossoNumero = num(line, 71, 81);
    const amount = num(line, 127, 139);
    const due = fromDdmmaa(slice(line, 121, 126));
    const agency = slice(line, 25, 29);
    const account = slice(line, 30, 36);
    if (nossoNumero === null || amount === null || !due || !/^\d{5}$/.test(agency) || !/^\d{7}$/.test(account)) continue;
    out.set(nossoNumero, {
      nossoNumero,
      carteira: slice(line, 22, 24).slice(-2),
      agency: agency.slice(-4),
      account,
      accountDv: slice(line, 37, 37),
      fineBps: slice(line, 66, 66) === '2' ? (num(line, 67, 70) ?? 0) : 0,
      dueDate: due,
      amount,
      issueDate: fromDdmmaa(slice(line, 151, 156)) ?? due,
      interestPerDay: num(line, 161, 173) ?? 0,
      discount: num(line, 180, 192) ?? 0,
      payer: {
        document: slice(line, 219, 220) === '01' ? slice(line, 224, 234) : slice(line, 221, 234),
        name: slice(line, 235, 274).trim(),
        address: slice(line, 275, 314).trim(),
        zipCode: slice(line, 327, 334),
      },
    });
  }
  return out;
}
