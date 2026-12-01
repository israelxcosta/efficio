import { store, uid } from '../store.js';
import { esc, toast, $, $$, download, csv, confirmBox } from '../ui.js';
import { gerarEscala, REGIMES, TRANSICAO, regimeParaData, NIVEIS } from '../gerador.js';
import { findHoliday } from '../engine.js';
import { WEEKDAYS, WEEKDAYS_SHORT, fmtDate, fmtHM, weekday, addDays, todayISO, fmtDur, monthDays } from '../time.js';
import { inArtifact } from '../platform.js';

const S = () => store.state;
const ORDEM = [1, 2, 3, 4, 5, 6, 0];

function proximaSegundaDoMes() {
  const t = new Date();
  const d = `${t.getMonth() === 11 ? t.getFullYear() + 1 : t.getFullYear()}-${String(((t.getMonth() + 1) % 12) + 1).padStart(2, '0')}-01`;
  return addDays(d, (8 - weekday(d)) % 7);
}

function configPadrao() {
  const st = S();
  return {
    inicio: proximaSegundaDoMes(),
    semanas: 4,
    regime: 'auto',
    act8h24: false,
    transicao: { ...TRANSICAO },
    funcionamento: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, { aberto: w !== 0, abre: w === 6 ? '08:00' : '08:00', fecha: w === 6 ? '18:00' : '20:00', nivel: { 1: 2, 2: 2, 3: 3, 4: 3, 5: 4, 6: 5, 0: 1 }[w] }])),
    especiais: [],
    abrirFeriados: false,
    equipeIds: st.funcionarios.map((f) => f.id),
    naoDomingo: [],
    vagas: 0,
    minimoSimultaneo: 1,
    pessoasPorNivel: [2, 3, 4, 5, 6],
    intervalo: 60,
    domingoCadaSemanas: 3,
    maxConsecutivos: 6,
    folgasConsecutivas: true,
    seed: 1,
  };
}

const cfgAtual = () => {
  const st = S();
  st.gerador = { ...configPadrao(), ...(st.gerador || {}) };
  return st.gerador;
};

function montarCfg(c) {
  const st = S();
  const equipe = st.funcionarios.filter((f) => c.equipeIds.includes(f.id)).map((f) => ({ id: f.id, nome: f.nome.replace(/\s*\(exemplo\)/, ''), naoDomingo: c.naoDomingo.includes(f.id) }));
  for (let i = 1; i <= (Number(c.vagas) || 0); i++) equipe.push({ id: `vaga${i}`, nome: `Nova contratação ${i}`, vaga: true });
  const fim = addDays(c.inicio, c.semanas * 7);
  const feriados = [];
  for (let d = c.inicio; d < fim; d = addDays(d, 1)) if (findHoliday(d, st.feriados)) feriados.push(d);
  return { ...c, equipe, feriados, interjornada: 660, historico: {} };
}

const corNivel = (n) => `lv${n}`;
const cellTurno = (a) => {
  if (a.tipo === 'T') return `<td class="tt t-${a.turno[0]}" title="${esc(a.nomeTurno)}: ${a.periodos.map((p) => p.join('–')).join(' / ')} (${fmtDur(a.minutos)})"><b>${a.turno}</b><small>${fmtHM(a.inicio).slice(0, 5)}–${fmtHM(a.fim).slice(0, 5)}</small></td>`;
  if (a.tipo === 'FE') return `<td class="tt t-fe" title="Fechado${a.dsr ? ' — descanso semanal' : ''}">${a.dsr ? 'DSR' : '·'}</td>`;
  return `<td class="tt t-off" title="${a.dsr ? 'Descanso semanal remunerado' : 'Folga'}${a.motivo ? ' (11h entre jornadas)' : ''}">${a.dsr ? 'DSR' : 'F'}</td>`;
};

export function gerador(el, { render }) {
  const st = S();
  const c = cfgAtual();
  const reg = c.regime === 'auto' ? regimeParaData(addDays(c.inicio, -((weekday(c.inicio) + 6) % 7)), c.transicao) : REGIMES[c.regime];
  el.innerHTML = `
  <div class="card no-print"><div class="card-head"><div><h2>Gerador de escala</h2><small>Monta a escala de trabalho a partir do horário de funcionamento, do movimento de cada dia e da equipe, respeitando os limites legais.</small></div>
    <div class="row"><button class="btn" id="padrao">Restaurar padrões</button><button class="btn primary" id="gerar">⚙ Gerar escala</button></div></div>
  <div class="grid g3">
    <fieldset><legend>Período e regras legais</legend>
      <div class="grid g2"><div class="field"><label>Início (segunda-feira)</label><input type="date" id="g_inicio" value="${c.inicio}"></div>
      <div class="field"><label>Semanas</label><select id="g_semanas">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option ${n === Number(c.semanas) ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
      <div class="field"><label>Regime legal</label><select id="g_regime"><option value="auto" ${c.regime === 'auto' ? 'selected' : ''}>Automático pela data — ${esc(reg.nome)}</option>${Object.values(REGIMES).map((r) => `<option value="${r.id}" ${c.regime === r.id ? 'selected' : ''}>${esc(r.nome)}</option>`).join('')}</select>
        <div class="hint">${esc(reg.base)}. Divisor ${reg.divisor}.</div></div>
      <label class="check"><input type="checkbox" id="g_act" ${c.act8h24 ? 'checked' : ''}> Há ACT/CCT autorizando 8h24 diárias (completa 42h em 5 dias na transição)</label>
      <details style="margin-top:.6rem"><summary style="cursor:pointer">Datas da transição (EC 141/2026)</summary><div class="grid g2" style="margin-top:.5rem">
        <div class="field"><label>Início das 42h</label><input type="date" id="g_t42" value="${c.transicao.ec42}"></div><div class="field"><label>Início das 40h</label><input type="date" id="g_t40" value="${c.transicao.ec40}"></div></div>
        <div class="hint">Fontes divergem entre 16 e 17/12/2026; a CNC pediu ao STF o adiamento. Confira o texto oficial e ajuste aqui se necessário.</div></details>
    </fieldset>
    <fieldset><legend>Descansos e limites</legend>
      <div class="grid g2"><div class="field"><label>Domingo de folga a cada (semanas)</label><input type="number" min="1" max="8" id="g_dom" value="${c.domingoCadaSemanas}"><div class="hint">3 no comércio (Lei 10.101/2000 art. 6º); 7 nas demais atividades (escala de revezamento, CLT art. 67 par. único).</div></div>
      <div class="field"><label>Máximo de dias seguidos</label><input type="number" min="1" max="6" id="g_seq" value="${c.maxConsecutivos}"><div class="hint">Descanso antes do 7º dia (OJ 410 SDI-1).</div></div></div>
      <div class="field"><label>Intervalo intrajornada (min)</label><input type="number" min="30" id="g_int" value="${c.intervalo}"><div class="hint">Mínimo 60 min acima de 6h (CLT art. 71); 30 min só com norma coletiva (art. 611-A III). Descanso entre jornadas: 11h (art. 66).</div></div>
      <label class="check"><input type="checkbox" id="g_cons" ${c.folgasConsecutivas ? 'checked' : ''}> Preferir as duas folgas em dias seguidos</label>
      <label class="check" style="margin-top:.4rem"><input type="checkbox" id="g_fer" ${c.abrirFeriados ? 'checked' : ''}> Funcionar nos feriados cadastrados (comércio: exige CCT — Lei 10.101 art. 6º-A)</label>
    </fieldset>
    <fieldset><legend>Equipe e cobertura</legend>
      <div style="max-height:170px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:.4rem .6rem;margin-bottom:.6rem">
        ${st.funcionarios.map((f) => `<div class="row" style="justify-content:space-between"><label class="check"><input type="checkbox" data-eq="${f.id}" ${c.equipeIds.includes(f.id) ? 'checked' : ''}> ${esc(f.nome)}</label><label class="check" title="Não pode trabalhar aos domingos"><input type="checkbox" data-nd="${f.id}" ${c.naoDomingo.includes(f.id) ? 'checked' : ''}> <small>sem domingo</small></label></div>`).join('') || '<small>Nenhum funcionário cadastrado — use “contratações a simular”.</small>'}
      </div>
      <div class="grid g2"><div class="field"><label>Contratações a simular</label><input type="number" min="0" id="g_vagas" value="${c.vagas}"></div>
      <div class="field"><label>Mínimo de pessoas presentes</label><input type="number" min="1" id="g_min" value="${c.minimoSimultaneo}"><div class="hint">Em cada turno, durante todo o horário aberto.</div></div></div>
      <label>Pessoas escaladas no dia, por nível de movimento</label>
      <div class="row" style="gap:.35rem">${[1, 2, 3, 4, 5].map((n) => `<div style="text-align:center"><span class="lvchip ${corNivel(n)}">${n}</span><input class="t" type="number" min="0" data-ppn="${n - 1}" value="${c.pessoasPorNivel[n - 1]}" style="width:3.6rem;margin-top:.2rem"></div>`).join('')}<button class="btn sm" id="sugPPN" title="Distribui a equipe disponível conforme os níveis">Sugerir</button></div>
    </fieldset>
  </div>
  <fieldset><legend>Funcionamento e movimento por dia da semana</legend>
    <div class="table-wrap" style="max-height:none"><table><thead><tr><th>Dia</th><th class="c">Aberto</th><th class="c">Abre</th><th class="c">Fecha</th><th>Movimento (1 = muito tranquilo · 5 = pico)</th><th class="n">Pessoas no dia</th></tr></thead><tbody>
    ${ORDEM.map((w) => { const f = c.funcionamento[w]; return `<tr data-w="${w}"><td><b>${WEEKDAYS[w]}</b></td><td class="c"><input type="checkbox" data-k="aberto" ${f.aberto ? 'checked' : ''}></td>
      <td class="c"><input class="t" data-k="abre" value="${f.abre}"></td><td class="c"><input class="t" data-k="fecha" value="${f.fecha}"></td>
      <td><div class="row" style="gap:.3rem">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="lvbtn ${corNivel(n)} ${Number(f.nivel) === n ? 'on' : ''}" data-nivel="${n}" title="${NIVEIS[n]}">${n}</button>`).join('')}<small class="muted" style="margin-left:.3rem">${NIVEIS[f.nivel]}</small></div></td>
      <td class="n">${f.aberto ? c.pessoasPorNivel[f.nivel - 1] : '—'}</td></tr>`; }).join('')}
    </tbody></table></div>
    <div style="margin-top:.8rem"><div class="row"><b>Datas especiais</b><small class="muted">(véspera de feriado, Black Friday, inventário, dia fechado…)</small><span class="spacer"></span><button class="btn sm" id="addEsp">+ Data especial</button></div>
    <div id="esp">${c.especiais.map((e, i) => `<div class="row" style="margin-top:.4rem" data-esp="${i}"><input type="date" data-ek="data" value="${e.data}" style="width:auto">
      <select data-ek="modo" style="width:auto"><option value="nivel" ${!e.fechado ? 'selected' : ''}>Movimento</option><option value="fechado" ${e.fechado ? 'selected' : ''}>Fechado</option></select>
      ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="lvbtn ${corNivel(n)} ${Number(e.nivel) === n && !e.fechado ? 'on' : ''}" data-enivel="${n}">${n}</button>`).join('')}
      <input class="t" data-ek="abre" value="${e.abre || ''}" placeholder="abre"><input class="t" data-ek="fecha" value="${e.fecha || ''}" placeholder="fecha"><button type="button" class="btn sm danger" data-rmesp="${i}">×</button></div>`).join('') || '<small class="muted">Nenhuma.</small>'}</div></div>
  </fieldset></div>
  <div id="resultado"></div>`;

  const ler = () => {
    c.inicio = $('#g_inicio', el).value || c.inicio;
    c.semanas = Number($('#g_semanas', el).value);
    c.regime = $('#g_regime', el).value;
    c.act8h24 = $('#g_act', el).checked;
    c.transicao = { ec42: $('#g_t42', el).value || TRANSICAO.ec42, ec40: $('#g_t40', el).value || TRANSICAO.ec40 };
    c.domingoCadaSemanas = Number($('#g_dom', el).value) || 3;
    c.maxConsecutivos = Math.min(6, Number($('#g_seq', el).value) || 6);
    c.intervalo = Number($('#g_int', el).value) || 60;
    c.folgasConsecutivas = $('#g_cons', el).checked;
    c.abrirFeriados = $('#g_fer', el).checked;
    c.vagas = Number($('#g_vagas', el).value) || 0;
    c.minimoSimultaneo = Number($('#g_min', el).value) || 1;
    c.equipeIds = $$('[data-eq]', el).filter((x) => x.checked).map((x) => x.dataset.eq);
    c.naoDomingo = $$('[data-nd]', el).filter((x) => x.checked).map((x) => x.dataset.nd);
    c.pessoasPorNivel = $$('[data-ppn]', el).map((x) => Number(x.value) || 0);
    $$('tr[data-w]', el).forEach((tr) => {
      const f = c.funcionamento[tr.dataset.w];
      f.aberto = tr.querySelector('[data-k=aberto]').checked;
      f.abre = tr.querySelector('[data-k=abre]').value;
      f.fecha = tr.querySelector('[data-k=fecha]').value;
    });
    $$('[data-esp]', el).forEach((row) => {
      const e = c.especiais[row.dataset.esp];
      e.data = row.querySelector('[data-ek=data]').value;
      e.fechado = row.querySelector('[data-ek=modo]').value === 'fechado';
      e.abre = row.querySelector('[data-ek=abre]').value || undefined;
      e.fecha = row.querySelector('[data-ek=fecha]').value || undefined;
    });
    store.save();
  };

  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.nivel) {
      ler();
      c.funcionamento[b.closest('tr').dataset.w].nivel = Number(b.dataset.nivel);
      store.save();
      render();
    }
    if (b.dataset.enivel) {
      ler();
      const e = c.especiais[b.closest('[data-esp]').dataset.esp];
      e.nivel = Number(b.dataset.enivel);
      e.fechado = false;
      store.save();
      render();
    }
    if (b.id === 'addEsp') {
      ler();
      c.especiais.push({ data: c.inicio, nivel: 5 });
      store.save();
      render();
    }
    if (b.dataset.rmesp) {
      ler();
      c.especiais.splice(Number(b.dataset.rmesp), 1);
      store.save();
      render();
    }
    if (b.id === 'sugPPN') {
      ler();
      const n = c.equipeIds.length + c.vagas;
      const reg2 = c.regime === 'auto' ? regimeParaData(c.inicio, c.transicao) : REGIMES[c.regime];
      const diasTrab = 7 - reg2.folgasSemana;
      const abertos = Object.values(c.funcionamento).filter((f) => f.aberto);
      const somaNiveis = abertos.reduce((s, f) => s + Number(f.nivel), 0) || 1;
      const capacidade = n * Math.min(diasTrab, abertos.length);
      // pessoas por nível proporcionais ao nível, usando toda a capacidade semanal da equipe
      const piso = Math.min(c.minimoSimultaneo * 2, n);
      const ppn = [1, 2, 3, 4, 5].map((lv) => Math.max(piso, Math.floor((capacidade * lv) / somaNiveis)));
      const demanda = () => abertos.reduce((t, f) => t + ppn[f.nivel - 1], 0);
      // não pedir mais do que a equipe consegue cobrir na semana
      for (let guard = 0; demanda() > capacidade && guard < 200; guard++) {
        const i = ppn.reduce((m, v, k) => (v > piso && v >= ppn[m] ? k : m), 0);
        if (ppn[i] <= piso) break;
        ppn[i]--;
      }
      c.pessoasPorNivel = ppn;
      store.save();
      render();
      toast('Pessoas por nível sugeridas a partir da equipe e do movimento');
    }
    if (b.id === 'padrao') {
      if (!(await confirmBox('Restaurar os parâmetros padrão do gerador?'))) return;
      st.gerador = configPadrao();
      store.save();
      render();
    }
    if (b.id === 'gerar' || b.id === 'outra') {
      ler();
      if (b.id === 'outra') c.seed = (Number(c.seed) || 1) + 1;
      store.save();
      mostrar();
    }
  });
  el.addEventListener('change', (ev) => {
    if (ev.target.closest('fieldset')) ler();
    if (ev.target.id === 'g_regime' || ev.target.id === 'g_inicio' || ev.target.dataset.k === 'aberto' || ev.target.dataset.ppn !== undefined) render();
  });

  function mostrar() {
    const cfg = montarCfg(c);
    if (!cfg.equipe.length) return toast('Selecione a equipe ou informe contratações a simular', 'err');
    const r = gerarEscala(cfg);
    const res = $('#resultado', el);
    const semanas = Array.from({ length: c.semanas }, (_, k) => r.datas.slice(k * 7, k * 7 + 7));
    const horas = Object.values(r.resumo).flatMap((x) => x.horasSemana);
    const atendidos = r.datas.filter((d) => r.dias[d].aberto && r.dias[d].alocadas >= r.dias[d].necessarias).length;
    const abertos = r.datas.filter((d) => r.dias[d].aberto).length;
    const legenda = [];
    const vistos = new Set();
    r.datas.forEach((d) => [...r.dias[d].turnos.base, r.dias[d].turnos.extra].filter(Boolean).forEach((t) => {
      const k = `${t.codigo}${t.inicio}${t.fim}`;
      if (!vistos.has(k)) {
        vistos.add(k);
        legenda.push(`<span class="tt t-${t.codigo[0]}" style="display:inline-block;padding:.15rem .45rem;border-radius:6px;margin:.15rem">${t.codigo} ${t.nome}: ${fmtHM(t.inicio)}–${fmtHM(t.fim)} (${fmtDur(t.trabalho)}${t.intervalo ? ` + ${t.intervalo} min de intervalo` : ''})</span>`);
      }
    }));
    const slotsHoras = [];
    const minAbre = Math.min(...r.datas.filter((d) => r.dias[d].aberto).map((d) => r.dias[d].abre));
    const maxFecha = Math.max(...r.datas.filter((d) => r.dias[d].aberto).map((d) => r.dias[d].fecha));
    for (let t = minAbre; t < maxFecha; t += 60) slotsHoras.push(t);
    res.innerHTML = `
    <div class="grid g4" style="margin-bottom:1rem">
      <div class="kpi"><div class="lbl">Regime aplicado</div><div class="val" style="font-size:1.05rem">${esc(r.regime.nome)}</div><div class="sub">Jornada diária ${fmtDur(r.jornada)} · divisor ${r.regime.divisor}</div></div>
      <div class="kpi"><div class="lbl">Quadro necessário</div><div class="val" style="color:${r.quadroNecessario > cfg.equipe.length ? 'var(--bad)' : 'var(--ok)'}">${r.quadroNecessario}</div><div class="sub">equipe na escala: ${cfg.equipe.length}</div></div>
      <div class="kpi"><div class="lbl">Dias com demanda atendida</div><div class="val">${atendidos}/${abertos}</div><div class="sub">conforme o nível de movimento</div></div>
      <div class="kpi"><div class="lbl">Horas por pessoa/semana</div><div class="val">${fmtDur(Math.min(...horas))}–${fmtDur(Math.max(...horas))}</div><div class="sub">limite ${r.regime.limiteSemanal / 60}h · ${r.regime.folgasSemana} descanso(s)/semana</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>Alertas</h3>${r.alertas.map((a) => `<div class="alert ${a.nivel}"><b>${esc(a.titulo)}</b>${esc(a.detalhe)}</div>`).join('') || '<p class="muted">Nenhum alerta: escala dentro das regras e da demanda. ✔</p>'}</div>
      <div class="card"><h3>Sugestões</h3>${r.sugestoes.map((s) => `<div class="alert sug"><b>${esc(s.titulo)}</b>${esc(s.detalhe)}</div>`).join('') || '<p class="muted">Sem sugestões.</p>'}</div>
    </div>
    <div class="card"><div class="card-head"><h2>Escala ${fmtDate(r.datas[0])} a ${fmtDate(r.datas[r.datas.length - 1])}</h2>
      <div class="row no-print"><button class="btn" id="outra">↻ Outra opção</button><button class="btn" id="csvEsc">Exportar CSV</button><button class="btn" id="htmlEsc">Baixar para imprimir</button><button class="btn primary" id="aplicar">Aplicar como jornada prevista</button></div></div>
      <div style="margin-bottom:.6rem">${legenda.join('')}<span class="tt t-off" style="display:inline-block;padding:.15rem .45rem;border-radius:6px;margin:.15rem">F folga</span><span class="tt t-off" style="display:inline-block;padding:.15rem .45rem;border-radius:6px;margin:.15rem">DSR descanso semanal remunerado</span></div>
      <div class="table-wrap" style="max-height:none"><table class="escala"><thead><tr><th>Colaborador</th>${r.datas.map((d) => `<th class="c ${weekday(d) === 1 ? 'wk' : ''}">${WEEKDAYS_SHORT[weekday(d)]}<br>${d.slice(8)}/${d.slice(5, 7)}</th>`).join('')}<th class="n">Horas/sem.</th></tr></thead><tbody>
      ${cfg.equipe.map((e) => `<tr><td style="white-space:nowrap"><b>${esc(e.nome)}</b>${e.vaga ? ' <span class="badge warn">simulação</span>' : ''}${e.naoDomingo ? ' <span class="badge gray">sem domingo</span>' : ''}</td>${r.datas.map((d) => cellTurno(r.alocacao[e.id][d])).join('')}<td class="n" style="white-space:nowrap">${r.resumo[e.id].horasSemana.map((h) => fmtDur(h)).join(' · ')}</td></tr>`).join('')}
      </tbody><tfoot>
        <tr><td>Movimento</td>${r.datas.map((d) => `<td class="c">${r.dias[d].aberto ? `<span class="lvchip ${corNivel(r.dias[d].nivel)}">${r.dias[d].nivel}</span>` : (r.dias[d].feriado ? 'feriado' : 'fechado')}</td>`).join('')}<td></td></tr>
        <tr><td>Necessárias</td>${r.datas.map((d) => `<td class="c">${r.dias[d].aberto ? r.dias[d].necessarias : ''}</td>`).join('')}<td></td></tr>
        <tr><td>Escaladas</td>${r.datas.map((d) => `<td class="c ${r.dias[d].aberto && r.dias[d].alocadas < r.dias[d].necessarias ? 'neg' : ''}">${r.dias[d].aberto ? r.dias[d].alocadas : ''}</td>`).join('')}<td></td></tr>
      </tfoot></table></div></div>
    <div class="card"><h3>Pessoas presentes por horário</h3><p class="hint">Contagem a cada hora, descontados os intervalos. Vermelho: abaixo do mínimo de ${cfg.minimoSimultaneo}.</p>
      <div class="table-wrap" style="max-height:420px"><table class="heat"><thead><tr><th>Dia</th>${slotsHoras.map((t) => `<th class="c">${fmtHM(t).slice(0, 2)}h</th>`).join('')}</tr></thead><tbody>
      ${r.datas.filter((d) => r.dias[d].aberto).map((d) => `<tr><td style="white-space:nowrap">${WEEKDAYS_SHORT[weekday(d)]} ${fmtDate(d).slice(0, 5)} <span class="lvchip ${corNivel(r.dias[d].nivel)}">${r.dias[d].nivel}</span></td>${slotsHoras.map((t) => {
        const c2 = r.dias[d].cobertura.find((x) => x.t === t);
        if (!c2) return '<td></td>';
        const n = Math.min(...r.dias[d].cobertura.filter((x) => x.t >= t && x.t < t + 60).map((x) => x.n));
        const max = Math.max(...r.dias[d].cobertura.map((x) => x.n)) || 1;
        return `<td class="c" style="background:${n < cfg.minimoSimultaneo ? 'var(--bad-bg)' : `rgba(0,74,173,${0.08 + (0.6 * n) / max})`};color:${n < cfg.minimoSimultaneo ? 'var(--bad)' : n / max > 0.6 ? '#fff' : 'inherit'}">${n}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div></div>`;

    $('#outra', res).addEventListener('click', () => {
      c.seed = (Number(c.seed) || 1) + 1;
      store.save();
      mostrar();
    });
    $('#csvEsc', res).addEventListener('click', () => {
      const head = ['Colaborador', ...r.datas.map((d) => `${WEEKDAYS_SHORT[weekday(d)]} ${fmtDate(d)}`)];
      const rows = cfg.equipe.map((e) => [e.nome, ...r.datas.map((d) => {
        const a = r.alocacao[e.id][d];
        return a.tipo === 'T' ? a.periodos.map((p) => p.join('-')).join(' ') : a.dsr ? 'DSR' : a.tipo === 'FE' ? 'Fechado' : 'Folga';
      })]);
      download(`escala-${r.datas[0]}.csv`, csv([head, ...rows, ['Movimento', ...r.datas.map((d) => (r.dias[d].aberto ? r.dias[d].nivel : ''))], ['Necessárias', ...r.datas.map((d) => r.dias[d].necessarias || '')], ['Escaladas', ...r.datas.map((d) => r.dias[d].alocadas || '')]]), 'text/csv');
    });
    $('#htmlEsc', res).addEventListener('click', async () => {
      let css = '';
      try {
        css = await (await fetch('css/app.css')).text();
      } catch {
        /* sem estilos */
      }
      const clone = res.cloneNode(true);
      clone.querySelectorAll('.no-print').forEach((n) => n.remove());
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Escala ${fmtDate(r.datas[0])}</title><style>${css}</style><style>@page{size:A4 landscape;margin:8mm}</style></head><body onload="setTimeout(()=>print(),300)"><div class="content"><h1>${esc(st.empresa.nome)} — Escala de trabalho</h1>${clone.innerHTML}</div></body></html>`;
      download(`escala-${r.datas[0]}.html`, html, 'text/html');
    });
    $('#aplicar', res).addEventListener('click', async () => {
      const reais = cfg.equipe.filter((e) => !e.vaga);
      if (!reais.length) return toast('Só há contratações simuladas nesta escala', 'err');
      if (!(await confirmBox(`Aplicar a escala de ${fmtDate(r.datas[0])} a ${fmtDate(r.datas[r.datas.length - 1])} como jornada prevista de ${reais.length} funcionário(s)? Ela passa a valer na apuração desses dias, no lugar da jornada ou escala cadastrada.`, 'Aplicar'))) return;
      st.planejado ||= {};
      for (const e of reais) {
        st.planejado[e.id] ||= {};
        Object.assign(st.planejado[e.id], r.planejado[e.id]);
      }
      store.log('Escala gerada aplicada', `${reais.length} funcionário(s), ${fmtDate(r.datas[0])} a ${fmtDate(r.datas[r.datas.length - 1])} (${r.regime.nome})`);
      store.save();
      toast('Escala aplicada — veja no cartão de ponto e na apuração');
    });
    res.scrollIntoView({ behavior: 'smooth' });
  }
}

export { uid, todayISO, monthDays };
