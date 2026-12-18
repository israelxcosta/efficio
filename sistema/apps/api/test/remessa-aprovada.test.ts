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

/** sha256 do código aprovado (commit 042512e, homologado em 15/12/2026). */
const APPROVED_SOURCE = 'd199d77510a0711effb948351ade67871815079e1a8db0171eaee82aed57dbc0';
/** sha256 do arquivo CB151201.REM enviado ao Bradesco e aprovado. */
const APPROVED_FILE = '0f8e3ec23f770d4c3c6feed1ed8c70a160374f4847ca61b3fd9a3d827b88b80f';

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
  });
});
