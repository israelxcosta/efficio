// Leitura de espelhos de ponto (texto extraído de PDF/OCR/CSV) e arquivos AFD de REP.
import { isoDate, addDays, weekday } from './time.js';

const OCR_DIGIT = { O: '0', o: '0', D: '0', I: '1', l: '1', '|': '1', i: '1', S: '5', B: '8', Z: '2' };
const fixDigits = (s) => s.replace(/[OoDIl|iSBZ]/g, (c) => OCR_DIGIT[c]);

/** Corrige leituras típicas de OCR em horários: O8:0O -> 08:00, l2.00 -> 12:00, 13h00 -> 13:00. */
export function normalizeOcr(text) {
  return String(text || '')
    .replace(/\b(dom|seg|ter|qua|qui|sex|s[áa]b)([oO0-9])/gi, '$1 $2')
    .replace(
    /(?<![0-9A-Za-z.\/])([0-9OoIl|]{1,2})\s*[:.hH]\s*([0-9OoIl|]{2})(?![0-9A-Za-z.\/,])/g,
    (m, h, mi) => {
      const digits = (h + mi).replace(/[^0-9]/g, '').length;
      if (digits < 2) return m;
      let hh = fixDigits(h).padStart(2, '0');
      if (Number(hh) > 23 && '6789'.includes(hh[0])) hh = `0${hh[1]}`; // 0 lido como 6/8/9
      return `${hh}:${fixDigits(mi)}`;
    },
  );
}

const OCORRENCIAS = [
  [/F[EÉ]RIAS/i, 'FERIAS'],
  [/ATESTADO/i, 'ATESTADO'],
  [/FERIADO|RECESSO/i, 'FERIADO'],
  [/\bD\.?S\.?R\.?\b|DESCANSO/i, 'DSR'],
  [/FOLGA/i, 'FOLGA'],
  [/COMPENSA/i, 'COMPENSADO'],
  [/LICEN[ÇC]A/i, 'LICENCA'],
  [/AFASTAMENTO|INSS/i, 'AFASTAMENTO'],
  [/ABONO|ABONAD/i, 'ABONO'],
  [/\bFALTA\b/i, 'FALTA'],
];

const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WD_RE = /\b(dom|seg|ter|qua|qui|sex|s[áa]b)[a-zç-]*\b/i;
const WD_MAP = { dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6, 'sáb': 6 };
const PERIOD_RE = /(\d{2})\/(\d{2})\/(\d{2,4})\s*(?:a|à|até|ate|-|–|ao)\s*(\d{2})\/(\d{2})\/(\d{2,4})/i;
const fullYear = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));

function header(text) {
  const out = { funcionario: {}, periodo: null };
  const p = text.match(PERIOD_RE);
  if (p) out.periodo = { inicio: isoDate(fullYear(p[3]), +p[2], +p[1]), fim: isoDate(fullYear(p[6]), +p[5], +p[4]) };
  const nome = text.match(/\b(?:funcion[áa]rio|empregado|colaborador|nome)\b\s*[:\-]?\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'.\- ]{2,}?)(?=\s{2,}|\s+(?:CPF|PIS|MATR|CTPS|CARGO|FUN[CÇ]|ADMISS|SETOR)|\s*$)/im);
  if (nome) out.funcionario.nome = nome[1].trim();
  const cpf = text.match(/CPF\D{0,5}(\d{3}\.?\d{3}\.?\d{3}-?\d{2})\b/i) || text.match(/\b(\d{3}\.\d{3}\.\d{3}-\d{2})\b/);
  if (cpf) out.funcionario.cpf = cpf[1];
  const adm = text.match(/admiss[ãa]o\D{0,5}(\d{2})\/(\d{2})\/(\d{4})/i);
  if (adm) out.funcionario.admissao = `${adm[3]}-${adm[2]}-${adm[1]}`;
  const pis = text.match(/PIS(?:\/PASEP)?[^\d]{0,10}([\d.\-]{11,14})/i);
  if (pis) out.funcionario.pis = pis[1];
  const mat = text.match(/matr[íi]cula\s*[:\-]?\s*([\w.\-]+)/i);
  if (mat) out.funcionario.matricula = mat[1];
  if (!out.periodo) {
    const nome = text.match(/\b(janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*(?:\/|de|-)?\s*(\d{4})\b/i);
    const num = text.match(/(?:compet[êe]ncia|refer[êe]ncia|m[êe]s)\D{0,6}(\d{1,2})\s*\/\s*(\d{4})/i);
    if (num) out.mes = { month: Number(num[1]), year: Number(num[2]) };
    else if (nome) out.mes = { month: MESES.indexOf(nome[1].toLowerCase().replace('ç', 'c')) + 1, year: Number(nome[2]) };
  }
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
  const { funcionario, periodo, mes } = header(norm);
  const o = mes ? { ...opts, ...mes } : opts;
  const avisos = [];
  const items = [];
  const lines = norm.split(/\r?\n/).map((l) => l.replace(/[;,\t]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const line of lines) {
    if (PERIOD_RE.test(line) || /\b(emitido|emiss[ãa]o|impresso|gerado)\b/i.test(line)) continue;
    let rest = line;
    let d = null;
    let m;
    let y;
    const full = line.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s|$)/);
    if (full && full.index < 16) {
      [d, m, y] = [Number(full[1]), Number(full[2]), full[3]];
      rest = line.slice(full.index + full[0].length);
    } else {
      const only = line.match(/^[A-Za-z]{0,2}(\d{1,2})(?=\s)/);
      if (only) {
        d = Number(only[1]);
        rest = line.slice(only[0].length);
      }
    }
    if (d !== null && (d < 1 || d > 31 || (m && (m < 1 || m > 12)))) d = null;
    const wdm = rest.match(WD_RE);
    const wd = wdm ? WD_MAP[wdm[1].toLowerCase()] : null;
    const TIME = /(?<![\d\/:])(?<!(?:^|\s)-)([01]?\d|2[0-3]):([0-5]\d)(?![\d\/:])(\s*\((?:E|S|Ent|Sai)\))?/gi;
    let found = [...rest.matchAll(TIME)];
    if (found.some((x) => x[3])) found = found.filter((x) => x[3]); // espelhos com (E)/(S): ignora colunas de totais
    let times = found.map((x) => `${x[1].padStart(2, '0')}:${x[2]}`);
    const oc = OCORRENCIAS.find(([re]) => re.test(rest));
    if (oc && times.length < 2) times = []; // ex.: "Falta 06:00 ... -06:00" (previsto/saldo)
    if (!times.length && !oc) continue;
    // linhas sem data só entram se parecerem uma linha de marcação (≥2 horários ou ocorrência + dia da semana)
    if (d === null && times.length < 2 && !(oc && wd !== null)) continue;
    const date = d !== null ? resolveDate(d, m, y, periodo, o) : null;
    if (d !== null && !date) {
      avisos.push(`Linha sem mês/ano identificável: "${line}"`);
      continue;
    }
    if (date && periodo && (date < periodo.inicio || date > periodo.fim)) continue; // fora do período do espelho
    items.push({ date, wd, times, oc, line, inferida: false });
  }
  // infere datas ilegíveis pelo dia da semana e pelas linhas vizinhas
  const next = (from, wd, dir) => {
    let dt = addDays(from, dir);
    if (wd === null) return dt;
    for (let k = 0; k < 7 && weekday(dt) !== wd; k++) dt = addDays(dt, dir);
    return dt;
  };
  const datados = items.filter((x) => x.date).length;
  const inferir = datados / Math.max(1, items.length) < 0.6;
  const dentro = (dt) => {
    if (periodo) return dt >= periodo.inicio && dt <= periodo.fim;
    if (o.year && o.month) return dt.startsWith(`${o.year}-${String(o.month).padStart(2, '0')}`);
    return true;
  };
  for (let i = 0; i < items.length && inferir; i++) {
    if (items[i].date) continue;
    const prev = items.slice(0, i).reverse().find((x) => x.date);
    if (prev) {
      items[i].date = next(prev.date, items[i].wd, 1);
      items[i].inferida = true;
    }
  }
  for (let i = items.length - 1; i >= 0 && inferir; i--) {
    if (items[i].date) continue;
    const nxt = items.slice(i + 1).find((x) => x.date);
    if (nxt) {
      items[i].date = next(nxt.date, items[i].wd, -1);
      items[i].inferida = true;
    }
  }
  const byDate = new Map();
  for (const it of items) {
    if (it.inferida && !dentro(it.date)) it.date = null;
    if (!it.date && !inferir) continue; // linha solta (ex.: texto do expediente)
    if (!it.date) {
      avisos.push(`Não foi possível identificar o dia da linha: "${it.line}"`);
      continue;
    }
    if (it.wd !== null && !it.inferida && weekday(it.date) !== it.wd) avisos.push(`Dia da semana não confere com a data ${it.date.split('-').reverse().join('/')}: "${it.line}"`);
    const pk = pickPunches(it.times, o.maxMarcacoes);
    const cur = byDate.get(it.date);
    if (cur) {
      cur.marcacoes.push(...pk.marcacoes);
      cur.raw += ` | ${it.line}`;
      cur.confianca = 'baixa';
    } else {
      byDate.set(it.date, {
        date: it.date,
        marcacoes: pk.marcacoes,
        ocorrencia: it.oc ? it.oc[1] : null,
        raw: it.line,
        confianca: !it.inferida && pk.marcacoes.length % 2 === 0 && pk.descartados <= 1 ? 'alta' : 'baixa',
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

const DIAS_EXT = { domingo: 0, segunda: 1, 'terça': 2, terca: 2, quarta: 3, quinta: 4, sexta: 5, 'sábado': 6, sabado: 6 };

/**
 * Lê a jornada descrita no próprio espelho, ex.: "Segunda-feira de 06:00 às 14:36 e intervalo pré-assinalado de 12:30 às 13:30".
 * Retorna { dias: { [0-6]: [[ini, fim], ...] }, preAssinalado } ou null.
 */
export function parseExpediente(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const re = /(domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado)(?:-feira)?\s+(?:das?\s+|de\s+)?(\d{1,2}:\d{2})\s*(?:às|as|a|-|até)\s*(\d{1,2}:\d{2})(?:\s*(?:e|com)\s+intervalo(\s+pr[ée]-?assinalado)?\s+(?:das?\s+|de\s+)?(\d{1,2}:\d{2})\s*(?:às|as|a|-|até)\s*(\d{1,2}:\d{2}))?/gi;
  const dias = {};
  let pre = false;
  const pad = (x) => x.padStart(5, '0');
  for (const m of t.matchAll(re)) {
    const wd = DIAS_EXT[m[1].toLowerCase()];
    if (wd === undefined) continue;
    if (m[4]) pre = true;
    dias[wd] = m[5] ? [[pad(m[2]), pad(m[5])], [pad(m[6]), pad(m[3])]] : [[pad(m[2]), pad(m[3])]];
  }
  return Object.keys(dias).length ? { dias, preAssinalado: pre } : null;
}

const MESES_ARQ = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
/** Competência a partir do nome do arquivo: "ALICE_11-2026.pdf", "ponto 2026-03.jpg", "cartao_marco_2026.png". */
export function periodFromFilename(name) {
  const n = String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let m = n.match(/(?:^|[^\d])(0?[1-9]|1[0-2])[-_. /](20\d{2})(?!\d)/);
  if (m) return { month: Number(m[1]), year: Number(m[2]) };
  m = n.match(/(?:^|[^\d])(20\d{2})[-_. /](0?[1-9]|1[0-2])(?!\d)/);
  if (m) return { month: Number(m[2]), year: Number(m[1]) };
  m = n.match(/(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*[-_. /]*(20\d{2})/);
  if (m) return { month: MESES_ARQ.indexOf(m[1]) + 1, year: Number(m[2]) };
  return null;
}
