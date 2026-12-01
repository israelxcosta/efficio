import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMonth, defaultRules } from '../js/engine.js';
import { analyzeMonth } from '../js/analysis.js';
import { mergeNightShifts } from '../js/parser.js';

const P = [['08:00', '12:00'], ['13:00', '17:48']];
const db = (ponto) => ({
  jornadas: [{ id: 'j', divisor: 220, dias: { 0: { folga: true, dsr: true }, 1: { periodos: P }, 2: { periodos: P }, 3: { periodos: P }, 4: { periodos: P }, 5: { periodos: P }, 6: { folga: true } } }],
  escalas: [], feriados: [], ausencias: [], regras: [{ id: 'r', ...defaultRules() }], ponto: { a: ponto },
});
const emp = { id: 'a', nome: 'Ana', jornadaId: 'j', regraId: 'r', salario: 2200 };

test('analyzeMonth: 7 dias seguidos sem folga, intervalo suprimido e HE habitual', () => {
  const ponto = {};
  for (let d = 2; d <= 8; d++) ponto[`2026-03-0${d}`] = { marcacoes: ['08:00', '12:00', '12:30', '19:30'] };
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: db(ponto), ate: '2026-03-08' });
  const a = analyzeMonth(m);
  const codes = a.alertas.map((x) => x.codigo);
  assert.ok(codes.includes('DSR_SETIMO_DIA'));
  assert.ok(codes.includes('INTRA_SUPRIMIDO'));
  assert.ok(a.sugestoes.length > 0);
});

test('analyzeMonth: registro britânico (Súm. 338 III)', () => {
  const ponto = {};
  for (let d = 2; d <= 20; d++) {
    const iso = `2026-03-${String(d).padStart(2, '0')}`;
    if (![0, 6].includes(new Date(iso + 'T12:00Z').getUTCDay())) ponto[iso] = { marcacoes: ['08:00', '12:00', '13:00', '17:48'] };
  }
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: db(ponto), ate: '2026-03-20' });
  assert.ok(analyzeMonth(m).alertas.some((x) => x.codigo === 'PONTO_BRITANICO'));
});

test('mergeNightShifts junta a saída da madrugada à jornada do dia anterior', () => {
  const r = mergeNightShifts({ '2026-03-02': ['22:00'], '2026-03-03': ['06:00', '22:01'], '2026-03-04': ['05:58'] });
  assert.deepEqual(r, { '2026-03-02': ['22:00', '06:00'], '2026-03-03': ['22:01', '05:58'] });
});

test('três domingos seguidos trabalhados, contando o mês anterior (Lei 10.101/2000 art. 6º)', () => {
  const ponto = {
    '2026-02-22': { marcacoes: ['08:00', '12:00'] },
    '2026-03-01': { marcacoes: ['08:00', '12:00'] },
    '2026-03-08': { marcacoes: ['08:00', '12:00'] },
  };
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: db(ponto), ate: '2026-03-10' });
  assert.ok(analyzeMonth(m).alertas.some((x) => x.codigo === 'SEM_DOMINGO'));
});
