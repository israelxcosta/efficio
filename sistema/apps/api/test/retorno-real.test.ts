import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRetornoStrict } from '../src/modules/boletos/retorno-bradesco';

// Primeiro retorno real do Bradesco (Net Empresa, 17/12/2026): uma liquidação (06) de um boleto emitido
// fora do Efficio, pago no dia seguinte ao vencimento com multa e juros. O leitor estrito precisa aceitar
// o arquivo como o banco o entrega (CR LF, sem 0x1A).
const file = readFileSync(path.join(__dirname, 'fixtures/retorno-real/CB171200.RET')).toString('latin1');

describe('retorno real do Bradesco', () => {
  it('é lido sem erro: liquidação com valor, pago, juros e datas do arquivo', () => {
    const r = parseRetornoStrict(file);
    expect(r.companyCode).toBe('00000000000006112620');
    expect(r.date).toBe('2026-12-16');
    expect(r.items).toEqual([
      {
        nossoNumero: 63480000014,
        occurrence: '06',
        occurrenceDate: '2026-12-16',
        creditDate: '2026-12-17',
        amount: 26750,
        paid: 27293,
        discount: 0,
        interest: 543,
        fee: 0,
        reasons: [],
      },
    ]);
  });
});
