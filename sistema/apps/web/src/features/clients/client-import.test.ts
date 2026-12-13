// Importação do cadastro por CNPJ (13/12/2026): o arquivo salvo pelo Excel como "CSV (separado por
// vírgulas)" vem em Windows-1252; o modelo baixado vem em UTF-8 com BOM. Os dois chegam certos à prévia.
import { describe, expect, it } from 'vitest';
import { clientImportTemplateCsv, parseClientImport } from '@effinance/shared';
import { readSpreadsheetText } from './client-import-dialog';

describe('leitura da planilha preenchida', () => {
  it('UTF-8 (o modelo) e Windows-1252 (Excel) dão o mesmo texto', async () => {
    const utf8 = new Blob([clientImportTemplateCsv()]);
    expect((await readSpreadsheetText(utf8)).replace(/^\uFEFF/, '').startsWith('CNPJ;Razão social;')).toBe(true);
    // "CNPJ;Razão social" em Windows-1252: "ã" = 0xE3.
    const cp1252 = new Blob([new Uint8Array([...'CNPJ;Raz'].map((c) => c.charCodeAt(0)).concat([0xe3], [...'o social\r\n60020568000104;X'].map((c) => c.charCodeAt(0))))]);
    const text = await readSpreadsheetText(cp1252);
    expect(text.startsWith('CNPJ;Razão social')).toBe(true);
    expect(parseClientImport(text).rows[0]!.registration).toEqual({ name: 'X' });
  });
});
