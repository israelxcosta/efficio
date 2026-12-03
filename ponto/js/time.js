// Utilitários de hora e data (sem dependências; datas no formato ISO AAAA-MM-DD).

/** "08:30", "8h30", "0830", "8:30:00" -> minutos desde 00:00. Retorna null se inválido. */
export function parseHM(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})\s*[:h.]\s*(\d{2})(?::\d{2})?$/);
  if (!m) m = s.match(/^(\d{2})(\d{2})$/); // 0800
  if (!m) m = s.match(/^(\d)(\d{2})$/); // 800 → 08:00 (zero à esquerda)
  if (!m) m = s.match(/^(\d{1,2})()$/); // 8 → 08:00
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2] || 0);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/** minutos -> "HH:MM" (relógio, módulo 24h). */
export function fmtHM(min) {
  if (min === null || min === undefined || Number.isNaN(min)) return '';
  const t = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** minutos -> duração "H:MM" com sinal. */
export function fmtDur(min) {
  const r = Math.round(min || 0);
  const sign = r < 0 ? '-' : '';
  const a = Math.abs(r);
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

/** minutos -> horas decimais (2 casas). */
export const toHours = (min) => Math.round(((min || 0) / 60) * 100) / 100;

const toUTC = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);

export const isoDate = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export const weekday = (iso) => new Date(toUTC(iso)).getUTCDay();
export const addDays = (iso, n) => fromUTC(toUTC(iso) + n * 86400000);
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
export const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
export const todayISO = () => {
  const d = new Date();
  return isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

/** Lista de datas ISO do mês (month 1-12). */
export function monthDays(year, month) {
  const n = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => isoDate(year, month, i + 1));
}

export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
