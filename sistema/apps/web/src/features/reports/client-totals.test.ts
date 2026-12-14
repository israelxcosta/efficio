import { describe, expect, it } from 'vitest';
import { dueDateOptionLabel } from './components/client-totals-tab';

describe('conferência: filtro por dia de vencimento (dono, 14/12/2026)', () => {
  it('opção mostra a data e quantos clientes vencem nela', () => {
    expect(dueDateOptionLabel({ date: '2026-12-05', clients: 12 })).toBe('05/12/2026 · 12 clientes');
    expect(dueDateOptionLabel({ date: '2026-12-15', clients: 1 })).toBe('15/12/2026 · 1 cliente');
  });
});
