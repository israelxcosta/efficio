import { describe, expect, it } from 'vitest';
import { isCommonPassword, newPasswordSchema, registerSchema } from '../src';

// Security audit 30/11/2026, A3: passwords that meet "10+ with letters and numbers" but top the leaked lists.
const COMMON = [
  'password123', 'qwerty123456', 'senha123456', 'abc1234567', 'Senha@2026', 'Efficio2026!', '1q2w3e4r5t',
  '2026qwer1234', 'a123456789', 'aaaaaaaaa1', '123456senha', 'senhasenha12', 'Flamengo1981', '1qaz2wsx3edc',
  'a1b2c3d4e5', 'qwer12345678', 'Mudar@123456',
];
const FINE = [
  'Cafe-Azul-Ponte-47', 'mR8#vq2Lpz0w', 'Contadora 2026 da Rua Sete', 'x9384756201', 'Br4sil-Laranja-Torre',
  'm1nha c4sa amarela', 'senhaforte!praia9',
];

describe('common passwords', () => {
  it.each(COMMON)('rejects %s', (pw) => {
    expect(isCommonPassword(pw)).toBe(true);
    expect(newPasswordSchema.safeParse(pw).success).toBe(false);
  });
  it.each(FINE)('accepts %s', (pw) => {
    expect(isCommonPassword(pw)).toBe(false);
    expect(newPasswordSchema.safeParse(pw).success).toBe(true);
  });
  it('the sign-up form applies the same rule', () => {
    const base = { name: 'Ana', email: 'ana@exemplo.com.br', acceptTerms: true as const };
    expect(registerSchema.safeParse({ ...base, password: 'senha123456' }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, password: 'Cafe-Azul-Ponte-47' }).success).toBe(true);
  });
});
