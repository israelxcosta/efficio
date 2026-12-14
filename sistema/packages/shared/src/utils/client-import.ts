// Importação do cadastro de clientes por CNPJ (dono, 13/12/2026). O modelo (CSV com ";", abre no Excel)
// traz todas as colunas do cadastro que o registro do cliente edita (permissão `clients`): dados, contatos
// da empresa e do sócio, endereço, inscrições e o vencimento de cada documento. Cada linha casa com um
// cliente pelo CNPJ; só as células preenchidas mudam algo (vazia = mantém). Este módulo só lê e converte:
// a API valida cada campo com `clientRegistrationInputSchema`, as mesmas regras do formulário.

import { CLIENT_DOCUMENT_KINDS, SIMPLES_ANNEXES, TAX_REGIME_LABELS, TAX_REGIMES, type ClientDocumentKind, type SimplesAnnex, type TaxRegime } from '../constants';
import type { ClientRegistrationInput } from '../schemas';
import { isValidCNPJ, onlyDigits } from './documents';

type RegistrationKey = keyof ClientRegistrationInput;

export type ClientImportColumn =
  | { header: string; target: 'cnpj' }
  | { header: string; target: 'registration'; field: Exclude<RegistrationKey, 'document'>; parse?: 'date' | 'regime' | 'annex' | 'yesno' | 'emails' }
  | { header: string; target: 'document'; kind: ClientDocumentKind };

/** Short names of the documents (the column header is the expiry of that document). */
const DOCUMENT_HEADERS: Record<Exclude<ClientDocumentKind, 'other'>, string> = {
  digital_certificate: 'Certificado digital',
  ecac_power_of_attorney: 'Procuração e-CAC',
  cnd_federal: 'CND federal',
  cnd_state: 'CND estadual',
  cnd_municipal: 'CND municipal',
  crf_fgts: 'CRF do FGTS',
  cndt: 'CNDT',
  operating_license: 'Alvará de funcionamento',
  sanitary_license: 'Licença sanitária',
  fire_certificate: 'AVCB/CLCB',
  environmental_license: 'Licença ambiental',
  pcmso: 'PCMSO',
  pgr: 'PGR',
  ltcat: 'LTCAT',
  professional_registration: 'Registro em órgão de classe',
};

/** Columns of the template, in order. */
export const CLIENT_IMPORT_COLUMNS: readonly ClientImportColumn[] = [
  { header: 'CNPJ', target: 'cnpj' },
  { header: 'Razão social', target: 'registration', field: 'name' },
  { header: 'Nome fantasia', target: 'registration', field: 'tradeName' },
  { header: 'Data de abertura', target: 'registration', field: 'openedAt', parse: 'date' },
  { header: 'CNAE principal', target: 'registration', field: 'mainActivity' },
  { header: 'Regime tributário', target: 'registration', field: 'taxRegime', parse: 'regime' },
  { header: 'Anexo do Simples', target: 'registration', field: 'simplesAnnex', parse: 'annex' },
  { header: 'E-mail', target: 'registration', field: 'email' },
  { header: 'E-mails adicionais', target: 'registration', field: 'extraEmails', parse: 'emails' },
  { header: 'Telefone/WhatsApp', target: 'registration', field: 'phone' },
  { header: 'Grupo de WhatsApp (link)', target: 'registration', field: 'whatsappGroup' },
  { header: 'Sócio/responsável', target: 'registration', field: 'responsibleName' },
  { header: 'E-mail do sócio', target: 'registration', field: 'responsibleEmail' },
  { header: 'Telefone do sócio', target: 'registration', field: 'responsiblePhone' },
  { header: 'CEP', target: 'registration', field: 'zipCode' },
  { header: 'Rua', target: 'registration', field: 'street' },
  { header: 'Número', target: 'registration', field: 'number' },
  { header: 'Complemento', target: 'registration', field: 'complement' },
  { header: 'Bairro', target: 'registration', field: 'district' },
  { header: 'Cidade', target: 'registration', field: 'city' },
  { header: 'UF', target: 'registration', field: 'state' },
  { header: 'Inscrição estadual', target: 'registration', field: 'stateRegistration' },
  { header: 'IE isenta', target: 'registration', field: 'stateRegistrationExempt', parse: 'yesno' },
  { header: 'Inscrição municipal', target: 'registration', field: 'municipalRegistration' },
  ...CLIENT_DOCUMENT_KINDS.filter((k): k is Exclude<ClientDocumentKind, 'other'> => k !== 'other').map(
    (kind): ClientImportColumn => ({ header: DOCUMENT_HEADERS[kind], target: 'document', kind }),
  ),
];

/** Most rows read from one file. */
export const CLIENT_IMPORT_MAX_ROWS = 2000;
/** Most columns of a line: the template has ~40; a file with thousands would make every line cost (audit 13/12/2026). */
export const CLIENT_IMPORT_MAX_COLUMNS = 200;

/** The template: the header row only, ";"-separated with a BOM (Excel in Portuguese opens it with accents). */
export function clientImportTemplateCsv(): string {
  return '﻿' + CLIENT_IMPORT_COLUMNS.map((c) => c.header).join(';') + '\r\n';
}

/**
 * Reads a CSV (";" or ","; quotes; line breaks inside quotes). The delimiter is the one of the first line.
 * A line with more than `maxColumns` fields throws (a hostile file cannot make the reader do quadratic work).
 */
export function parseCsv(text: string, maxColumns = Number.POSITIVE_INFINITY): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
      if (row.length >= maxColumns) throw new Error(`A planilha tem colunas demais (máximo de ${maxColumns})`);
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const fold = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** "25/12/2026", "25/12/26" or "2026-12-25" → "2026-12-25"; null when it is not a real date. */
export function parseImportDate(value: string): string | null {
  const v = value.trim();
  let y: number, m: number, d: number;
  const br = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (br) [d, m, y] = [Number(br[1]), Number(br[2]), Number(br[3]!.length === 2 ? `20${br[3]}` : br[3])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 1900 || y > 2199) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const REGIMES_BY_NAME = new Map<string, TaxRegime>(TAX_REGIMES.flatMap((r) => [[fold(TAX_REGIME_LABELS[r]), r] as const, [fold(r), r] as const]));
REGIMES_BY_NAME.set('simples', 'simples_nacional');
REGIMES_BY_NAME.set('presumido', 'presumed_profit');
REGIMES_BY_NAME.set('real', 'real_profit');
REGIMES_BY_NAME.set('imune', 'exempt');
REGIMES_BY_NAME.set('isenta', 'exempt');

export interface ClientImportRow {
  /** Line in the file (the header is line 1). */
  line: number;
  /** 14 digits; '' when missing. */
  cnpj: string;
  /** Only the filled cells, as typed (the API validates them with the client form rules). */
  registration: Partial<Record<Exclude<RegistrationKey, 'document'>, unknown>>;
  /** Expiry of each document filled in the row. */
  documents: { kind: ClientDocumentKind; expiresAt: string }[];
  /** "Coluna: problema", in the order of the columns. */
  errors: string[];
}

export interface ClientImportParse {
  rows: ClientImportRow[];
  /** Headers that match no column (ignored). */
  unknownHeaders: string[];
}

/** Reads the filled spreadsheet. Throws when there is no CNPJ column or there are too many rows. */
export function parseClientImport(text: string): ClientImportParse {
  const [head = [], ...body] = parseCsv(text, CLIENT_IMPORT_MAX_COLUMNS);
  const byHeader = new Map(CLIENT_IMPORT_COLUMNS.map((c) => [fold(c.header), c]));
  const columns = head.map((h) => byHeader.get(fold(h)) ?? null);
  if (!columns.some((c) => c?.target === 'cnpj')) throw new Error('A planilha precisa da coluna CNPJ');
  const unknownHeaders = head.filter((h, i) => h.trim() && !columns[i]).map((h) => h.trim());
  const filled = body.map((cells, i) => ({ cells, line: i + 2 })).filter(({ cells }) => cells.some((c) => c.trim()));
  if (filled.length > CLIENT_IMPORT_MAX_ROWS) throw new Error(`Máximo de ${CLIENT_IMPORT_MAX_ROWS} empresas por arquivo`);

  const rows = filled.map(({ cells, line }): ClientImportRow => {
    const row: ClientImportRow = { line, cnpj: '', registration: {}, documents: [], errors: [] };
    // Errors in the order of the template's columns, whatever the order in the file.
    const found = columns
      .map((column, i) => ({ column, value: (cells[i] ?? '').trim() }))
      .filter((c): c is { column: ClientImportColumn; value: string } => c.column !== null)
      .sort((a, b) => CLIENT_IMPORT_COLUMNS.indexOf(a.column) - CLIENT_IMPORT_COLUMNS.indexOf(b.column));
    for (const { column, value } of found) {
      if (column.target === 'cnpj') {
        const digits = onlyDigits(value);
        row.cnpj = digits && digits.length <= 14 ? digits.padStart(14, '0') : digits;
        if (!value) row.errors.push('CNPJ: informe o CNPJ');
        else if (!isValidCNPJ(row.cnpj)) row.errors.push('CNPJ: inválido');
        continue;
      }
      if (!value) continue;
      if (column.target === 'document') {
        const expiresAt = parseImportDate(value);
        if (expiresAt) row.documents.push({ kind: column.kind, expiresAt });
        else row.errors.push(`${column.header}: data inválida (use DD/MM/AAAA)`);
        continue;
      }
      const parsed = parseCell(column.parse, value);
      if (parsed.ok) row.registration[column.field] = parsed.value;
      else row.errors.push(`${column.header}: ${parsed.error}`);
    }
    return row;
  });
  return { rows, unknownHeaders };
}

function parseCell(kind: 'date' | 'regime' | 'annex' | 'yesno' | 'emails' | undefined, value: string): { ok: true; value: unknown } | { ok: false; error: string } {
  switch (kind) {
    case 'date': {
      const date = parseImportDate(value);
      return date ? { ok: true, value: date } : { ok: false, error: 'data inválida (use DD/MM/AAAA)' };
    }
    case 'regime': {
      const regime = REGIMES_BY_NAME.get(fold(value));
      return regime ? { ok: true, value: regime } : { ok: false, error: `use um destes: ${TAX_REGIMES.map((r) => TAX_REGIME_LABELS[r]).join(', ')}` };
    }
    case 'annex': {
      const annex = value.toUpperCase().replace(/^ANEXO\s*/, '').trim().split(/\s/)[0] as SimplesAnnex;
      return (SIMPLES_ANNEXES as readonly string[]).includes(annex) ? { ok: true, value: annex } : { ok: false, error: 'use I, II, III, IV ou V' };
    }
    case 'yesno': {
      const v = fold(value);
      if (['sim', 's', 'x', 'yes'].includes(v)) return { ok: true, value: true };
      if (['nao', 'n', 'no'].includes(v)) return { ok: true, value: false };
      return { ok: false, error: 'use Sim ou Não' };
    }
    case 'emails':
      return { ok: true, value: value.split(/[;,\s]+/).filter(Boolean) };
    default:
      return { ok: true, value };
  }
}
