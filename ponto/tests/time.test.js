import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHM, fmtHM, fmtDur, weekday, addDays, daysBetween, monthDays, isoDate } from '../js/time.js';
import { easter, nationalHolidays } from '../js/holidays.js';

test('parseHM / fmtHM', () => {
  assert.equal(parseHM('08:30'), 510);
  assert.equal(parseHM('8h05'), 485);
  assert.equal(parseHM('0730'), 450);
  assert.equal(parseHM(''), null);
  assert.equal(parseHM('25:00'), null);
  assert.equal(fmtHM(510), '08:30');
  assert.equal(fmtHM(1500), '01:00');
});

test('fmtDur arredonda e mostra sinal', () => {
  assert.equal(fmtDur(0), '0:00');
  assert.equal(fmtDur(125), '2:05');
  assert.equal(fmtDur(-30), '-0:30');
  assert.equal(fmtDur(59.6), '1:00');
});

test('datas', () => {
  assert.equal(weekday('2026-03-01'), 0); // domingo
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(daysBetween('2026-01-01', '2026-01-31'), 30);
  assert.equal(daysBetween('2026-01-10', '2026-01-01'), -9);
  assert.equal(monthDays(2026, 2).length, 28);
  assert.equal(monthDays(2024, 2).length, 29);
  assert.equal(isoDate(2026, 3, 5), '2026-03-05');
});

test('Páscoa e feriados nacionais', () => {
  assert.equal(easter(2026), '2026-04-05');
  assert.equal(easter(2025), '2025-04-20');
  const h = nationalHolidays(2026);
  const by = Object.fromEntries(h.map((x) => [x.data, x]));
  assert.equal(by['2026-04-03'].abrangencia, 'municipal');
  assert.equal(by['2026-11-20'].nome, 'Dia Nacional de Zumbi e da Consciência Negra');
  assert.equal(by['2026-02-17'].abrangencia, 'facultativo'); // Carnaval
  assert.equal(by['2026-06-04'].abrangencia, 'facultativo'); // Corpus Christi
  assert.equal(by['2026-12-25'].abrangencia, 'nacional');
});

test('digitação estilo planilha: 3 dígitos ganham zero à esquerda; 1–2 dígitos são horas', () => {
  assert.equal(parseHM('745'), 7 * 60 + 45);
  assert.equal(parseHM('800'), 480);
  assert.equal(parseHM('1330'), 13 * 60 + 30);
  assert.equal(parseHM('8'), 480);
  assert.equal(parseHM('17'), 17 * 60);
  assert.equal(parseHM('960'), null); // minutos inválidos
  assert.equal(parseHM('24'), null);
});
