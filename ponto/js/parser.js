// Leitura de espelhos de ponto (texto extraído de PDF/OCR/CSV) e arquivos AFD de REP.
import { isoDate } from './time.js';

const OCR_DIGIT = { O: '0', o: '0', D: '0', I: '1', l: '1', '|': '1', i: '1', S: '5', B: '8', Z: '2' };
const fixDigits = (s) => s.replace(/[OoDIl|iSBZ]/g, (c) => OCR_DIGIT[c]);

/** Corrige leituras típicas de OCR em horários: O8:0O -> 08:00, l2.00 -> 12:00, 13h00 -> 13:00. */
export function normalizeOcr(text) {
  return String(text || '').replace(
    /(?<![0-9A-Za-z.\/])([0-9OoIl|]{1,2})\s*[:.hH]\s*([0-9OoIl|]{2})(?![0-9A-Za-z.\/,])/g,
    (m, h, mi) => {
      const digits = (h + mi).replace(/[^0-9]/g, '').length;
      if (digits < 2) return m;
      return `${fixDigits(h).padStart(2, '0')}:${fixDigits(mi)}`;
    },
  );
}

const OCORRENCIAS = [
  [/F[EÉ]RIAS/i, 'FERIAS'],
  [/ATESTADO/i, 'ATESTADO'],
  [/FERIADO/i, 'FERIADO'],
  [/\bD\.?S\.?R\.?\b|DESCANSO/i, 'DSR'],
  [/FOLGA/i, 'FOLGA'],
  [/COMPENSA/i, 'COMPENSADO'],
  [/LICEN[ÇC]A/i, 'LICENCA'],
  [/AFASTAMENTO|INSS/i, 'AFASTAMENTO'],
  [/ABONO|ABONAD/i, 'ABONO'],
  [/\bFALTA\b/i, 'FALTA'],
];

const PERIOD_RE = /(\d{2})\/(\d{2})\/(\d{2,4})\s*(?:a|à|até|ate|-|–|ao)\s*(\d{2})\/(\d{2})\/(\d{2,4})/i;
const fullYear = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));

function header(text) {
  const out = { funcionario: {}, periodo: null };
  const p = text.match(PERIOD_RE);
  if (p) out.periodo = { inicio: isoDate(fullYear(p[3]), +p[2], +p[1]), fim: isoDate(fullYear(p[6]), +p[5], +p[4]) };
  const nome = text.match(/(?:funcion[áa]rio|empregado|colaborador|nome)\s*[:\-]?\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'.\- ]{2,}?)(?=\s{2,}|\s+(?:CPF|PIS|MATR|CTPS|CARGO|FUN[CÇ]|ADMISS|SETOR)|\s*$)/im);
  if (nome) out.funcionario.nome = nome[1].trim();
  const cpf = text.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/);
  if (cpf) out.funcionario.cpf = cpf[0];
  const pis = text.match(/PIS(?:\/PASEP)?[^\d]{0,10}([\d.\-]{11,14})/i);
  if (pis) out.funcionario.pis = pis[1];
  const mat = text.match(/matr[íi]cula\s*[:\-]?\s*([\w.\-]+)/i);
  if (mat) out.funcionario.matricula = mat[1];
  return out;
}

function resolveDate(d, m, y, periodo, opts) {
  if (m && y) return isoDate(fullYear(y), m, d);
  if (periodo) {
    const [py1, pm1] = periodo.inicio.split('-').map(Number);
    const [py2, pm2] = periodo.fim.split('-').map(Number);
    const cands = m
      ? [isoDate(py1, m, d), isoDate(py2, m, d)]
      : [isoDate(py1, pm1, d), isoDate(py2, pm2, d)];
    const ok = cands.find((c) => c >= periodo.inicio && c <= periodo.fim);
    if (ok) return ok;
  }
  const year = opts.year || new Date().getFullYear();
  const month = m || opts.month;
  if (!month) return null;
  return isoDate(year, month, d);
}

function pickPunches(times, max) {
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const out = [];
  let prev = null;
  let first = null;
  let offset = 0;
  for (const t of times) {
    let v = toMin(t) + offset;
    if (prev !== null && v <= prev) {
      const wrapped = v + 1440;
      if (!offset && prev % 1440 >= 18 * 60 && wrapped - first <= 18 * 60) {
        offset = 1440;
        v = wrapped;
      } else break;
    }
    if (first === null) first = v;
    out.push(t);
    prev = v;
  }
  let sel = out;
  if (sel.length % 2 === 1 && sel.length >= 5) sel = sel.slice(0, -1);
  if (max) sel = sel.slice(0, max);
  return { marcacoes: sel, descartados: times.length - sel.length, monotono: out.length === times.length };
}

/**
 * Interpreta texto de espelho de ponto. Retorna { funcionario, periodo, registros[], avisos[] }.
 * opts: { year, month, maxMarcacoes }
 */
export function parseTimesheetText(text, opts = {}) {
  const norm = normalizeOcr(text);
  const { funcionario, periodo } = header(norm);
  const avisos = [];
  const byDate = new Map();
  const lines = norm.split(/\r?\n/).map((l) => l.replace(/[;,\t]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const line of lines) {
    if (PERIOD_RE.test(line)) continue;
    let rest = line;
    let d;
    let m;
    let y;
    const full = line.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s|$)/);
    if (full && full.index < 16) {
      [d, m, y] = [Number(full[1]), Number(full[2]), full[3]];
      rest = line.slice(full.index + full[0].length);
    } else {
      const only = line.match(/^(\d{1,2})(?=\s)/);
      if (!only) continue;
      d = Number(only[1]);
      rest = line.slice(only[0].length);
    }
    if (d < 1 || d > 31 || (m && (m < 1 || m > 12))) continue;
    const times = [...rest.matchAll(/(?<![\d\/:])([01]?\d|2[0-3]):([0-5]\d)(?![\d\/:])/g)].map((x) => `${x[1].padStart(2, '0')}:${x[2]}`);
    const oc = OCORRENCIAS.find(([re]) => re.test(rest));
    if (!times.length && !oc) continue;
    const date = resolveDate(d, m, y, periodo, opts);
    if (!date) {
      avisos.push(`Linha sem mês/ano identificável: "${line}"`);
      continue;
    }
    const pk = pickPunches(times, opts.maxMarcacoes);
    const cur = byDate.get(date);
    if (cur) {
      cur.marcacoes.push(...pk.marcacoes);
      cur.raw += ` | ${line}`;
    } else {
      byDate.set(date, {
        date,
        marcacoes: pk.marcacoes,
        ocorrencia: oc ? oc[1] : null,
        raw: line,
        confianca: pk.marcacoes.length % 2 === 0 && pk.descartados <= 1 ? 'alta' : 'baixa',
      });
    }
  }
  const registros = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!registros.length) avisos.push('Nenhuma linha de marcação reconhecida. Confira o texto extraído ou informe mês/ano.');
  return { funcionario, periodo, registros, avisos };
}

/** AFD (Portaria MTP 671/2021 e Portaria 1510/2009): retorna { [cpfOuPis]: { [data]: ['HH:MM', ...] } }. */
export function parseAFD(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.length < 34 || !/^\d{9}[37]/.test(line)) continue;
    const rest = line.slice(10);
    let date;
    let time;
    let id;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rest)) {
      date = rest.slice(0, 10);
      time = rest.slice(11, 16);
      id = rest.slice(24, 36).trim();
    } else if (/^\d{24}/.test(rest)) {
      date = `${rest.slice(4, 8)}-${rest.slice(2, 4)}-${rest.slice(0, 2)}`;
      time = `${rest.slice(8, 10)}:${rest.slice(10, 12)}`;
      id = rest.slice(12, 24);
    } else continue;
    out[id] ??= {};
    (out[id][date] ??= []).push(time);
  }
  for (const id of Object.keys(out)) for (const d of Object.keys(out[id])) out[id][d].sort();
  return out;
}

/**
 * Jornadas noturnas registradas no AFD ficam divididas entre dois dias. Se um dia termina com marcação
 * ímpar e o seguinte começa de madrugada, move a primeira marcação do dia seguinte para o anterior.
 */
export function mergeNightShifts(byDate, limite = '12:00') {
  const dates = Object.keys(byDate).sort();
  const out = {};
  for (const d of dates) out[d] = [...byDate[d]];
  for (let i = 0; i < dates.length - 1; i++) {
    const cur = out[dates[i]];
    const next = out[dates[i + 1]];
    const consecutive = new Date(dates[i + 1]) - new Date(dates[i]) === 86400000;
    if (consecutive && cur.length % 2 === 1 && next.length && next[0] <= limite && cur[cur.length - 1] > next[0]) {
      cur.push(next.shift());
    }
  }
  for (const d of Object.keys(out)) if (!out[d].length) delete out[d];
  return out;
}
