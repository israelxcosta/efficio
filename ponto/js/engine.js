// Motor de apuração de jornada — funções puras, sem DOM.
// Base legal: CF art. 7º XIII/XVI; CLT arts. 58 §1º, 59, 64, 66, 67, 71, 73; Lei 605/49;
// Súmulas TST 60, 110, 146, 172, 366, 437, 444; OJs SDI-1 97, 355, 388.
import { parseHM, weekday, addDays, daysBetween, monthDays, todayISO } from './time.js';

export const DAY_TYPES = {
  util: 'Dia útil',
  sabado: 'Sábado',
  domingo: 'Domingo / DSR',
  feriado: 'Feriado',
  folga: 'Folga (escala)',
};

export function defaultRules() {
  return {
    nome: 'Padrão CLT',
    toleranciaMarcacao: 5, // art. 58 §1º
    toleranciaDiaria: 10,
    baseFaixas: 'diaria', // diaria | semanal | mensal
    faixas: {
      util: [{ ate: null, pct: 50 }],
      sabado: [{ ate: null, pct: 50 }],
      domingo: [{ ate: null, pct: 100 }],
      feriado: [{ ate: null, pct: 100 }],
      folga: [{ ate: null, pct: 50 }], // folga que não é DSR: HE comum (o dobro da Súm. 146 vale para DSR e feriado)
    },
    noturno: { inicio: '22:00', fim: '05:00', pct: 20, horaReduzida: true, prorrogacao: true, prorrogacaoMista: false },
    // modo 'auto': hora integral (Súm. 437 I) só para fatos até 10/11/2017; depois, só o suprimido (art. 71 §4º) — Tema 23 TST
    intrajornada: { minimoAcima6h: 60, minimoAte6h: 15, pct: 50, modo: 'auto', maximo: 120, preAssinalado: false, tolerancia: 5, eventualMaxDias: 4, pausaMinima: 0, usarHoraFicta: false, pagarComoExtra: false },
    interjornada: { minimo: 660, pct: 50, sumula110: true, reflexoDSR: true },
    bancoHoras: { ativo: false, prazoMeses: 6 },
    dsrReflexo: true,
    perdaDSR: true, // Lei 605/49 art. 6º
    dobraSetimoDia: true, // OJ 410 SDI-1
    limiteHEDiario: 120, // art. 59 caput
    limiteJornadaDiaria: 600,
  };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, over) {
  if (!isObj(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}
export const mergeRules = (r) => deepMerge(defaultRules(), r || {});

const round2 = (n) => Math.round(n * 100) / 100;

/** Converte lista "HH:MM" em minutos crescentes (virada de meia-noite soma 24h). */
export function toAbs(times) {
  const out = [];
  let offset = 0;
  let prev = null;
  for (const t of times) {
    const m = parseHM(t);
    if (m === null) continue;
    let v = m + offset;
    if (prev !== null && v < prev) {
      offset += 1440;
      v += 1440;
    }
    out.push(v);
    prev = v;
  }
  return out;
}
const toPairs = (abs) => {
  const pairs = [];
  for (let i = 0; i + 1 < abs.length; i += 2) pairs.push([abs[i], abs[i + 1]]);
  return pairs;
};

/** Pesa minutos trabalhados (hora noturna reduzida e prorrogação). */
export function weigh(pairs, rules) {
  const n = rules.noturno;
  const ini = parseHM(n.inicio) ?? 1320;
  const fim = parseHM(n.fim) ?? 300;
  const factor = n.horaReduzida ? 60 / 52.5 : 1;
  const inWindow = (m) => {
    const t = ((m % 1440) + 1440) % 1440;
    return ini > fim ? t >= ini || t < fim : t >= ini && t < fim;
  };
  let prorrogFrom = Infinity;
  if (n.prorrogacao && pairs.length) {
    const first = pairs[0][0];
    const last = pairs[pairs.length - 1][1];
    const len = (fim - ini + 1440) % 1440 || 1440;
    for (const k of [-1, 0, 1]) {
      const ws = ini + 1440 * k;
      if (first <= ws && last >= ws + len) prorrogFrom = Math.min(prorrogFrom, ws + len);
    }
    if (prorrogFrom === Infinity && n.prorrogacaoMista) {
      // jornada majoritariamente noturna que alcança o fim do horário noturno (corrente jurisprudencial; IRR Tema 92 TST)
      let total = 0;
      let noturnos = 0;
      for (const [s, e] of pairs) for (let m = s; m < e; m++) {
        total++;
        if (inWindow(m)) noturnos++;
      }
      for (const k of [-1, 0, 1]) {
        const we = ini + 1440 * k + len;
        if (first < we && last > we && noturnos / total >= 0.5) prorrogFrom = Math.min(prorrogFrom, we);
      }
    }
  }
  const minutes = [];
  let real = 0;
  let weighted = 0;
  let nightReal = 0;
  let nightWeighted = 0;
  for (const [s, e] of pairs) {
    for (let m = s; m < e; m++) {
      const night = inWindow(m) || m >= prorrogFrom;
      const w = night ? factor : 1;
      real += 1;
      weighted += w;
      if (night) {
        nightReal += 1;
        nightWeighted += w;
      }
      minutes.push({ m, w, night });
    }
  }
  return { real, weighted, nightReal, nightWeighted, minutes };
}

/** Distribui minutos extras em faixas cumulativas ({ate: limite em min | null, pct}). */
export function allocateBands(minutes, bands, used = 0) {
  const out = [];
  let remaining = Math.round(minutes);
  if (remaining <= 0) return out;
  let pos = used;
  let lo = 0;
  const list = bands && bands.length ? bands : [{ ate: null, pct: 50 }];
  for (const b of list) {
    const hi = b.ate === null || b.ate === undefined || b.ate === '' ? Infinity : Number(b.ate);
    const available = Math.max(0, hi - Math.max(pos, lo));
    const take = Math.min(available, remaining);
    if (take > 0) {
      out.push({ pct: Number(b.pct), min: take });
      pos += take;
      remaining -= take;
    }
    lo = hi;
    if (remaining <= 0) break;
  }
  if (remaining > 0) {
    const lastPct = Number(list[list.length - 1].pct);
    const last = out.find((o) => o.pct === lastPct);
    if (last) last.min += remaining;
    else out.push({ pct: lastPct, min: remaining });
  }
  return out;
}

/** Apura um dia. */
export function computeDay({ date = null, punches = [], expected, rules, bandUsed = 0 }) {
  const R = mergeRules(rules);
  const exp = expected || { periodos: [], tipo: 'folga', dayType: 'folga' };
  const dayType = exp.dayType || 'util';
  const alertas = [];

  const schedAbs = toAbs((exp.periodos || []).flat());
  const schedPairs = toPairs(schedAbs);
  const previstoF = weigh(schedPairs, R).weighted;

  const abs = toAbs(punches);
  if (abs.length % 2 === 1) alertas.push({ codigo: 'MARCACAO_IMPAR', msg: 'Número ímpar de marcações — última marcação desconsiderada' });
  let pairs = toPairs(abs);
  const pausaMin = Number(R.intrajornada.pausaMinima) || 0;
  if (pausaMin > 0 && pairs.length > 1) {
    // pausas curtas não previstas em lei são tempo à disposição (Súm. 118 TST): contam como trabalho
    const merged = [pairs[0].slice()];
    for (let i = 1; i < pairs.length; i++) {
      const last = merged[merged.length - 1];
      if (pairs[i][0] - last[1] <= pausaMin) last[1] = pairs[i][1];
      else merged.push(pairs[i].slice());
    }
    pairs = merged;
  }
  const w = weigh(pairs, R);

  const net = w.weighted - previstoF;
  let tolerancia = false;
  if (abs.length && abs.length === schedAbs.length) {
    const devs = abs.map((v, i) => Math.abs(v - schedAbs[i]));
    tolerancia = devs.every((d) => d <= R.toleranciaMarcacao) && devs.reduce((a, b) => a + b, 0) <= R.toleranciaDiaria;
  } else if (abs.length >= 2 && Math.abs(net) <= R.toleranciaDiaria) {
    tolerancia = true;
  }

  let extras = tolerancia ? 0 : Math.max(0, net);
  let debitoRaw = tolerancia ? 0 : Math.max(0, -net);
  const abonoMin = exp.abonoMin || 0;
  let abonado = 0;
  if (exp.tipo === 'abono') abonado = abonoMin;
  else if (abonoMin > 0) abonado = Math.min(abonoMin, debitoRaw);
  const debito = Math.round(Math.max(0, debitoRaw - abonado));
  extras = Math.round(extras);

  // parte noturna das extras: minutos fora do horário previsto
  let extrasNoturnas = 0;
  if (extras > 0) {
    let outW = 0;
    let outN = 0;
    for (const x of w.minutes) {
      const inside = schedPairs.some(([s, e]) => x.m >= s && x.m < e);
      if (!inside) {
        outW += x.w;
        if (x.night) outN += x.w;
      }
    }
    if (outW > 0) extrasNoturnas = Math.round(Math.min(outN, (extras * outN) / outW));
  }

  const table = R.faixas[dayType] || R.faixas.util;
  const faixas = allocateBands(extras, table, bandUsed).map((f) => ({ tipo: dayType, ...f }));

  // intervalo intrajornada (art. 71)
  const I = R.intrajornada;
  const base = I.usarHoraFicta ? w.weighted : w.real;
  const exigido = base > 360 ? Number(I.minimoAcima6h) : base > 240 ? Number(I.minimoAte6h) : 0;
  const gaps = [];
  for (let i = 1; i < pairs.length; i++) gaps.push(pairs[i][0] - pairs[i - 1][1]);
  let fruido = gaps.reduce((a, b) => a + b, 0);
  if (I.preAssinalado && pairs.length === 1 && exigido) fruido = exigido;
  const falta = exigido ? Math.max(0, exigido - fruido) : 0;
  // redução eventual de até 5 min no total não gera pagamento (TST Pleno, IRR Tema 14); habitualidade é verificada no mês
  const tolerada = falta > 0 && falta <= Math.min(5, Number(I.tolerancia) || 0);
  const suprimido = tolerada ? 0 : falta;
  const integral = I.modo === 'integral' || (I.modo === 'auto' && date && date < '2017-11-11');
  const pago = suprimido > 0 && integral ? exigido : suprimido;
  if (suprimido > 0) alertas.push({ codigo: 'INTRA_SUPRIMIDO', msg: `Intervalo intrajornada suprimido em ${suprimido} min (art. 71 CLT)` });
  if (gaps.some((g) => g > Number(I.maximo))) alertas.push({ codigo: 'INTERVALO_EXCESSIVO', msg: `Intervalo superior a ${I.maximo / 60}h (art. 71 caput)` });

  if (extras > R.limiteHEDiario) alertas.push({ codigo: 'HE_ACIMA_LIMITE', msg: `Horas extras acima de ${R.limiteHEDiario / 60}h no dia (art. 59 CLT)` });
  const previstoReal = schedPairs.reduce((t, [s, e]) => t + (e - s), 0);
  if (w.real > Math.max(R.limiteJornadaDiaria, previstoReal) + R.toleranciaDiaria) alertas.push({ codigo: 'JORNADA_EXCESSIVA', msg: `Jornada acima de ${R.limiteJornadaDiaria / 60}h` });
  if (previstoF > 0 && abs.length === 0) alertas.push({ codigo: 'SEM_MARCACAO', msg: 'Dia de trabalho sem marcações (falta)' });

  return {
    previsto: Math.round(previstoF),
    trabalhado: Math.round(w.weighted),
    trabalhadoReal: w.real,
    extras,
    debito,
    abonado,
    tolerancia,
    noturno: Math.round(w.nightWeighted),
    noturnoReal: w.nightReal,
    extrasNoturnas,
    faixas,
    intra: { exigido, fruido, falta, suprimido, pago, tolerada, integral: !!integral },
    alertas,
    first: pairs.length ? pairs[0][0] : null,
    last: pairs.length ? pairs[pairs.length - 1][1] : null,
    dayType,
  };
}

export function findHoliday(date, feriados = []) {
  return feriados.find((f) => {
    const ativo = f.considerar !== undefined ? f.considerar !== false : f.abrangencia !== 'facultativo';
    if (!ativo || !f.data) return false;
    return f.data === date || (f.recorrente && f.data.slice(5) === date.slice(5));
  });
}

export const rulesFor = (employee, db) => mergeRules((db.regras || []).find((r) => r.id === employee.regraId) || (db.regras || [])[0]);

export function findAbsence(date, employee, db) {
  return (db.ausencias || []).find((a) => a.funcionarioId === employee.id && a.inicio <= date && (a.fim || a.inicio) >= date);
}

/** Jornada prevista para a data: ausência > feriado > escala > jornada semanal. */
export function expectedFor(date, employee, db, rules) {
  const R = rules || rulesFor(employee, db);
  const wd = weekday(date);
  const esc = employee.escalaId ? (db.escalas || []).find((e) => e.id === employee.escalaId) : null;
  let d;
  if (esc && esc.ciclo && esc.ciclo.length) {
    const n = esc.ciclo.length;
    const idx = (((daysBetween(esc.dataBase, date)) % n) + n) % n;
    d = esc.ciclo[idx];
  } else {
    const j = (db.jornadas || []).find((x) => x.id === employee.jornadaId);
    d = j?.dias?.[wd] ?? (j ? { folga: true } : { folga: wd === 0 || wd === 6, dsr: wd === 0 });
    if (!j && !d.folga) d = { periodos: [['08:00', '12:00'], ['13:00', '17:48']] };
  }
  const plan = db.planejado?.[employee.id]?.[date]; // escala gerada e aplicada (tem prioridade)
  if (plan) d = plan.periodos ? { periodos: plan.periodos } : { folga: true, dsr: !!plan.dsr };
  const porEscala = !!(esc || plan);
  let periodos = [];
  let tipo;
  let dayType;
  const scheduled = d && !d.folga && d.periodos && d.periodos.length;
  if (scheduled) {
    periodos = d.periodos;
    tipo = 'trabalho';
    dayType = !porEscala && wd === 6 ? 'sabado' : 'util';
  } else {
    tipo = d?.dsr || (!porEscala && wd === 0) ? 'dsr' : 'folga';
    dayType = porEscala ? (d?.dsr ? 'domingo' : 'folga') : wd === 6 ? 'sabado' : wd === 0 ? 'domingo' : 'folga';
  }
  const hol = findHoliday(date, db.feriados);
  let periodosPrevistos = periodos;
  if (hol && !esc?.feriadoCompensado) {
    periodos = [];
    tipo = 'feriado';
    dayType = 'feriado';
  }
  const aus = findAbsence(date, employee, db);
  let abonoMin = 0;
  if (aus && aus.abona !== false && tipo === 'trabalho') {
    const schedMin = Math.round(weigh(toPairs(toAbs(periodos.flat())), R).weighted);
    if (aus.minutos) abonoMin = Math.min(Number(aus.minutos), schedMin);
    else {
      abonoMin = schedMin;
      periodos = [];
      tipo = 'abono';
    }
  }
  const minutos = Math.round(weigh(toPairs(toAbs(periodos.flat())), R).weighted);
  return { date, tipo, dayType, periodos, periodosPrevistos, minutos, abonoMin, feriado: hol?.nome || null, ausencia: aus || null, origem: plan ? 'escala gerada' : esc ? 'escala' : 'jornada' };
}

export function divisorFor(employee, db) {
  if (employee.divisor) return Number(employee.divisor);
  const esc = employee.escalaId && (db.escalas || []).find((e) => e.id === employee.escalaId);
  if (esc?.divisor) return Number(esc.divisor);
  const j = (db.jornadas || []).find((x) => x.id === employee.jornadaId);
  return Number(j?.divisor) || 220;
}

/** Apura o mês de um funcionário. month: 1-12. `ate`: última data a considerar (padrão: hoje). */
export function computeMonth({ employee, year, month, db, ate }) {
  const R = rulesFor(employee, db);
  const dates = monthDays(year, month);
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const periodo = db.apuracao?.[employee.id]?.[ym] || null; // período coberto pelos arquivos importados
  const limit = ate || (periodo ? periodo.fim : todayISO());
  const inicio = periodo ? periodo.inicio : dates[0];
  const punchesOf = (date) => (db.ponto?.[employee.id]?.[date]?.marcacoes || []).filter((x) => x && String(x).trim());
  const used = {};
  const days = [];

  // contexto do dia anterior ao mês para interjornada
  let lastEnd = null;
  let lastWorkedIdx = null;
  const prevDate = addDays(dates[0], -1);
  const prevAbs = toAbs(punchesOf(prevDate));
  if (prevAbs.length >= 2) {
    lastEnd = -1440 + prevAbs[prevAbs.length - (prevAbs.length % 2 ? 2 : 1)];
    lastWorkedIdx = -1;
  }

  // histórico antes do mês: dias seguidos trabalhados e domingos seguidos trabalhados (OJ 410; Lei 10.101 art. 6º)
  const historico = { diasSeguidos: 0, domingosSeguidos: 0 };
  for (let k = 1; k <= 7 && punchesOf(addDays(dates[0], -k)).length; k++) historico.diasSeguidos = k;
  for (let d = addDays(dates[0], -((weekday(dates[0]) + 6) % 7) - 1); historico.domingosSeguidos < 3 && punchesOf(d).length; d = addDays(d, -7)) {
    historico.domingosSeguidos++;
  }
  if (weekday(dates[0]) === 0) {
    historico.domingosSeguidos = 0;
    for (let d = addDays(dates[0], -7); historico.domingosSeguidos < 3 && punchesOf(d).length; d = addDays(d, -7)) historico.domingosSeguidos++;
  }
  let streak = historico.diasSeguidos;

  dates.forEach((date, idx) => {
    const punches = punchesOf(date);
    const exp = expectedFor(date, employee, db, R);
    const rec = db.ponto?.[employee.id]?.[date] || null;
    if ((date > limit || date < inicio) && !punches.length) {
      days.push({ date, exp, futuro: true, punches, rec });
      streak = 0; // dia sem apuração: não conta como dia trabalhado seguido
      return;
    }
    const wd = weekday(date);
    if (R.baseFaixas === 'semanal' && wd === 1) Object.keys(used).forEach((k) => (used[k] = 0));
    const dt = exp.dayType;
    const r = computeDay({ date, punches, expected: exp, rules: R, bandUsed: R.baseFaixas === 'diaria' ? 0 : used[dt] || 0 });
    streak = r.trabalhadoReal > 0 ? streak + 1 : 0;
    r.setimoDia = streak >= 7;
    if (r.setimoDia) r.alertas.push({ codigo: 'DSR_SETIMO_DIA', msg: `${streak}º dia consecutivo de trabalho sem descanso semanal (art. 67 CLT; OJ 410 — pagamento em dobro)` });
    if (R.baseFaixas !== 'diaria') used[dt] = (used[dt] || 0) + r.extras;

    const inter = { descanso: null, exigido: Number(R.interjornada.minimo), suprimido: 0 };
    if (r.first !== null) {
      const startAbs = idx * 1440 + r.first;
      if (lastEnd !== null) {
        inter.descanso = startAbs - lastEnd;
        if (R.interjornada.sumula110 && idx - lastWorkedIdx === 2) {
          const between = days[idx - 1];
          if (between && ['dsr', 'folga'].includes(between.exp.tipo)) inter.exigido += 1440;
        }
        inter.suprimido = Math.max(0, inter.exigido - inter.descanso);
        if (inter.suprimido > 0) r.alertas.push({ codigo: 'INTERJORNADA', msg: `Descanso entre jornadas de ${Math.floor(inter.descanso / 60)}h${String(inter.descanso % 60).padStart(2, '0')} (mín. ${inter.exigido / 60}h — art. 66 CLT${inter.exigido > 660 ? ' / Súm. 110 TST' : ''})` });
      }
      lastEnd = idx * 1440 + r.last;
      lastWorkedIdx = idx;
    }
    if (exp.ausencia && exp.ausencia.abona === false) r.alertas.push({ codigo: 'FALTA_INJUSTIFICADA', msg: `Ausência não abonada (${exp.ausencia.tipo})` });
    if (exp.tipo === 'feriado' && r.trabalhadoReal > 0) r.alertas.push({ codigo: 'FERIADO_TRABALHADO', msg: `Trabalho em feriado (${exp.feriado}) — pagamento em dobro se não houver folga compensatória (Súm. 146 TST)` });
    days.push({ date, exp, punches, rec, ...r, inter });
  });

  const active = days.filter((d) => !d.futuro);
  const toleradas = active.filter((d) => d.intra?.tolerada);
  const intraHabitual = toleradas.length > Number(R.intrajornada.eventualMaxDias ?? 4);
  if (intraHabitual) {
    for (const d of toleradas) {
      d.intra.suprimido = d.intra.falta;
      d.intra.pago = d.intra.integral ? d.intra.exigido : d.intra.falta;
      d.intra.tolerada = false;
      d.alertas.push({ codigo: 'INTRA_SUPRIMIDO', msg: `Intervalo reduzido em ${d.intra.falta} min — reduções habituais não são toleradas (IRR Tema 14 TST)` });
    }
  }
  // chave da regra: intervalo suprimido pago como hora extra (natureza salarial) em vez de indenização (art. 71 §4º)
  const intraComoExtra = !!R.intrajornada.pagarComoExtra;
  if (intraComoExtra) {
    for (const d of active) {
      if (!d.intra?.pago) continue;
      d.faixas.push({ tipo: 'intra', pct: Number(R.intrajornada.pct), min: d.intra.pago });
      d.extras += d.intra.pago;
    }
  }
  const sum = (k) => active.reduce((s, d) => s + (d[k] || 0), 0);
  const faixaMap = new Map();
  active.forEach((d) => d.faixas.forEach((f) => {
    const key = `${f.tipo}|${f.pct}`;
    const cur = faixaMap.get(key) || { tipo: f.tipo, pct: f.pct, min: 0 };
    cur.min += f.min;
    faixaMap.set(key, cur);
  }));
  const totais = {
    previsto: sum('previsto'),
    trabalhado: sum('trabalhado'),
    trabalhadoReal: sum('trabalhadoReal'),
    extras: sum('extras'),
    debito: sum('debito'),
    abonado: sum('abonado'),
    noturno: sum('noturno'),
    extrasNoturnas: sum('extrasNoturnas'),
    intraSuprimido: active.reduce((s, d) => s + d.intra.suprimido, 0),
    intraPago: active.reduce((s, d) => s + d.intra.pago, 0),
    interSuprimido: active.reduce((s, d) => s + d.inter.suprimido, 0),
    faixas: [...faixaMap.values()].sort((a, b) => a.tipo.localeCompare(b.tipo) || a.pct - b.pct),
    diasTrabalhados: active.filter((d) => d.trabalhadoReal > 0).length,
  };

  // valores
  const divisor = divisorFor(employee, db);
  const base = (Number(employee.salario) || 0) + (Number(employee.adicionaisFixos) || 0);
  const hora = round2(base / divisor);
  const banco = R.bancoHoras.ativo;
  const pctN = Number(R.noturno.pct) / 100;
  const he = banco ? [] : totais.faixas.map((f) => ({ ...f, valor: round2((f.min / 60) * hora * (1 + f.pct / 100)) }));
  const heTotal = round2(he.reduce((s, x) => s + x.valor, 0));
  const noturno = round2((totais.noturno / 60) * hora * pctN);
  const oj97 = banco ? 0 : round2(active.reduce((s, d) => {
    if (!d.extrasNoturnas || !d.extras) return s;
    const avg = d.faixas.reduce((a, f) => a + f.min * f.pct, 0) / d.extras;
    return s + (d.extrasNoturnas / 60) * hora * pctN * (avg / 100);
  }, 0));
  const intra = intraComoExtra ? 0 : round2((totais.intraPago / 60) * hora * (1 + Number(R.intrajornada.pct) / 100));
  const inter = round2((totais.interSuprimido / 60) * hora * (1 + Number(R.interjornada.pct) / 100));
  const diasDSR = dates.filter((d) => weekday(d) === 0 || findHoliday(d, db.feriados)).length;
  const diasUteis = dates.length - diasDSR;
  // dobra do 7º dia consecutivo (OJ 410): horas normais desse dia recebem mais 100% (DSR/feriado já são extras a 100%)
  const oj410 = banco || !R.dobraSetimoDia ? 0 : round2(active.reduce((s, d) => (d.setimoDia && !['dsr', 'feriado'].includes(d.exp.tipo) ? s + (Math.max(0, d.trabalhado - d.extras) / 60) * hora : s), 0));
  const baseDSR = heTotal + noturno + oj97 + (R.interjornada.reflexoDSR ? inter : 0);
  const dsr = R.dsrReflexo && diasUteis ? round2((baseDSR / diasUteis) * diasDSR) : 0;
  const descontoDebito = banco ? 0 : round2((totais.debito / 60) * hora);
  // perda do repouso (e do feriado) da semana com falta injustificada — Lei 605/49 art. 6º
  let dsrPerdidos = 0;
  if (R.perdaDSR && !banco) {
    const semanas = new Map();
    for (const d of days) {
      const seg = addDays(d.date, -((weekday(d.date) + 6) % 7));
      if (!semanas.has(seg)) semanas.set(seg, []);
      semanas.get(seg).push(d);
    }
    for (const sem of semanas.values()) {
      const falta = sem.some((d) => !d.futuro && ((d.exp.tipo === 'trabalho' && d.previsto > 0 && !d.punches.length && !d.exp.abonoMin) || (d.exp.ausencia && d.exp.ausencia.abona === false)));
      if (falta) dsrPerdidos += sem.filter((d) => ['dsr', 'feriado'].includes(d.exp.tipo) && d.date <= limit).length;
    }
  }
  const descontoDSR = round2(dsrPerdidos * (base / 30));
  const valores = {
    divisor, base, horaNormal: hora, he, heTotal, noturno, oj97, oj410, intra, inter, dsr, diasDSR, diasUteis,
    total: round2(heTotal + noturno + oj97 + oj410 + intra + inter + dsr),
    descontoDebito, dsrPerdidos, descontoDSR,
  };
  const bancoInfo = banco ? { credito: totais.extras, debito: totais.debito, saldo: totais.extras - totais.debito } : null;
  return { employee, year, month, rules: R, days, totais, valores, banco: bancoInfo, periodo, historico, intraHabitual };
}
