import { describe, expect, it } from 'vitest';
import { isCommonPassword } from './common-passwords';

describe('isCommonPassword', () => {
  it('pega palavra comum com dígitos e padrões de teclado', () => {
    for (const p of ['senha123456', 'password2026', '123efficio', '1q2w3e4r5t', 'qwerty12345', 'a1b2c3d4e5'])
      expect(isCommonPassword(p), p).toBe(true);
  });

  it('pega leetspeak de palavra comum (auditoria 13/12/2026, L2)', () => {
    for (const p of ['P@ssw0rd2024', 'Passw0rd123', 'Pa$$w0rd123', 'S3nh@2026!', '@dmin2026!!', 'Fl@mengo123'])
      expect(isCommonPassword(p), p).toBe(true);
  });

  it('aceita senhas fortes', () => {
    for (const p of ['Xk9#mQ2!pLz', 'cavalo-bateria-grampo-9', 'Tr0mb0ne-azul-77', 'Efficio-Fiscal-Dez-2026x', 'meuCachorroRex2019'])
      expect(isCommonPassword(p), p).toBe(false);
  });
});
