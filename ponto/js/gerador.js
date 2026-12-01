// Gerador de escala de trabalho: cobre o horário de funcionamento conforme a demanda de cada dia (níveis 1–5),
// respeitando os limites legais (EC 141/2026 — fim da escala 6x1; CLT arts. 66, 67 e 71; OJ 410; Lei 10.101/2000).
import { parseHM, fmtHM, addDays, weekday } from './time.js';

/** Datas de início da transição da EC 141/2026 (editáveis na tela; fontes divergem entre 16 e 17/12). */
export const TRANSICAO = { ec42: '2026-12-17', ec40: '2027-12-17' };

export const REGIMES = {
  clt44: {
    id: 'clt44', nome: 'CLT anterior à EC 141/2026 — 44h, 1 descanso semanal', limiteSemanal: 44 * 60, folgasSemana: 1,
    jornadaDiaria: 440, jornadaACT: 440, divisor: 220,
    base: 'CF art. 7º XIII e XV (redação anterior); CLT art. 67',
  },
  ec42: {
    id: 'ec42', nome: 'EC 141/2026 — transição: 42h e 2 descansos semanais', limiteSemanal: 42 * 60, folgasSemana: 2,
    jornadaDiaria: 480, jornadaACT: 504, divisor: 210,
    base: 'EC 141/2026: 42h semanais e 2 repousos remunerados (um preferencialmente no domingo); 8h24 diárias só com ACT/CCT',
  },
  ec40: {
    id: 'ec40', nome: 'EC 141/2026 — 40h e 2 descansos semanais', limiteSemanal: 40 * 60, folgasSemana: 2,
    jornadaDiaria: 480, jornadaACT: 480, divisor: 200,
    base: 'EC 141/2026: 40h semanais e 2 repousos remunerados (um preferencialmente no domingo)',
  },
};

export function regimeParaData(date, transicao = TRANSICAO) {
  if (date >= transicao.ec40) return REGIMES.ec40;
  if (date >= transicao.ec42) return REGIMES.ec42;
  return REGIMES.clt44;
}

export const NIVEIS = { 1: 'Muito tranquilo', 2: 'Tranquilo', 3: 'Normal', 4: 'Movimentado', 5: 'Pico' };

function rng(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const intervaloPara = (trabalho, cfgIntervalo) => (trabalho > 360 ? Math.max(60, cfgIntervalo || 60) : trabalho > 240 ? 15 : 0);

/** Turnos que cobrem o horário de funcionamento [a, f] (minutos), com jornada J. */
export function montarTurnos(a, f, J, cfgIntervalo = 60) {
  const len = f - a;
  const mk = (codigo, nome, inicio, trabalho) => {
    const iv = intervaloPara(trabalho, cfgIntervalo);
    return { codigo, nome, inicio, fim: inicio + trabalho + iv, trabalho, intervalo: iv };
  };
  const trabalhoMax = J;
  const spanMax = J + intervaloPara(J, cfgIntervalo);
  if (len <= spanMax) {
    let trabalho = Math.min(trabalhoMax, len);
    while (trabalho + intervaloPara(trabalho, cfgIntervalo) > len) trabalho -= 5;
    return { base: [mk('U', 'Único', a, trabalho)], extra: null };
  }
  const k = Math.ceil(len / spanMax);
  const base = [];
  for (let i = 0; i < k; i++) {
    const inicio = a + Math.round(((len - spanMax) * i) / (k - 1) / 5) * 5;
    const codigo = i === 0 ? 'A' : i === k - 1 ? 'F' : `M${i}`;
    const nome = i === 0 ? 'Abertura' : i === k - 1 ? 'Fechamento' : `Meio ${i}`;
    base.push(mk(codigo, nome, inicio, trabalhoMax));
  }
  const extra = k >= 2 ? mk('I', 'Intermediário', a + Math.round((len - spanMax) / 2 / 5) * 5, trabalhoMax) : null;
  return { base, extra };
}

function combinacoes(arr, k) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) return out.push(acc.slice());
    for (let i = start; i < arr.length; i++) {
      acc.push(arr[i]);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

/**
 * Gera a escala. cfg: {
 *   inicio (ISO, alinhado à segunda), semanas, regime ('auto'|'clt44'|'ec42'|'ec40'), act8h24, transicao,
 *   funcionamento: {0..6: {aberto, abre, fecha, nivel}}, especiais: [{data, nivel?, fechado?, abre?, fecha?}],
 *   feriados: [ISO], abrirFeriados, equipe: [{id, nome, naoDomingo?}], minimoSimultaneo, pessoasPorNivel: [n1..n5],
 *   intervalo, interjornada, domingoCadaSemanas, maxConsecutivos, folgasConsecutivas, seed, historico?: {[id]: {seq, domSeq, ultimoFim}}
 * }
 */
export function gerarEscala(cfg) {
  const rand = rng(cfg.seed);
  const inicio = addDays(cfg.inicio, -((weekday(cfg.inicio) + 6) % 7)); // segunda-feira
  const regime = cfg.regime && cfg.regime !== 'auto' ? REGIMES[cfg.regime] : regimeParaData(inicio, cfg.transicao || TRANSICAO);
  const J = cfg.act8h24 ? regime.jornadaACT : regime.jornadaDiaria;
  const interjornada = Number(cfg.interjornada ?? 660);
  const maxSeq = Number(cfg.maxConsecutivos ?? 6);
  const domN = Math.max(1, Number(cfg.domingoCadaSemanas ?? 3));
  const minimo = Math.max(1, Number(cfg.minimoSimultaneo ?? 1));
  const equipe = cfg.equipe || [];
  const N = equipe.length;
  const semanas = Math.max(1, Math.min(8, Number(cfg.semanas) || 4));
  const datas = Array.from({ length: semanas * 7 }, (_, i) => addDays(inicio, i));
  const feriados = new Set(cfg.feriados || []);
  const alertas = [];
  const sugestoes = [];

  // ---- dias: funcionamento, demanda e turnos
  const dias = {};
  for (const d of datas) {
    const f = cfg.funcionamento?.[weekday(d)] || { aberto: false };
    const esp = (cfg.especiais || []).find((e) => e.data === d);
    const feriado = feriados.has(d);
    let aberto = esp ? (esp.fechado ? false : esp.aberto ?? f.aberto) : f.aberto;
    if (feriado && !cfg.abrirFeriados && !esp) aberto = false;
    const nivel = Math.min(5, Math.max(1, Number(esp?.nivel || f.nivel || 3)));
    const a = parseHM(esp?.abre || f.abre) ?? 480;
    let fe = parseHM(esp?.fecha || f.fecha) ?? 1080;
    if (fe <= a) fe += 1440;
    const turnos = aberto ? montarTurnos(a, fe, J, cfg.intervalo) : { base: [], extra: null };
    const minimoDia = turnos.base.length * minimo;
    const pedido = Number(cfg.pessoasPorNivel?.[nivel - 1] ?? 0);
    dias[d] = { data: d, aberto, feriado, nivel, abre: a, fecha: fe, turnos, necessarias: aberto ? Math.max(pedido, minimoDia) : 0, alocadas: 0, cobertura: [] };
  }

  // ---- estado por pessoa
  const st = Object.fromEntries(equipe.map((e) => [e.id, { seq: cfg.historico?.[e.id]?.seq || 0, domSeq: cfg.historico?.[e.id]?.domSeq || 0, ultimoFim: null, contTurno: {}, horas: [] }]));
  const alocacao = Object.fromEntries(equipe.map((e) => [e.id, {}]));
  let quadroNecessario = 0;

  for (let w = 0; w < semanas; w++) {
    const W = datas.slice(w * 7, w * 7 + 7);
    const abertos = W.filter((d) => dias[d].aberto);
    const fechados = W.length - abertos.length;
    const maxDias = Math.min(7 - regime.folgasSemana, Math.floor(regime.limiteSemanal / J));
    const diasTrabalho = Math.min(abertos.length, maxDias, Math.max(0, 7 - Math.max(regime.folgasSemana, fechados)));
    const folgasEmAbertos = abertos.length - diasTrabalho;
    const demanda = abertos.reduce((s, d) => s + dias[d].necessarias, 0);
    if (diasTrabalho) quadroNecessario = Math.max(quadroNecessario, Math.ceil(demanda / diasTrabalho));

    // folgas: retira pessoas dos dias com maior sobra de capacidade
    const H = Object.fromEntries(abertos.map((d) => [d, N]));
    const dom = W[6];
    const ordem = equipe.slice().sort((x, y) => {
      const dx = st[x.id].domSeq >= domN - 1 || x.naoDomingo ? 0 : 1;
      const dy = st[y.id].domSeq >= domN - 1 || y.naoDomingo ? 0 : 1;
      return dx - dy || rand() - 0.5;
    });
    const folgaDe = {};
    for (const e of ordem) {
      const s = st[e.id];
      const deveDomingo = dias[dom].aberto && (e.naoDomingo || s.domSeq >= domN - 1);
      let melhor = [];
      let melhorScore = -Infinity;
      for (const combo of combinacoes(abertos, folgasEmAbertos)) {
        const off = new Set(combo);
        let score = combo.reduce((t, d) => t + (H[d] - dias[d].necessarias), 0);
        if (deveDomingo && !off.has(dom)) score -= 1000;
        if (off.has(dom)) score += 0.6; // um dos descansos preferencialmente no domingo
        // sequência de dias trabalhados (OJ 410)
        let seq = s.seq;
        let viol = false;
        for (const d of W) {
          if (dias[d].aberto && !off.has(d)) {
            seq++;
            if (seq > maxSeq) viol = true;
          } else seq = 0;
        }
        if (viol) score -= 1000;
        if (cfg.folgasConsecutivas !== false) {
          const livres = W.map((d) => !dias[d].aberto || off.has(d));
          let par = false;
          for (let i = 0; i < 6; i++) if (livres[i] && livres[i + 1]) par = true;
          if (par) score += 1.5;
        }
        score += rand() * 0.3;
        if (score > melhorScore) {
          melhorScore = score;
          melhor = combo;
        }
      }
      folgaDe[e.id] = new Set(melhor);
      melhor.forEach((d) => (H[d] -= 1));
    }

    // turnos de cada dia
    for (const d of W) {
      const dia = dias[d];
      const dAbs = (Date.parse(d) / 86400000) * 1440;
      const trabalham = dia.aberto ? equipe.filter((e) => !folgaDe[e.id].has(d)) : [];
      const slots = [];
      for (const t of dia.turnos.base) for (let i = 0; i < minimo; i++) slots.push(t);
      const ciclo = [dia.turnos.extra, dia.turnos.base[dia.turnos.base.length - 1], dia.turnos.base[0], ...dia.turnos.base.slice(1, -1)].filter(Boolean);
      for (let i = 0; slots.length < trabalham.length; i++) slots.push(ciclo[i % ciclo.length]);
      const livres = new Set(trabalham.map((e) => e.id));
      const porTurno = {};
      for (const t of slots) {
        const candidatos = trabalham.filter((e) => livres.has(e.id) && (st[e.id].ultimoFim === null || dAbs + t.inicio - st[e.id].ultimoFim >= interjornada));
        const pool = candidatos.length ? candidatos : [];
        if (!pool.length) continue;
        pool.sort((x, y) => (st[x.id].contTurno[t.codigo] || 0) - (st[y.id].contTurno[t.codigo] || 0) || rand() - 0.5);
        const e = pool[0];
        livres.delete(e.id);
        const idx = (porTurno[t.codigo] = (porTurno[t.codigo] || 0) + 1) - 1;
        const desloc = [0, 30, -30, 60, -60][idx % 5];
        const ivIni = t.intervalo ? t.inicio + Math.round(t.trabalho / 2 / 30) * 30 + desloc : null;
        const periodos = t.intervalo ? [[fmtHM(t.inicio), fmtHM(ivIni)], [fmtHM(ivIni + t.intervalo), fmtHM(t.fim)]] : [[fmtHM(t.inicio), fmtHM(t.fim)]];
        alocacao[e.id][d] = { tipo: 'T', turno: t.codigo, nomeTurno: t.nome, inicio: t.inicio, fim: t.fim, minutos: t.trabalho, intervalo: t.intervalo ? [ivIni, ivIni + t.intervalo] : null, periodos };
        st[e.id].contTurno[t.codigo] = (st[e.id].contTurno[t.codigo] || 0) + 1;
      }
      // quem sobrou sem turno compatível: vai para o turno mais tardio que respeite as 11h; senão, folga extra
      const tardios = [...dia.turnos.base, dia.turnos.extra].filter(Boolean).sort((x, y) => y.inicio - x.inicio);
      for (const id of [...livres]) {
        const t = tardios.find((x) => st[id].ultimoFim === null || dAbs + x.inicio - st[id].ultimoFim >= interjornada);
        if (!t) {
          alocacao[id][d] = { tipo: 'F', motivo: 'interjornada' };
          continue;
        }
        const ivIni = t.intervalo ? t.inicio + Math.round(t.trabalho / 2 / 30) * 30 : null;
        const periodos = t.intervalo ? [[fmtHM(t.inicio), fmtHM(ivIni)], [fmtHM(ivIni + t.intervalo), fmtHM(t.fim)]] : [[fmtHM(t.inicio), fmtHM(t.fim)]];
        alocacao[id][d] = { tipo: 'T', turno: t.codigo, nomeTurno: t.nome, inicio: t.inicio, fim: t.fim, minutos: t.trabalho, intervalo: t.intervalo ? [ivIni, ivIni + t.intervalo] : null, periodos };
        st[id].contTurno[t.codigo] = (st[id].contTurno[t.codigo] || 0) + 1;
        livres.delete(id);
      }
      for (const e of equipe) {
        const a = alocacao[e.id][d];
        if (!a) alocacao[e.id][d] = { tipo: dia.aberto ? 'F' : 'FE' };
        const s = st[e.id];
        if (alocacao[e.id][d].tipo === 'T') {
          s.seq++;
          s.ultimoFim = dAbs + alocacao[e.id][d].fim;
        } else s.seq = 0;
        if (weekday(d) === 0) s.domSeq = alocacao[e.id][d].tipo === 'T' ? s.domSeq + 1 : 0;
      }
      dia.alocadas = equipe.filter((e) => alocacao[e.id][d].tipo === 'T').length;
      // cobertura a cada 30 min
      if (dia.aberto) {
        for (let t = dia.abre; t < dia.fecha; t += 30) {
          const n = equipe.filter((e) => {
            const a = alocacao[e.id][d];
            return a.tipo === 'T' && a.inicio <= t && t < a.fim && !(a.intervalo && a.intervalo[0] <= t && t < a.intervalo[1]);
          }).length;
          dia.cobertura.push({ t, n });
        }
      }
    }
    // DSR: um dos descansos da semana (preferencialmente o domingo)
    for (const e of equipe) {
      const livres = W.filter((d) => alocacao[e.id][d].tipo !== 'T');
      const dsr = livres.includes(dom) ? dom : livres[livres.length - 1];
      if (dsr) alocacao[e.id][dsr].dsr = true;
      st[e.id].horas.push(W.reduce((s, d) => s + (alocacao[e.id][d].tipo === 'T' ? alocacao[e.id][d].minutos : 0), 0));
    }
  }

  // ---- validação e alertas
  const fmtD = (d) => d.split('-').reverse().slice(0, 2).join('/');
  const falta = datas.filter((d) => dias[d].aberto && dias[d].alocadas < dias[d].necessarias);
  if (falta.length) {
    alertas.push({ codigo: 'FALTA_PESSOAL', nivel: 'alto', titulo: 'Equipe insuficiente para a demanda', detalhe: falta.map((d) => `${fmtD(d)} (nível ${dias[d].nivel}): ${dias[d].alocadas}/${dias[d].necessarias}`).join(' · ') });
  }
  const buracos = datas.filter((d) => dias[d].aberto && dias[d].cobertura.some((c) => c.n < minimo));
  if (buracos.length) {
    alertas.push({ codigo: 'COBERTURA', nivel: 'alto', titulo: `Horários com menos de ${minimo} pessoa(s) presente(s)`, detalhe: buracos.map((d) => {
      const c = dias[d].cobertura.filter((x) => x.n < minimo);
      return `${fmtD(d)} ${fmtHM(c[0].t)}–${fmtHM(c[c.length - 1].t + 30)}`;
    }).join(' · ') });
  }
  const sobra = datas.filter((d) => dias[d].aberto && dias[d].alocadas > dias[d].necessarias + 1);
  if (sobra.length) alertas.push({ codigo: 'SOBRA', nivel: 'info', titulo: 'Pessoal acima do necessário', detalhe: sobra.map((d) => `${fmtD(d)} (nível ${dias[d].nivel}): ${dias[d].alocadas}/${dias[d].necessarias}`).join(' · ') });
  if (datas.some((d) => dias[d].feriado && dias[d].aberto)) {
    alertas.push({ codigo: 'FERIADO', nivel: 'medio', titulo: 'Funcionamento em feriado', detalhe: 'No comércio, o trabalho em feriados depende de autorização em convenção coletiva e da legislação municipal (Lei 10.101/2000 art. 6º-A); sem folga compensatória, paga-se em dobro (Súm. 146 TST).' });
  }
  // conferência das regras
  const violacoes = [];
  for (const e of equipe) {
    let seq = cfg.historico?.[e.id]?.seq || 0;
    let domSeq = cfg.historico?.[e.id]?.domSeq || 0;
    let ultimoFim = null;
    datas.forEach((d, i) => {
      const a = alocacao[e.id][d];
      const dAbs = (Date.parse(d) / 86400000) * 1440;
      if (a.tipo === 'T') {
        seq++;
        if (seq > maxSeq) violacoes.push(`${e.nome}: ${seq} dias seguidos em ${fmtD(d)}`);
        if (ultimoFim !== null && dAbs + a.inicio - ultimoFim < interjornada) violacoes.push(`${e.nome}: menos de ${interjornada / 60}h entre jornadas em ${fmtD(d)}`);
        ultimoFim = dAbs + a.fim;
      } else seq = 0;
      if (weekday(d) === 0) {
        domSeq = a.tipo === 'T' ? domSeq + 1 : 0;
        if (domSeq >= domN && dias[d].aberto) violacoes.push(`${e.nome}: ${domSeq} domingos seguidos (${fmtD(d)})`);
        if (a.tipo === 'T' && e.naoDomingo) violacoes.push(`${e.nome}: escalado(a) no domingo ${fmtD(d)}`);
      }
      if (i % 7 === 6) {
        const W = datas.slice(i - 6, i + 1);
        const folgas = W.filter((x) => alocacao[e.id][x].tipo !== 'T').length;
        const horas = W.reduce((s, x) => s + (alocacao[e.id][x].tipo === 'T' ? alocacao[e.id][x].minutos : 0), 0);
        if (folgas < regime.folgasSemana) violacoes.push(`${e.nome}: ${folgas} descanso(s) na semana de ${fmtD(W[0])}`);
        if (horas > regime.limiteSemanal) violacoes.push(`${e.nome}: ${Math.round(horas / 6) / 10}h na semana de ${fmtD(W[0])}`);
      }
    });
  }
  if (violacoes.length) alertas.push({ codigo: 'REGRA', nivel: 'alto', titulo: 'Regras legais não atendidas (ajuste parâmetros ou equipe)', detalhe: violacoes.slice(0, 12).join(' · ') + (violacoes.length > 12 ? ' …' : '') });

  // ---- sugestões
  if (quadroNecessario > N) {
    const picos = [...new Set(falta.map((d) => dias[d].nivel))].sort().reverse();
    sugestoes.push({ titulo: `Quadro necessário: ${quadroNecessario} pessoa(s) (hoje ${N})`, detalhe: `Para cobrir a demanda com ${regime.folgasSemana} descanso(s) semanal(is) e ${Math.round(J / 6) / 10}h por dia, faltam ${quadroNecessario - N} colaborador(es).${picos.length ? ` A falta concentra-se nos dias de nível ${picos.join(', ')}: avalie contratos em tempo parcial (CLT art. 58-A — até 30h semanais, ou até 26h com até 6h extras) para os picos.` : ''}` });
  }
  const ociosos = datas.filter((d) => dias[d].aberto).reduce((s, d) => s + Math.max(0, dias[d].alocadas - dias[d].necessarias), 0);
  if (ociosos >= semanas * 2) {
    sugestoes.push({ titulo: 'Capacidade ociosa', detalhe: `${ociosos} turno(s) acima da demanda no período, sobretudo em dias tranquilos. Avalie reduzir o horário de funcionamento nesses dias, reforçar atividades internas ou rever o quadro.` });
  }
  if (regime.id !== 'clt44' && !cfg.act8h24) {
    sugestoes.push({ titulo: 'Jornada de 8h com 2 descansos = 40h semanais', detalhe: `Na transição (42h), completar as 42h em 5 dias exige 8h24 diárias, admitidas apenas com acordo ou convenção coletiva. Sem esse instrumento, a escala usa 8h diárias (40h).` });
  }
  if (regime.id !== 'clt44') {
    sugestoes.push({ titulo: `Atualize o divisor da hora normal para ${regime.divisor}`, detalhe: `Com ${regime.limiteSemanal / 60}h semanais, o divisor passa a ${regime.divisor} (salário ÷ ${regime.divisor}). Ajuste nos cadastros de jornada/funcionários para a apuração.` });
  }

  // ---- jornada prevista para aplicar nos cadastros
  const planejado = {};
  for (const e of equipe) {
    planejado[e.id] = {};
    for (const d of datas) {
      const a = alocacao[e.id][d];
      planejado[e.id][d] = a.tipo === 'T' ? { periodos: a.periodos } : { folga: true, dsr: !!a.dsr };
    }
  }
  const resumo = Object.fromEntries(equipe.map((e) => [e.id, { horasSemana: st[e.id].horas, turnos: st[e.id].contTurno }]));
  return { regime, jornada: J, inicio, datas, dias, alocacao, planejado, resumo, alertas, sugestoes, quadroNecessario };
}
