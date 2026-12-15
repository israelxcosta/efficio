import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { boletoInstructions, buildBoletosPdf, formatPhone, type BoletoPdfData } from '../src/modules/boletos/boleto-pdf';
import { dailyInterest } from '../src/modules/boletos/cnab400-bradesco';

const boleto: BoletoPdfData = {
  beneficiary: { name: 'EFFICIO CONTABILIDADE LTDA', document: '60020568000104' },
  agency: '0402',
  account: '0072283',
  accountDv: '9',
  carteira: '09',
  nossoNumero: 1,
  documentNumber: '0000000001',
  issueDate: '2026-12-15',
  dueDate: '2027-01-15',
  amount: 95000,
  discount: { amount: 4000, until: '2027-01-15' },
  fineBps: 200,
  interestMonthlyBps: 100,
  payer: { name: 'CLIENTE TESTE UM', document: '52998224725', address: 'RUA EXEMPLO 100 - CENTRO', zipCode: '01001000' },
  items: [
    { description: 'Honorário 12/2026', amount: 80000 },
    { description: 'Empregados (3) 12/2026', amount: 15000 },
  ],
};

describe('Boleto Bradesco em PDF', () => {
  it('uma página A4 por boleto', async () => {
    const bytes = await buildBoletosPdf([boleto, { ...boleto, nossoNumero: 2, discount: null }]);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    const { width, height } = doc.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);
  });

  it('as instruções mostram os mesmos juros por dia que a remessa envia', () => {
    expect(dailyInterest(95000, 100)).toBe(32);
    const lines = boletoInstructions(boleto);
    expect(lines[0]).toBe('Até 15/01/2027, conceder desconto de R$ 40,00.');
    expect(lines[1]).toContain('multa de 2,00%');
    expect(lines[1]).toContain('juros de 1,00% ao mês');
    expect(lines[1]).toContain('0,32 por dia');
  });

  it('nomes com caracteres fora da fonte padrão não quebram o PDF', async () => {
    const bytes = await buildBoletosPdf([{ ...boleto, payer: { ...boleto.payer, name: 'CAFÉ 😀 LTDA — 中文' } }]);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it('modelo da Efficio (fatura + ficha): logo PNG, contatos; imagem inválida ou WebP cai para o nome', async () => {
    const png = await (await PDFDocument.create()).save(); // not a PNG: must not break the PDF
    for (const logo of [{ bytes: png, type: 'image/png' }, { bytes: png, type: 'image/webp' }, null]) {
      const bytes = await buildBoletosPdf([{ ...boleto, reference: 'REF 12/2026' }], { logo, color: '#004AAD', phone: '19996859637', email: 'contato@efficio.com.br' });
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    }
  });

  it('modelo da Efficio com muitos serviços, nomes longos e sem competência continua em uma página', async () => {
    const items = Array.from({ length: 14 }, (_, i) => ({ description: `Serviço extraordinário número ${i + 1} — ${'x'.repeat(80)}`, amount: 12345 }));
    const payer = { ...boleto.payer, name: 'C'.repeat(120), address: 'A'.repeat(200), city: 'Campinas', state: 'SP' };
    const bytes = await buildBoletosPdf([{ ...boleto, items, payer, reference: null }], { color: 'inválida', phone: '1934567890', email: 'contato@efficio.com.br' });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it('telefone no formato brasileiro', () => {
    expect(formatPhone('19996859637')).toBe('(19) 99685-9637');
    expect(formatPhone('+55 19 99685-9637')).toBe('(19) 99685-9637');
    expect(formatPhone('1934567890')).toBe('(19) 3456-7890');
  });
});
