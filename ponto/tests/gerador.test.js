import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gerarEscala, regimeParaData, REGIMES } from '../js/gerador.js';
import { expectedFor, defaultRules } from '../js/engine.js';
import { weekday, addDays } from '../js/time.js';

const semana = (abre, fecha, niveis, fechados = []) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, { aberto: !fechados.includes(w), abre, fecha, nivel: niveis[w] ?? 3 }]));
const equipe = (n) => Array.from({ length: n }, (_, i) => ({ id: `e${i + 1}`, nome: `Pessoa ${i + 1}` }));
const base = (over = {}) => ({
  inicio: '2027-01-04', semanas: 4, regime: 'auto', act8h24: false,
  funcionamento: semana('08:00', '22:00', { 0: 2, 1: 1, 2: 2, 3: 3, 4: 3, 5: 5, 6: 5 }),
  especiais: [], feriados: [], abrirFeriados: false,
  equipe: equipe(9), minimoSimultaneo: 1, pessoasPorNivel: [3, 4, 5, 6, 7],
  intervalo: 60, interjornada: 660, domingoCadaSemanas: 3, maxConsecutivos: 6, folgasConsecutivas: true, seed: 1,
  ...over,
});
const semanasDe = (inicio, n) => Array.from({ length: n }, (_, k) => Array.from({ length: 7 }, (_, d) => addDays(inicio, k * 7 + d)));

test('regime legal pela data (EC 141/2026: 42h a partir de 17/12/2026, 40h a partir de 17/12/2027)', () => {
  assert.equal(regimeParaData('2026-12-01').id, 'clt44');
  assert.equal(regimeParaData('2027-01-04').id, 'ec42');
  assert.equal(regimeParaData('2028-01-03').id, 'ec40');
  assert.equal(REGIMES.ec42.folgasSemana, 2);
  assert.equal(REGIMES.ec42.limiteSemanal, 42 * 60);
});

test('escala respeita 2 folgas, 42h, 11h entre jornadas, 6 dias seguidos e domingo a cada 3 semanas', () => {
  const r = gerarEscala(base());
  assert.equal(r.regime.id, 'ec42');
  for (const emp of base().equipe) {
    const dias = r.alocacao[emp.id];
    let seq = 0;
    let ultimoFim = null;
    let semDomingo = 0;
    for (const sem of semanasDe('2027-01-04', 4)) {
      let horas = 0;
      let folgas = 0;
      for (const d of sem) {
        const a = dias[d];
        if (a.tipo === 'T') {
          horas += a.minutos;
          seq++;
          assert.ok(seq <= 6, `${emp.id} ${d}: mais de 6 dias seguidos`);
          const ini = Date.parse(d) / 60000 + a.inicio;
          if (ultimoFim !== null) assert.ok(ini - ultimoFim >= 660, `${emp.id} ${d}: interjornada`);
          ultimoFim = Date.parse(d) / 60000 + a.fim;
        } else {
          folgas++;
          seq = 0;
        }
        if (weekday(d) === 0) semDomingo = a.tipo === 'T' ? semDomingo + 1 : 0;
        assert.ok(semDomingo < 3, `${emp.id} ${d}: 3 domingos seguidos`);
      }
      assert.ok(folgas >= 2, `${emp.id}: menos de 2 folgas`);
      assert.ok(horas <= 42 * 60, `${emp.id}: ${horas} min na semana`);
    }
  }
});

test('dias de nível 5 recebem mais pessoas que dias de nível 1', () => {
  const r = gerarEscala(base());
  const seg = r.dias['2027-01-04'];
  const sab = r.dias['2027-01-09'];
  assert.equal(seg.nivel, 1);
  assert.equal(sab.nivel, 5);
  assert.ok(sab.alocadas > seg.alocadas);
});

test('equipe insuficiente: alerta e sugestão com o quadro necessário', () => {
  const r = gerarEscala(base({ equipe: equipe(3), pessoasPorNivel: [4, 5, 6, 7, 8] }));
  assert.ok(r.alertas.some((a) => a.codigo === 'FALTA_PESSOAL'));
  assert.ok(r.quadroNecessario > 3);
  assert.ok(r.sugestoes.length > 0);
});

test('dia fechado conta como folga; restrição de não trabalhar aos domingos', () => {
  const eq = equipe(6);
  eq[0].naoDomingo = true;
  const r = gerarEscala(base({ equipe: eq, funcionamento: semana('08:00', '18:00', {}, [0]), domingoCadaSemanas: 7 }));
  for (const e of eq) {
    for (const sem of semanasDe('2027-01-04', 4)) {
      const folgas = sem.filter((d) => r.alocacao[e.id][d].tipo !== 'T');
      assert.ok(folgas.includes(sem[6]), 'domingo fechado é folga');
      assert.ok(folgas.length >= 2);
    }
  }
  const comDomingo = gerarEscala(base({ equipe: eq }));
  assert.ok(semanasDe('2027-01-04', 4).every((sem) => comDomingo.alocacao.e1[sem[6]].tipo !== 'T'));
});

test('8h24 diárias só com ACT/CCT (até 42h em 5 dias)', () => {
  const sem = gerarEscala(base());
  const com = gerarEscala(base({ act8h24: true }));
  const minutos = (r) => Object.values(r.alocacao.e1).find((a) => a.tipo === 'T').minutos;
  assert.equal(minutos(sem), 480);
  assert.equal(minutos(com), 504);
});

test('escala aplicada vira a jornada prevista na apuração', () => {
  const r = gerarEscala(base({ equipe: [{ id: 'a', nome: 'Ana' }, ...equipe(5)] }));
  const planejado = { a: r.planejado.a };
  const db = { jornadas: [], escalas: [], feriados: [], ausencias: [], regras: [{ id: 'r', ...defaultRules() }], planejado };
  const emp = { id: 'a', regraId: 'r' };
  const dia = Object.keys(r.alocacao.a).find((d) => r.alocacao.a[d].tipo === 'T');
  const folga = Object.keys(r.alocacao.a).find((d) => r.alocacao.a[d].tipo !== 'T');
  assert.equal(expectedFor(dia, emp, db).minutos, r.alocacao.a[dia].minutos);
  assert.notEqual(expectedFor(folga, emp, db).tipo, 'trabalho');
});
