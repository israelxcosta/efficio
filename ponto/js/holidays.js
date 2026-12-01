// Feriados nacionais (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023) e pontos facultativos móveis.
import { addDays, isoDate } from './time.js';

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return isoDate(year, month, day);
}

export function nationalHolidays(year) {
  const p = easter(year);
  const fixed = [
    ['01-01', 'Confraternização Universal'],
    ['04-21', 'Tiradentes'],
    ['05-01', 'Dia do Trabalho'],
    ['09-07', 'Independência do Brasil'],
    ['10-12', 'Nossa Senhora Aparecida'],
    ['11-02', 'Finados'],
    ['11-15', 'Proclamação da República'],
    ['11-20', 'Dia Nacional de Zumbi e da Consciência Negra'],
    ['12-25', 'Natal'],
  ].map(([md, nome]) => ({ data: `${year}-${md}`, nome, abrangencia: 'nacional' }));
  const moveis = [
    { data: addDays(p, -48), nome: 'Carnaval (segunda-feira)', abrangencia: 'facultativo' },
    { data: addDays(p, -47), nome: 'Carnaval (terça-feira)', abrangencia: 'facultativo' },
    { data: addDays(p, -46), nome: 'Quarta-feira de Cinzas (até 14h)', abrangencia: 'facultativo' },
    { data: addDays(p, -2), nome: 'Sexta-feira Santa (feriado religioso municipal — Lei 9.093/95)', abrangencia: 'municipal' },
    { data: addDays(p, 60), nome: 'Corpus Christi', abrangencia: 'facultativo' },
  ];
  return [...fixed, ...moveis].sort((a, b) => a.data.localeCompare(b.data));
}
