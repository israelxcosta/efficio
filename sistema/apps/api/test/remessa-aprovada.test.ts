// TRAVA DA REMESSA APROVADA PELO BRADESCO (dono, 18/12/2026) — NÃO ALTERAR.
//
// O arquivo de remessa CNAB 400 gerado por `cnab400-bradesco.ts` foi homologado pelo banco
// (arquivo CB151201.REM, "empresa emite"). Qualquer mudança no código que monta a remessa pode
// fazer o banco recusar arquivos ou registrar boletos errados. Estes testes falham se:
//   1. o arquivo-fonte `src/modules/boletos/cnab400-bradesco.ts` mudar em QUALQUER byte;
//   2. a remessa montada com os dados do arquivo aprovado deixar de ser idêntica a ele.
// Precisa de algo novo (leitura de retorno, validações, PDF)? Faça em OUTRO arquivo, que pode
// importar deste. Só o dono pode autorizar mudar a remessa, e aí o banco precisa homologar de novo.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boletoMessages, buildRemessa, remessaFileName } from '../src/modules/boletos/cnab400-bradesco';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * sha256 do código aprovado: layout homologado em 15/12/2026 e, em 18/12/2026, sem o 0x1A depois do trailer —
 * o Net Empresa recusou o CB181201.REM ("tamanho do registro inválido", linha 29 = só o 0x1A). Mudança
 * autorizada pelo dono ao pedir a correção.
 */
const APPROVED_SOURCE = '5077f73657476b38a94d20a0a975fe64a91e9bfdcc44e047f8158f13637a2074';
/** sha256 do CB151201.REM aprovado (o mesmo conteúdo, terminado em CR LF, sem o 0x1A). */
const APPROVED_FILE = '6206c944541d7fa060d1cf6037192f303388e29ae77d3e0e81a3bdff8ce24a43';

describe('TRAVA: remessa CNAB 400 aprovada pelo Bradesco (não alterar)', () => {
  it('o código que monta a remessa é exatamente o aprovado', () => {
    const source = readFileSync(here('../src/modules/boletos/cnab400-bradesco.ts'));
    expect(
      sha256(source),
      'cnab400-bradesco.ts mudou. A remessa foi aprovada pelo banco: desfaça a mudança e faça o que precisa em outro arquivo.',
    ).toBe(APPROVED_SOURCE);
  });

  it('a remessa montada com os dados do arquivo aprovado é idêntica, byte a byte', () => {
    const approved = readFileSync(here('./fixtures/remessa-aprovada/CB151201.REM'));
    expect(sha256(approved)).toBe(APPROVED_FILE);
    const date = '2026-12-15';
    const mk = (nossoNumero: number, name: string, document: string, items: { description: string; amount: number }[], discount: number) => {
      const { lines, summary } = boletoMessages(items);
      return {
        occurrence: '01' as const,
        nossoNumero,
        documentNumber: String(nossoNumero).padStart(10, '0'),
        dueDate: '2027-01-15',
        issueDate: date,
        amount: items.reduce((s, i) => s + i.amount, 0),
        discount,
        payer: { document, name, address: 'RUA EXEMPLO 100 - CENTRO', zipCode: '01001000' },
        firstMessage: 'REF 12/2026',
        summary,
        messages: lines,
      };
    };
    const file = buildRemessa({
      company: { code: '6112620', name: 'EFFICIO CONTABILIDADE LTDA' },
      account: { agency: '0402', account: '0072283', accountDv: '9', carteira: '09' },
      issuer: 'company',
      sequence: 1,
      date,
      fineBps: 200,
      interestMonthlyBps: 100,
      boletos: [
        mk(1, 'CLIENTE TESTE UM', '52998224725', [
          { description: 'Honorário 12/2026', amount: 80000 },
          { description: 'Empregados (3) 12/2026', amount: 15000 },
        ], 4000),
        mk(2, 'CLIENTE TESTE DOIS', '11144477735', [{ description: 'Honorário 12/2026', amount: 45000 }], 0),
      ],
    });
    expect(remessaFileName(date, 1)).toBe('CB151201.REM');
    expect(Buffer.from(file, 'latin1').equals(approved), 'a remessa gerada difere do arquivo aprovado pelo banco').toBe(true);
    // O formato que o Net Empresa aceita: só registros de 400 posições, cada um terminado em CR LF.
    expect(file.split('\r\n').slice(0, -1).every((r) => r.length === 400)).toBe(true);
    expect(file.endsWith('9' + ' '.repeat(393) + '000006\r\n')).toBe(true);
  });
});
