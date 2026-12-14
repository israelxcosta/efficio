// Importação do cadastro de clientes por CNPJ (dono, 13/12/2026): o modelo traz todas as colunas do
// cadastro; só as células preenchidas são importadas, casando a linha pelo CNPJ.
import { describe, expect, it } from 'vitest';
import { CLIENT_IMPORT_COLUMNS, clientImportTemplateCsv, parseClientImport, parseCsv } from './client-import';

const header = CLIENT_IMPORT_COLUMNS.map((c) => c.header);
const row = (values: Record<string, string>) => header.map((h) => values[h] ?? '');
const csv = (rows: string[][]) => '﻿' + rows.map((r) => r.map((v) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(';')).join('\r\n');

describe('modelo de importação', () => {
  it('tem todas as colunas do cadastro, começando pelo CNPJ', () => {
    expect(header[0]).toBe('CNPJ');
    for (const h of ['Razão social', 'Nome fantasia', 'Regime tributário', 'E-mail', 'Telefone/WhatsApp', 'Sócio/responsável', 'E-mail do sócio', 'Telefone do sócio', 'CEP', 'Inscrição estadual', 'Inscrição municipal', 'Certificado digital']) {
      expect(header).toContain(h);
    }
    // Um vencimento por tipo de documento (menos "Outro", que precisa de nome).
    expect(CLIENT_IMPORT_COLUMNS.filter((c) => c.target === 'document')).toHaveLength(15);
  });

  it('baixa como CSV com ";" e BOM (abre no Excel com acentos) e só o cabeçalho', () => {
    const text = clientImportTemplateCsv();
    expect(text.startsWith('﻿CNPJ;Razão social;')).toBe(true);
    expect(text.trim().split('\r\n')).toHaveLength(1);
  });
});

describe('leitura da planilha', () => {
  it('CSV com aspas, ";" e quebra de linha dentro do campo; também aceita ","', () => {
    expect(parseCsv('a;"b;c";"d ""e"""\r\n1;2;3')).toEqual([['a', 'b;c', 'd "e"'], ['1', '2', '3']]);
    expect(parseCsv('a,b\n1,"x\ny"')).toEqual([['a', 'b'], ['1', 'x\ny']]);
  });

  it('o exemplo do dono: CNPJ com data na coluna Certificado vira o vencimento do certificado', () => {
    const r = parseClientImport(csv([header, row({ CNPJ: '60020568000104', 'Certificado digital': '25/12/2026', 'E-mail': 'contato@empresa.com.br', 'Telefone do sócio': '(31) 99999-8888' })]));
    expect(r.unknownHeaders).toEqual([]);
    expect(r.rows).toEqual([
      {
        line: 2,
        cnpj: '60020568000104',
        registration: { email: 'contato@empresa.com.br', responsiblePhone: '(31) 99999-8888' },
        documents: [{ kind: 'digital_certificate', expiresAt: '2026-12-25' }],
        errors: [],
      },
    ]);
  });

  it('célula vazia não muda nada; CNPJ formatado ou sem zeros à esquerda é aceito', () => {
    const r = parseClientImport(csv([header, row({ CNPJ: '60.020.568/0001-04' }), row({ CNPJ: '1234567000189', 'Nome fantasia': 'X' })]));
    expect(r.rows[0]).toMatchObject({ cnpj: '60020568000104', registration: {}, documents: [] });
    expect(r.rows[1]!.cnpj).toBe('01234567000189');
  });

  it('regime, anexo e isenção pelos nomes da tela; datas em DD/MM/AAAA ou AAAA-MM-DD; e-mails adicionais separados por vírgula ou ";"', () => {
    const r = parseClientImport(
      csv([header, row({ CNPJ: '60020568000104', 'Regime tributário': 'lucro presumido', 'Anexo do Simples': 'Anexo III', 'IE isenta': 'sim', 'Data de abertura': '2020-01-31', 'E-mails adicionais': 'a@x.com; b@y.com' })]),
    );
    expect(r.rows[0]!.registration).toEqual({
      taxRegime: 'presumed_profit',
      simplesAnnex: 'III',
      stateRegistrationExempt: true,
      openedAt: '2020-01-31',
      extraEmails: ['a@x.com', 'b@y.com'],
    });
  });

  it('erros por célula: data, regime, CNPJ e isenção inválidos; linha sem CNPJ; colunas desconhecidas listadas', () => {
    const r = parseClientImport(
      csv([[...header, 'Coluna nova'], row({ CNPJ: '60020568000105', 'Certificado digital': '31/02/2026', 'Regime tributário': 'Lucro Imaginário', 'IE isenta': 'talvez' }), row({ 'Nome fantasia': 'Sem CNPJ' })]),
    );
    expect(r.unknownHeaders).toEqual(['Coluna nova']);
    expect(r.rows[0]!.errors).toEqual([
      'CNPJ: inválido',
      'Regime tributário: use um destes: Simples Nacional, MEI, Lucro Presumido, Lucro Real, Imune / Isenta, Outro',
      'IE isenta: use Sim ou Não',
      'Certificado digital: data inválida (use DD/MM/AAAA)',
    ]);
    expect(r.rows[1]!.errors).toEqual(['CNPJ: informe o CNPJ']);
  });

  it('arquivo com colunas demais é recusado logo, sem custo por linha (auditoria 13/12/2026)', () => {
    const hostile = 'CNPJ' + ';'.repeat(150_000) + '\r\n' + '1;\r\n'.repeat(2000);
    const started = Date.now();
    expect(() => parseClientImport(hostile)).toThrow('A planilha tem colunas demais (máximo de 200)');
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('linhas totalmente vazias são ignoradas; cabeçalho sem a coluna CNPJ é recusado', () => {
    expect(parseClientImport(csv([header, row({}), row({ CNPJ: '60020568000104' })])).rows).toHaveLength(1);
    expect(() => parseClientImport('Nome;E-mail\r\nA;a@x.com')).toThrow('A planilha precisa da coluna CNPJ');
  });
});
