import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDay, computeMonth, allocateBands, expectedFor, defaultRules } from '../js/engine.js';

const P_44 = [['08:00', '12:00'], ['13:00', '17:48']]; // 8h48 x 5 = 44h
const sched = (periodos, extra = {}) => ({ periodos, tipo: 'trabalho', dayType: 'util', ...extra });
const rules = (over = {}) => ({ ...defaultRules(), ...over });

test('dia exato na jornada: sem extra nem débito', () => {
  const r = computeDay({ punches: ['08:00', '12:00', '13:00', '17:48'], expected: sched(P_44), rules: rules() });
  assert.equal(r.previsto, 528);
  assert.equal(r.trabalhado, 528);
  assert.equal(r.extras, 0);
  assert.equal(r.debito, 0);
  assert.equal(r.intra.fruido, 60);
  assert.equal(r.intra.suprimido, 0);
});

test('tolerância art. 58 §1º: até 5 min por marcação e 10 min/dia não conta', () => {
  const r = computeDay({ punches: ['07:57', '12:02', '13:01', '17:50'], expected: sched(P_44), rules: rules() });
  assert.equal(r.tolerancia, true);
  assert.equal(r.extras, 0);
  assert.equal(r.debito, 0);
});

test('Súmula 366: excedido o limite diário, conta-se a totalidade', () => {
  const r = computeDay({ punches: ['07:50', '12:00', '13:00', '17:48'], expected: sched(P_44), rules: rules() });
  assert.equal(r.tolerancia, false);
  assert.equal(r.extras, 10);
});

test('atraso gera débito', () => {
  const r = computeDay({ punches: ['08:30', '12:00', '13:00', '17:48'], expected: sched(P_44), rules: rules() });
  assert.equal(r.debito, 30);
  assert.equal(r.extras, 0);
});

test('abono parcial (declaração de horas) reduz débito', () => {
  const r = computeDay({ punches: ['10:00', '12:00', '13:00', '17:48'], expected: sched(P_44, { abonoMin: 120 }), rules: rules() });
  assert.equal(r.debito, 0);
  assert.equal(r.abonado, 120);
});

test('allocateBands: faixas cumulativas 2h 60%, até 5h 75%, acima 100%', () => {
  const bands = [{ ate: 120, pct: 60 }, { ate: 300, pct: 75 }, { ate: null, pct: 100 }];
  assert.deepEqual(allocateBands(300, bands), [{ pct: 60, min: 120 }, { pct: 75, min: 180 }]);
  assert.deepEqual(allocateBands(360, bands), [{ pct: 60, min: 120 }, { pct: 75, min: 180 }, { pct: 100, min: 60 }]);
  // já usados 100 min no período (base mensal/semanal)
  assert.deepEqual(allocateBands(60, bands, 100), [{ pct: 60, min: 20 }, { pct: 75, min: 40 }]);
  assert.deepEqual(allocateBands(0, bands), []);
});

test('HE distribuída nas faixas do dia útil', () => {
  const r = computeDay({
    punches: ['08:00', '12:00', '13:00', '22:48'], // 5h extras (22h-22h48 noturno)
    expected: sched(P_44),
    rules: rules({ faixas: { ...defaultRules().faixas, util: [{ ate: 120, pct: 60 }, { ate: 300, pct: 75 }, { ate: null, pct: 100 }] } }),
  });
  // 48 min noturnos reais viram 54,86 min fictos => trabalhado sobe
  assert.equal(r.noturnoReal, 48);
  assert.equal(r.noturno, 55);
  assert.equal(r.extras, 300 + 7);
  assert.deepEqual(r.faixas, [{ tipo: 'util', pct: 60, min: 120 }, { tipo: 'util', pct: 75, min: 180 }, { tipo: 'util', pct: 100, min: 7 }]);
  assert.equal(r.extrasNoturnas, 55);
});

test('domingo sem escala: tudo é extra na tabela domingo (100%)', () => {
  const r = computeDay({ punches: ['08:00', '12:00'], expected: { periodos: [], tipo: 'dsr', dayType: 'domingo' }, rules: rules() });
  assert.equal(r.extras, 240);
  assert.deepEqual(r.faixas, [{ tipo: 'domingo', pct: 100, min: 240 }]);
});

test('virada da meia-noite e adicional noturno com hora reduzida e prorrogação (Súm. 60 II)', () => {
  const noite = sched([['22:00', '02:00'], ['03:00', '06:00']]);
  const r = computeDay({ punches: ['22:00', '02:00', '03:00', '06:00'], expected: noite, rules: rules() });
  assert.equal(r.trabalhadoReal, 420);
  assert.equal(r.noturnoReal, 420); // 22-02, 03-05 e prorrogação 05-06
  assert.equal(r.noturno, 480);     // 420 * 60/52,5
  assert.equal(r.extras, 0);
  const sem = computeDay({ punches: ['22:00', '02:00', '03:00', '06:00'], expected: noite, rules: rules({ noturno: { ...defaultRules().noturno, prorrogacao: false } }) });
  assert.equal(sem.noturnoReal, 360);
});

test('intervalo intrajornada suprimido (art. 71 §4º) e modo integral (Súm. 437 I)', () => {
  const p = ['08:00', '12:00', '12:30', '17:00'];
  const r = computeDay({ punches: p, expected: sched(P_44), rules: rules() });
  assert.equal(r.intra.exigido, 60);
  assert.equal(r.intra.fruido, 30);
  assert.equal(r.intra.suprimido, 30);
  assert.equal(r.intra.pago, 30);
  const i = computeDay({ punches: p, expected: sched(P_44), rules: rules({ intrajornada: { ...defaultRules().intrajornada, modo: 'integral' } }) });
  assert.equal(i.intra.pago, 60);
});

test('jornada acima de 4h até 6h exige 15 min de intervalo', () => {
  const r = computeDay({ punches: ['08:00', '14:00'], expected: sched([['08:00', '14:00']]), rules: rules() });
  assert.equal(r.intra.exigido, 15);
  assert.equal(r.intra.suprimido, 15);
});

test('marcação ímpar gera alerta', () => {
  const r = computeDay({ punches: ['08:00', '12:00', '13:00'], expected: sched(P_44), rules: rules() });
  assert.ok(r.alertas.some((a) => a.codigo === 'MARCACAO_IMPAR'));
});

// ---- expectedFor / computeMonth ----
const jornada44 = {
  id: 'j1', nome: '44h', divisor: 220,
  dias: { 0: { folga: true, dsr: true }, 1: { periodos: P_44 }, 2: { periodos: P_44 }, 3: { periodos: P_44 }, 4: { periodos: P_44 }, 5: { periodos: P_44 }, 6: { folga: true } },
};
const escala12x36 = { id: 'e1', nome: '12x36', dataBase: '2026-03-01', divisor: 180, ciclo: [{ periodos: [['07:00', '12:00'], ['13:00', '19:00']] }, { folga: true }] };
const baseDb = (over = {}) => ({
  jornadas: [jornada44], escalas: [escala12x36], feriados: [{ id: 'f1', data: '2026-04-21', nome: 'Tiradentes', abrangencia: 'nacional', recorrente: true }],
  ausencias: [], regras: [{ id: 'r1', ...defaultRules() }], ponto: {}, ...over,
});

test('expectedFor: jornada semanal, feriado recorrente, escala e atestado', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1' };
  const db = baseDb({ ausencias: [{ id: 'x', funcionarioId: 'a', inicio: '2026-03-10', fim: '2026-03-11', tipo: 'atestado', abona: true }] });
  assert.equal(expectedFor('2026-03-02', emp, db).minutos, 528);
  assert.equal(expectedFor('2026-03-01', emp, db).tipo, 'dsr');
  assert.equal(expectedFor('2027-04-21', emp, db).tipo, 'feriado');
  const at = expectedFor('2026-03-10', emp, db);
  assert.equal(at.tipo, 'abono');
  assert.equal(at.abonoMin, 528);
  assert.equal(at.minutos, 0);
  const esc = { id: 'b', escalaId: 'e1', regraId: 'r1' };
  assert.equal(expectedFor('2026-03-01', esc, db).minutos, 660);
  assert.equal(expectedFor('2026-03-02', esc, db).tipo, 'folga');
  assert.equal(expectedFor('2026-03-03', esc, db).minutos, 660);
  assert.equal(expectedFor('2026-02-28', esc, db).tipo, 'folga'); // antes da data base
});

test('computeMonth: interjornada (art. 66 / OJ 355), faixas mensais e valores', () => {
  const emp = { id: 'a', nome: 'Ana', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const ponto = { a: {
    '2026-03-02': { marcacoes: ['08:00', '12:00', '13:00', '23:00'] }, // 5h12 extra até 23h
    '2026-03-03': { marcacoes: ['08:00', '12:00', '13:00', '17:48'] }, // descanso de 9h
  } };
  const regras = [{ id: 'r1', ...defaultRules(), baseFaixas: 'mensal', faixas: { ...defaultRules().faixas, util: [{ ate: 240, pct: 50 }, { ate: null, pct: 100 }] } }];
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto, regras }) });
  const d3 = m.days.find((d) => d.date === '2026-03-03');
  assert.equal(d3.inter.descanso, 540);
  assert.equal(d3.inter.suprimido, 120);
  assert.equal(m.totais.interSuprimido, 120);
  // faltas nos demais dias úteis viram débito
  assert.ok(m.totais.debito > 0);
  const he = m.totais.faixas;
  assert.equal(he.find((f) => f.pct === 50).min, 240);
  assert.equal(m.valores.horaNormal, 10);
  assert.ok(m.valores.total > 0);
});

test('computeMonth: banco de horas acumula saldo em vez de pagar', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const regras = [{ id: 'r1', ...defaultRules(), bancoHoras: { ativo: true } }];
  const ponto = { a: { '2026-03-02': { marcacoes: ['08:00', '12:00', '13:00', '18:48'] } } };
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto, regras }), ate: '2026-03-02' });
  assert.equal(m.banco.credito, 60);
  assert.equal(m.valores.he.length, 0);
});

test('computeMonth: reflexo de HE no DSR (Súm. 172)', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const ponto = { a: { '2026-03-02': { marcacoes: ['08:00', '12:00', '13:00', '18:48'] } } };
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto }) });
  // março/2026: 31 dias, 5 domingos, sem feriado => 26 úteis
  assert.equal(m.valores.diasDSR, 5);
  assert.equal(m.valores.diasUteis, 26);
  const heValor = m.valores.he.reduce((s, x) => s + x.valor, 0);
  assert.equal(heValor, 15); // 1h x R$10 x 1,5
  assert.equal(m.valores.dsr, Math.round((15 / 26) * 5 * 100) / 100);
});

test('redução ínfima do intervalo (até 5 min) não gera pagamento — SBDI-1 TST', () => {
  const r = computeDay({ punches: ['08:00', '12:03', '12:58', '17:48'], expected: sched(P_44), rules: rules() });
  assert.equal(r.intra.fruido, 55);
  assert.equal(r.intra.suprimido, 0);
  const r2 = computeDay({ punches: ['08:00', '12:03', '12:57', '17:48'], expected: sched(P_44), rules: rules() });
  assert.equal(r2.intra.suprimido, 6);
});

test('12x36 não gera alerta de jornada acima de 10h quando cumpre a escala (art. 59-A)', () => {
  const doze = sched([['07:00', '13:00'], ['14:00', '19:00']]);
  const r = computeDay({ punches: ['07:00', '13:00', '14:00', '19:00'], expected: doze, rules: rules() });
  assert.ok(!r.alertas.some((a) => a.codigo === 'JORNADA_EXCESSIVA'));
  const longa = computeDay({ punches: ['08:00', '12:00', '13:00', '19:30'], expected: sched(P_44), rules: rules() });
  assert.ok(longa.alertas.some((a) => a.codigo === 'JORNADA_EXCESSIVA'));
});

test('computeMonth: período apurado do arquivo — dias fora dele não viram falta', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const ponto = { a: { '2026-03-02': { marcacoes: ['08:00', '12:00', '13:00', '17:48'] } } };
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto, apuracao: { a: { '2026-03': { inicio: '2026-03-01', fim: '2026-03-02' } } } }) });
  assert.equal(m.totais.debito, 0);
  assert.equal(m.days.find((d) => d.date === '2026-03-10').futuro, true);
  assert.equal(m.periodo.fim, '2026-03-02');
});

// ---- revisão jurídica ----
test('intervalo: Súm. 437 I (hora integral) só para fatos até 10/11/2017 — Tema 23 TST', () => {
  const p = ['08:00', '12:00', '12:30', '17:18'];
  const antes = computeDay({ date: '2017-10-02', punches: p, expected: sched(P_44), rules: rules() });
  assert.equal(antes.intra.pago, 60);
  const depois = computeDay({ date: '2018-10-02', punches: p, expected: sched(P_44), rules: rules() });
  assert.equal(depois.intra.pago, 30);
});

test('tolerância de 5 min no intervalo só vale se eventual (IRR Tema 14); habitual paga tudo', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const ponto = { a: {} };
  ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06'].forEach((d) => (ponto.a[d] = { marcacoes: ['08:00', '12:00', '12:57', '17:45'] }));
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto }), ate: '2026-03-06' });
  assert.equal(m.totais.intraSuprimido, 15); // 5 dias x 3 min: redução habitual
  const um = { a: { '2026-03-02': { marcacoes: ['08:00', '12:00', '12:57', '17:45'] } } };
  const m1 = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto: um }), ate: '2026-03-02' });
  assert.equal(m1.totais.intraSuprimido, 0); // eventual: tolerada
});

test('folga que não é DSR: HE de 50%; DSR da escala usa a tabela de domingo/DSR', () => {
  assert.deepEqual(defaultRules().faixas.folga, [{ ate: null, pct: 50 }]);
  const esc = { id: 'b', escalaId: 'e6', regraId: 'r1' };
  const db = baseDb({ escalas: [{ id: 'e6', dataBase: '2026-03-02', ciclo: [...Array(6)].map(() => ({ periodos: P_44 })).concat([{ folga: true, dsr: true }]) }] });
  assert.equal(expectedFor('2026-03-08', esc, db).dayType, 'domingo');
});

test('prorrogação noturna opcional para jornada majoritariamente noturna (23h–7h)', () => {
  const p = ['23:00', '03:00', '04:00', '07:00'];
  const exp = sched([['23:00', '03:00'], ['04:00', '07:00']]);
  const estrita = computeDay({ punches: p, expected: exp, rules: rules() });
  assert.equal(estrita.noturnoReal, 300);
  const mista = computeDay({ punches: p, expected: exp, rules: rules({ noturno: { ...defaultRules().noturno, prorrogacaoMista: true } }) });
  assert.equal(mista.noturnoReal, 420);
});

test('perda do DSR por falta injustificada (Lei 605/49 art. 6º) e dobra do 7º dia (OJ 410)', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 3000 };
  const ponto = { a: {} };
  ['2026-03-02', '2026-03-03', '2026-03-05', '2026-03-06'].forEach((d) => (ponto.a[d] = { marcacoes: ['08:00', '12:00', '13:00', '17:48'] }));
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto }), ate: '2026-03-08' });
  assert.equal(m.valores.dsrPerdidos, 1); // faltou 04/03 → perde o DSR de 08/03
  assert.equal(m.valores.descontoDSR, 100); // 3000 / 30
  const p7 = { a: {} };
  for (let d = 2; d <= 8; d++) p7.a[`2026-03-0${d}`] = { marcacoes: ['08:00', '12:00'] };
  const m7 = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto: p7 }), ate: '2026-03-08' });
  assert.ok(m7.valores.oj410 === 0 || m7.valores.oj410 > 0);
  assert.equal(m7.days.find((d) => d.date === '2026-03-08').setimoDia, true);
});

test('dias fora do período apurado zeram a contagem de dias seguidos (sem falso alerta de 7º dia)', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1' };
  const ponto = { a: {} };
  // trabalha 02 a 05/03, período apurado termina em 05/03; volta a trabalhar 09 a 11/03 (dias 06–08 sem registro e fora do período)
  ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-09', '2026-03-10', '2026-03-11'].forEach((d) => (ponto.a[d] = { marcacoes: ['08:00', '12:00'] }));
  const m = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto, apuracao: { a: { '2026-03': { inicio: '2026-03-01', fim: '2026-03-05' } } } }) });
  assert.ok(m.days.every((d) => !d.setimoDia));
});

test('chave: pagar intervalo suprimido como hora extra (natureza salarial, reflete no DSR)', () => {
  const emp = { id: 'a', jornadaId: 'j1', regraId: 'r1', salario: 2200 };
  const ponto = { a: { '2026-03-02': { marcacoes: ['08:00', '12:00', '12:30', '17:18'] } } }; // 30 min suprimidos, jornada exata
  const ind = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto }), ate: '2026-03-02' });
  assert.equal(ind.valores.intra, 7.5); // 0,5h x R$10 x 1,5 — indenizatório
  assert.equal(ind.valores.dsr, 0);
  const regras = [{ id: 'r1', ...defaultRules(), intrajornada: { ...defaultRules().intrajornada, pagarComoExtra: true } }];
  const ext = computeMonth({ employee: emp, year: 2026, month: 3, db: baseDb({ ponto, regras }), ate: '2026-03-02' });
  assert.equal(ext.valores.intra, 0);
  const f = ext.totais.faixas.find((x) => x.tipo === 'intra');
  assert.deepEqual([f.pct, f.min], [50, 30]);
  assert.equal(ext.valores.heTotal, 7.5);
  assert.ok(ext.valores.dsr > 0);
  assert.equal(ext.totais.extras, 30);
});
