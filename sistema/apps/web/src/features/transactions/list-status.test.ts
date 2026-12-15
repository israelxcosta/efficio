import { describe, expect, it } from 'vitest';
import { BILLS_ORIGIN, listViewOf, queryStatusOf } from './list-status';

const p = (q: string) => new URLSearchParams(q);

describe('Contas a pagar / a receber: em aberto e o botão dos pagos', () => {
  it('opens with only what is still open; the switch adds the paid ones', () => {
    expect(listViewOf(p(''))).toEqual({ view: 'open', showPaid: false });
    expect(queryStatusOf('open', false)).toBe('pending');
    expect(listViewOf(p('pagos=1'))).toEqual({ view: 'open', showPaid: true });
    expect(queryStatusOf('open', true)).toBe('all');
  });

  it('"Vencidos" stays a view of its own; older links keep working', () => {
    expect(listViewOf(p('status=overdue&pagos=1'))).toEqual({ view: 'overdue', showPaid: false });
    expect(queryStatusOf('overdue', true)).toBe('overdue');
    expect(listViewOf(p('status=paid')).showPaid).toBe(true);
    expect(listViewOf(p('status=all')).showPaid).toBe(true);
    expect(listViewOf(p('status=pending')).showPaid).toBe(false);
  });

  it('keeps to the entries made in the system, never the imported bank movements', () => {
    expect(BILLS_ORIGIN).toBe('manual');
  });
});
