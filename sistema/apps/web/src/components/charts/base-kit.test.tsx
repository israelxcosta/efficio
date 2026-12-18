// The common chart kit of the reports (redesign, step 1): marks, the one balloon, the bridge, the
// two-sided bar and the parts-of-the-whole bar.
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Bridge, bridgeLayout, type BridgeStep } from './bridge';
import { CHART_COLORS, formatMoney, MoneyTooltip, NegativeMark, TrendMark, trendFromChange, trendOf } from './chart-utils';
import { DeltaBar, deltaWidth } from './delta-bar';
import { StackBar } from './stack-bar';

const html = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const MINUS = '\u2212';

describe('money text', () => {
  it('uses a real minus and "+" only when asked', () => {
    expect(formatMoney(123_456)).toBe('R$ 1.234,56');
    expect(formatMoney(-123_456)).toBe(`${MINUS}R$ 1.234,56`);
    expect(formatMoney(500, { plus: true })).toBe('+R$ 5,00');
    expect(formatMoney(0, { plus: true })).toBe('R$ 0,00');
  });
});

describe('marks', () => {
  it('draws the red square only when shown, keeping its room', () => {
    expect(html(<NegativeMark />)).toContain('aria-label="negativo"');
    expect(html(<NegativeMark />)).toContain(CHART_COLORS.redStrong);
    const hidden = html(<NegativeMark show={false} />);
    expect(hidden).toContain('aria-hidden="true"');
    expect(hidden).not.toContain(CHART_COLORS.redStrong);
  });

  it('colours the triangle by tone and draws "=" when flat', () => {
    expect(html(<TrendMark direction="up" tone="good" />)).toContain(CHART_COLORS.markUp);
    expect(html(<TrendMark direction="down" tone="bad" />)).toContain(CHART_COLORS.markDown);
    expect(html(<TrendMark direction="flat" />)).toContain('aria-label="igual"');
  });

  it('reads direction and tone from a change', () => {
    expect(trendOf(10)).toEqual({ direction: 'up', tone: 'good' });
    expect(trendOf(10, { higherIsBetter: false })).toEqual({ direction: 'up', tone: 'bad' });
    expect(trendOf(-3, { higherIsBetter: false })).toEqual({ direction: 'down', tone: 'good' });
    expect(trendOf(0)).toEqual({ direction: 'flat', tone: 'neutral' });
    expect(trendOf(null)).toEqual({ direction: 'flat', tone: 'neutral' });
    expect(trendOf(0.0004, { epsilon: 0.0005 })).toEqual({ direction: 'flat', tone: 'neutral' });
    expect(trendFromChange({ tone: 'danger', up: true })).toEqual({ direction: 'up', tone: 'bad' });
    expect(trendFromChange({ tone: 'muted', up: true })).toEqual({ direction: 'flat', tone: 'neutral' });
  });
});

describe('MoneyTooltip', () => {
  const payload = [
    { dataKey: 'entradas', name: 'entradas', value: 611_000, color: CHART_COLORS.income, payload: { label: 'Ago/26', apagar: 26_299 } },
    { dataKey: 'saidas', name: 'saidas', value: -1_307_740, color: CHART_COLORS.expense, payload: { label: 'Ago/26', apagar: 26_299 } },
    { dataKey: 'saldo', name: 'saldo', value: 6_691_389, color: 'var(--app-chart-blue-1)', payload: { label: 'Ago/26', apagar: 26_299 } },
  ];

  it('titles the month in full, rows with their values, a rule before the results and the link', () => {
    const out = html(
      <MoneyTooltip
        active
        label="Ago/26"
        payload={payload}
        names={{ entradas: 'Entradas', saidas: 'Saídas', saldo: 'Saldo no fim do mês', resultado: 'Resultado' }}
        results={['resultado', 'saldo']}
        signed={['resultado']}
        extraRows={(p) => [
          { key: 'apagar', label: 'a pagar', value: Number(p?.apagar ?? 0), color: CHART_COLORS.expense, striped: true },
          { key: 'resultado', label: 'Resultado', value: 611_000 - 1_307_740, result: true },
        ]}
        link={(label) => ({ to: `/extrato?mes=${String(label)}` })}
      />,
    );
    expect(out).toContain('Agosto de 2026');
    expect(out).toContain('R$ 6.110,00');
    expect(out).toContain(`${MINUS}R$ 13.077,40`);
    expect(out).toContain('a pagar');
    expect(out).toContain(`${MINUS}R$ 6.967,40`);
    expect(out).toContain('R$ 66.913,89');
    // Results come after the plain rows, in the order asked (Resultado, then Saldo).
    expect(out.indexOf('a pagar')).toBeLessThan(out.indexOf('Resultado'));
    expect(out.indexOf('Resultado')).toBeLessThan(out.indexOf('Saldo no fim do mês'));
    expect(out).toContain('Ver lançamentos de agosto');
    expect(out).toContain('href="/extrato?mes=Ago/26"');
  });

  it('renders nothing when inactive and keeps the old Total row', () => {
    expect(html(<MoneyTooltip active={false} label="Ago/26" payload={payload} />)).toBe('');
    const out = html(<MoneyTooltip active label="05/12" payload={payload.slice(0, 2)} total />);
    expect(out).toContain('05/12');
    expect(out).toContain('Total');
    expect(out).toContain(`${MINUS}R$ 6.967,40`);
  });
});

describe('bridge', () => {
  const steps: BridgeStep[] = [
    { key: 'nov', label: 'Novembro', kind: 'base', amount: 1_325_740 },
    { key: 'sem', label: 'Sem categoria', kind: 'change', amount: 317_403, badge: 'novo' },
    { key: 'fin', label: 'Despesas financeiras', kind: 'change', amount: -2_190 },
    { key: 'same', label: '4 categorias sem mudança', kind: 'same', amount: 0 },
    { key: 'dez', label: 'Dezembro', kind: 'base', amount: 1_640_953 },
  ];

  it('runs the totals from base to base', () => {
    const { bars, min, max } = bridgeLayout(steps);
    expect(bars.map((b) => [b.from, b.to])).toEqual([
      [0, 1_325_740],
      [1_325_740, 1_643_143],
      [1_643_143, 1_640_953],
      [1_640_953, 1_640_953],
      [0, 1_640_953],
    ]);
    expect(bars.map((b) => b.strong)).toEqual([false, false, false, false, true]);
    expect(min).toBe(0);
    expect(max).toBe(1_643_143);
  });

  it('holds zero when a change goes below it', () => {
    const { min } = bridgeLayout([
      { key: 'a', label: 'A', kind: 'base', amount: 100 },
      { key: 'b', label: 'B', kind: 'change', amount: -300 },
    ]);
    expect(min).toBe(-200);
  });

  it('writes signed changes, "igual" and the badge, in ink', () => {
    const out = html(<Bridge steps={steps} ariaLabel="De novembro para dezembro" />);
    expect(out).toContain('aria-label="De novembro para dezembro"');
    expect(out).toContain('+R$ 3.174,03');
    expect(out).toContain(`${MINUS}R$ 21,90`);
    expect(out).toContain('igual');
    expect(out).toContain('novo');
    expect(out).toContain('R$ 16.409,53');
    expect(out).not.toMatch(/text-(danger|success)/);
  });
});

describe('two-sided bar', () => {
  it('scales each side on the shared max, with a floor for tiny values', () => {
    expect(deltaWidth(50, 100)).toBe(25);
    expect(deltaWidth(100, 100)).toBe(50);
    expect(deltaWidth(0.001, 100)).toBe(1.5);
    expect(deltaWidth(0, 100)).toBe(0);
    expect(deltaWidth(10, 0)).toBe(0);
  });

  it('draws a signed value on one side only', () => {
    const right = html(<DeltaBar value={40} max={80} />);
    expect(right).toContain('left:50%');
    expect(right).not.toContain('right:50%');
    const both = html(<DeltaBar left={20} right={60} max={60} />);
    expect(both).toContain('right:50%');
    expect(both).toContain('left:50%');
  });
});

describe('stack bar with value rows', () => {
  it('lists each part with its value and a % adding up to 100', () => {
    const out = html(
      <StackBar
        size="lg"
        rows
        segments={[
          { label: 'Fixas', value: 1_291_990, color: 'var(--app-chart-blue-1)' },
          { label: 'Variáveis', value: 330_963, color: 'var(--app-chart-blue-4)' },
          { label: 'Parceladas', value: 18_000, color: 'var(--app-chart-blue-6)' },
          { label: 'Não informado', value: 0, hatch: 'var(--app-chart-neutral)' },
        ]}
      />,
    );
    expect(out).toContain('Fixas');
    expect(out).toContain('R$ 12.919,90');
    expect(out).toContain('79%');
    expect(out).toContain('20%');
    expect(out).toContain('1%');
    expect(out).toContain('Não informado');
    expect(out).toContain('0%');
  });

  it('keeps the plain bar without rows', () => {
    expect(html(<StackBar segments={[{ value: 1, className: 'bg-data' }]} />)).not.toContain('<li');
  });
});
