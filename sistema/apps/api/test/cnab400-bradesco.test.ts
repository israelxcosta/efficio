import { describe, expect, it } from 'vitest';
import {
  boletoMessages,
  bradescoNossoNumeroDv,
  buildRemessa,
  cnabNumber,
  cnabText,
  parseRetorno,
  remessaFileName,
  type RemessaBoleto,
  type RemessaInput,
} from '../src/modules/boletos/cnab400-bradesco';

const boleto = (over: Partial<RemessaBoleto> = {}): RemessaBoleto => ({
  occurrence: '01',
  nossoNumero: 123,
  documentNumber: 'EF123',
  dueDate: '2026-12-10',
  issueDate: '2026-12-01',
  amount: 135000,
  discount: 6000,
  payer: { document: '12.345.678/0001-95', name: 'Padaria Pão Dourado Ltda', address: 'Av Paulista 1000', zipCode: '01310-100' },
  firstMessage: 'REF 11/2026',
  summary: 'HONORARIO, EMPREGADOS E 1 SERVICO',
  messages: ['HONORARIO R$ 1.000,00 / EMPREGADOS R$ 350,00', '', '', ''],
  ...over,
});
const sample: RemessaInput = {
  company: { code: '123456', name: 'Escritorio Contabil' },
  account: { agency: '1234', account: '56789', accountDv: '0', carteira: '09' },
  issuer: 'company',
  sequence: 7,
  date: '2026-12-13',
  fineBps: 200,
  interestMonthlyBps: 100,
  boletos: [boleto()],
};
const split = (file: string) => file.split('\r\n'); // ends with '' (the trailer's CR LF)

describe('cnab400 bradesco', () => {
  it('DV do nosso número: exemplo do manual e os casos 0 e P', () => {
    expect(bradescoNossoNumeroDv('19', 2)).toBe('8');
    expect(bradescoNossoNumeroDv('19', 1)).toBe('P');
    expect(bradescoNossoNumeroDv('19', 6)).toBe('0');
  });

  it('remessa: header, detalhe tipo 1, mensagens tipo 2 e trailer com 400 posições e CRLF', () => {
    const file = buildRemessa(sample);
    // Each record ends with CR LF and nothing follows the trailer: the Net Empresa refused a trailing 0x1A as a
    // 1-byte record (owner, 18/12/2026).
    expect(file.endsWith('\r\n')).toBe(true);
    expect(file.includes('\x1A')).toBe(false);
    const lines = split(file);
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(0, -1).every((l) => l.length === 400)).toBe(true);
    expect(lines[0]!.slice(0, 26)).toBe('01REMESSA01COBRANCA       ');
    expect(lines[0]!.slice(76, 94)).toBe('237BRADESCO       ');
    expect(lines[0]!.slice(108, 117)).toBe('MX0000007');
    const d = lines[1]!;
    expect(d.slice(21, 24)).toBe('009');
    expect(d.slice(65, 70)).toBe('20200');
    expect(d.slice(70, 82)).toBe('00000000123' + bradescoNossoNumeroDv('09', 123));
    expect(d[92]).toBe('2');
    expect(d.slice(108, 110)).toBe('01');
    expect(d.slice(126, 139)).toBe('0000000135000');
    expect(d.slice(147, 150)).toBe('12N');
    expect(d.slice(160, 173)).toBe('0000000000045');
    expect(d.slice(173, 179)).toBe('101226');
    expect(d.slice(179, 192)).toBe('0000000006000');
    expect(d.slice(218, 220)).toBe('02');
    expect(d.slice(234, 274)).toBe(cnabText('Padaria Pão Dourado Ltda', 40));
    expect(d.slice(326, 334)).toBe('01310100');
    expect(d.slice(334, 394).trim()).toBe(sample.boletos[0]!.summary);
    expect(lines[2]![0]).toBe('2');
    expect(lines[2]!.slice(1, 81).trimEnd()).toBe(cnabText(sample.boletos[0]!.messages[0], 80).trimEnd());
    expect(lines[2]!.slice(366, 394)).toBe('009' + '01234' + '0056789' + '0' + d.slice(70, 82));
    expect(lines[2]!.slice(321, 359)).toBe('0'.repeat(38));
    expect(lines[2]!.slice(359, 366)).toBe(' '.repeat(7));
    expect(lines[3]![0]).toBe('9');
    expect(lines.map((l) => l.slice(394, 400)).slice(0, 4)).toEqual(['000001', '000002', '000003', '000004']);
  });

  it('pedido de baixa: ocorrência 02 e sem mensagens', () => {
    const lines = split(buildRemessa({ ...sample, boletos: [boleto({ occurrence: '02', messages: ['', '', '', ''] })] }));
    expect(lines).toHaveLength(4);
    expect(lines[1]!.slice(108, 110)).toBe('02');
    expect(lines[2]![0]).toBe('9');
  });

  it('sem desconto: data limite e valor do desconto zerados', () => {
    const d = split(buildRemessa({ ...sample, boletos: [boleto({ discount: 0 })] }))[1]!;
    expect(d.slice(173, 179)).toBe('000000');
    expect(d.slice(179, 192)).toBe('0000000000000');
  });

  it('textos com acento, & e longos saem em ASCII maiúsculo cortado no campo', () => {
    expect(cnabText('Açaí & Café', 12)).toBe('ACAI & CAFE ');
    expect(cnabText('Ação@#', 6)).toBe('ACAO  ');
    expect(cnabNumber(12345, 3)).toBe('345');
    const long = 'José da Conceição Ñandú Comércio de Alimentos e Serviços Ltda';
    const d = split(buildRemessa({ ...sample, boletos: [boleto({ payer: { ...boleto().payer, name: long } })] }))[1]!;
    expect(d.slice(234, 274)).toBe(cnabText(long, 40));
    expect(d.slice(234, 274)).toMatch(/^[A-Z0-9 .,/&()$+-]{40}$/);
  });

  it('mensagens: 4 linhas de até 80, cada uma com ao menos 41 posições (completa com "."); excesso vira "+N ITENS"', () => {
    const short = boletoMessages([{ description: 'Honorário', amount: 100000 }]);
    expect(short.lines[0]).toBe('HONORARIO R$ 1.000,00'.padEnd(41, '.'));
    expect(short.lines[1]).toBe('');
    expect(short.summary).toBe('HONORARIO');
    const three = boletoMessages([
      { description: 'Honorário contábil', amount: 100000 },
      { description: 'Empregados', amount: 35000 },
      { description: 'Certificado', amount: 9000 },
    ]);
    expect(three.summary).toBe('HONORARIO, EMPREGADOS E 1 SERVICO');
    const many = boletoMessages(Array.from({ length: 40 }, (_, i) => ({ description: `Servico numero ${i}`, amount: 12345 })));
    expect(many.lines.every((l) => l.length >= 41 && l.length <= 80)).toBe(true);
    expect(many.lines[3]).toMatch(/\+\d+ ITENS$/);
    const shown = many.lines.join(' ').match(/SERVICO NUMERO/g)!.length;
    expect(many.lines[3]).toContain(`+${40 - shown} ITENS`);
    expect(many.summary.length).toBeLessThanOrEqual(60);
  });

  it('mensagens: contagem de itens ocultos, item longo e separador ASCII', () => {
    const five = boletoMessages(Array.from({ length: 5 }, (_, i) => ({ description: `Servico ${'X'.repeat(50)}${i}`, amount: 123456 })));
    expect(five.lines[3]).toMatch(/\+2 ITENS\.*$/);
    expect(five.lines.slice(0, 3).every((l) => l.includes('R$ 1.234,56'))).toBe(true);
    const long = boletoMessages([
      { description: 'D'.repeat(100), amount: 123456 },
      { description: 'Outro', amount: 100 },
    ]);
    expect(long.lines[0]).toMatch(/^D+ R\$ 1\.234,56$/);
    expect(long.lines[0]).toHaveLength(80);
    expect(long.lines[1]).toBe('OUTRO R$ 1,00'.padEnd(41, '.'));
    const sep = boletoMessages([{ description: 'A', amount: 100 }, { description: 'B', amount: 200 }]);
    expect(sep.lines[0]).toBe('A R$ 1,00 / B R$ 2,00'.padEnd(41, '.'));
  });

  it('retorno: recusa arquivo que não é retorno do Bradesco', () => {
    expect(() => parseRetorno(buildRemessa(sample))).toThrow(/retorno/);
    const other = '02RETORNO01COBRANCA'.padEnd(76) + '001BANCO DO BRASIL'.padEnd(324);
    expect(() => parseRetorno(other)).toThrow(/237/);
  });

  it('arquivo de teste: nome .TST e no máximo 10 boletos (11 → erro)', () => {
    expect(remessaFileName('2026-12-13', 2, true)).toBe('CB131202.TST');
    const ten = Array.from({ length: 10 }, (_, i) => boleto({ nossoNumero: i + 1 }));
    expect(() => buildRemessa({ ...sample, test: true, boletos: ten })).not.toThrow();
    expect(() => buildRemessa({ ...sample, test: true, boletos: [...ten, boleto()] })).toThrow();
    expect(() => buildRemessa({ ...sample, boletos: [...ten, boleto()] })).not.toThrow();
  });

  it('retorno: lê confirmação 02 com tarifa, rejeição 03 com motivos e liquidação 06 com juros de mora, desconto e data do crédito', () => {
    const header = ('02RETORNO01COBRANCA'.padEnd(26) + '123456'.padStart(20, '0')).padEnd(76) + '237BRADESCO'.padEnd(18) + '131226';
    const detail = (nn: string, occ: string, date: string, f: Record<number, string> = {}) => {
      const a = Array.from({ length: 400 }, () => ' ');
      const put = (pos: number, v: string) => [...v].forEach((c, i) => (a[pos - 1 + i] = c));
      put(1, '1');
      put(71, nn);
      put(109, occ);
      put(111, date);
      put(153, '0000000135000');
      for (const [p, v] of Object.entries(f)) put(Number(p), v);
      return a.join('');
    };
    const text = [
      header,
      detail('000000001230', '02', '131226', { 176: '0000000000325' }),
      detail('000000001249', '03', '131226', { 319: '0204000000' }),
      detail('000000001258', '06', '141226', {
        241: '0000000006000',
        254: '0000000130000',
        267: '0000000000450',
        296: '151226',
      }),
      '3'.padEnd(400),
      '',
      '\x1A',
    ].join('\r\n');
    for (const t of [text, text.replace(/\r\n/g, '\n')]) {
      const r = parseRetorno(t);
      expect(r.companyCode).toBe('00000000000000123456');
      expect(r.date).toBe('2026-12-13');
      expect(r.items).toHaveLength(3);
      expect(r.items[0]).toMatchObject({ nossoNumero: 123, occurrence: '02', occurrenceDate: '2026-12-13', fee: 325, amount: 135000, creditDate: null, reasons: [] });
      expect(r.items[1]).toMatchObject({ nossoNumero: 124, occurrence: '03', reasons: ['02', '04'] });
      expect(r.items[2]).toMatchObject({ occurrence: '06', paid: 130000, discount: 6000, interest: 450, creditDate: '2026-12-15', occurrenceDate: '2026-12-14' });
    }
  });

  it('nome do arquivo: CB1312 + 01 + .REM', () => expect(remessaFileName('2026-12-13', 1)).toBe('CB131201.REM'));
});
