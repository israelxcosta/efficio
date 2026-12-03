import { store, uid } from '../store.js';
import { ctx } from '../context.js';
import { esc, toast, $, $$, dur, confirmBox, monthOptions } from '../ui.js';
import { computeMonth, expectedFor, rulesFor } from '../engine.js';
import { parseTimesheetText, parseAFD, mergeNightShifts, parseExpediente, periodFromFilename } from '../parser.js';
import { extractText, referenceImages } from '../ocr.js';
import { WEEKDAYS, WEEKDAYS_SHORT, fmtDate, parseHM, fmtHM, monthDays, weekday, MONTHS } from '../time.js';
import { editAusencia, perText, lancarOcorrencia } from './cadastros.js';

const S = () => store.state;
/** Imagem de referência exibida ao lado do cartão (foto ou PDF escaneado), mantida durante a sessão. */
export const referencia = { urls: [], nome: '', zoom: 100 };
const norm = (t) => {
  const m = parseHM(t);
  return m === null ? '' : fmtHM(m);
};
export const previstoText = (exp) => {
  if (exp.tipo === 'feriado') return `🎉 ${exp.feriado}`;
  if (exp.tipo === 'abono') return `🩺 ${exp.ausencia?.tipo || 'Abono'}`;
  if (exp.tipo === 'dsr') return 'DSR';
  if (exp.tipo === 'folga') return 'Folga';
  return exp.periodos.map((p) => p.join('–')).join(' ') + (exp.abonoMin ? ` · abono ${dur(exp.abonoMin)}` : '');
};
const rowClass = (d) => [d.futuro ? 'future' : '', d.exp.tipo === 'feriado' ? 'holiday' : '', d.exp.tipo === 'abono' ? 'abono' : '', ['dsr', 'folga'].includes(d.exp.tipo) ? 'weekend' : ''].join(' ');
const alertIcons = (d) => (d.alertas?.length ? `<span title="${esc(d.alertas.map((a) => a.msg).join('\n'))}" class="badge ${d.alertas.some((a) => ['INTRA_SUPRIMIDO', 'INTERJORNADA', 'JORNADA_EXCESSIVA'].includes(a.codigo)) ? 'bad' : 'warn'}">⚠ ${d.alertas.length}</span>` : '');

// ---------------------------------------------------------------- Cartão de ponto
export function cartao(el, { render, go }) {
  const st = S();
  const emp = ctx.employee();
  if (!emp) {
    el.innerHTML = `<div class="card empty">Cadastre um funcionário para lançar o cartão de ponto.<br><br><a class="btn primary" href="#funcionarios">Ir para funcionários</a></div>`;
    return;
  }
  const { year, month } = ctx;
  st.ponto[emp.id] ||= {};
  const P = st.ponto[emp.id];
  const dates = monthDays(year, month);
  const maxPunch = Math.max(6, ...dates.map((d) => P[d]?.marcacoes?.length || 0));
  const nCols = Math.min(10, maxPunch + (maxPunch % 2));
  const vinc = emp.escalaId ? `Escala ${st.escalas.find((e) => e.id === emp.escalaId)?.nome}` : `Jornada ${st.jornadas.find((j) => j.id === emp.jornadaId)?.nome}`;
  const regra = rulesFor(emp, st);

  el.innerHTML = `<div class="card no-print"><div class="row">
      <div><h2 style="margin:0">${esc(emp.nome)}</h2><small>${esc(vinc)} · Regra: ${esc(regra.nome)} · ${MONTHS[month - 1]}/${year}</small></div>
      <span class="spacer"></span>
      <button class="btn" id="fill" title="Preenche os dias de trabalho sem marcação com o horário previsto">Preencher vazios com o previsto</button>
      <button class="btn danger" id="clear">Limpar mês</button>
      <label class="btn" style="margin:0" title="Mostra a foto ou o PDF do cartão ao lado, para digitar">Imagem ao lado<input type="file" id="refFile" accept=".pdf,image/*" hidden></label>
      <button class="btn primary" id="apurar">Ver apuração →</button></div>
      ${st.apuracao?.[emp.id]?.[`${year}-${String(month).padStart(2, '0')}`] ? (() => { const pa = st.apuracao[emp.id][`${year}-${String(month).padStart(2, '0')}`]; return `<div class="alert info" style="margin:.7rem 0 0"><b>Período apurado: ${fmtDate(pa.inicio)} a ${fmtDate(pa.fim)}</b>Definido pelos arquivos importados — dias fora dele não são apurados nem viram falta. <button class="btn sm" id="mesInteiro" style="margin-left:.4rem">Apurar o mês inteiro</button></div>`; })() : ''}
      <p class="hint" style="margin:.6rem 0 0">Digite como numa planilha: <b>745</b> vira 07:45 e <b>1330</b> vira 13:30. <b>Enter</b> desce, <b>Tab</b> vai para a direita, <b>Shift+Tab</b> para a esquerda e as <b>setas</b> movem entre as células. Use o <b>+</b> da coluna Ocorrência para folga, atestado, abono ou falta. Jornadas que atravessam a meia-noite são lançadas no dia de início.</p></div>
    <div class="${referencia.urls.length ? 'cartao-ref' : ''}">
    <div class="card" style="padding:0;margin:0"><div class="table-wrap" style="max-height:none"><table id="grid"><thead><tr>
      <th>Data</th><th>Dia</th><th>Previsto</th>${Array.from({ length: nCols }, (_, i) => `<th class="c">${i % 2 ? 'S' : 'E'}${Math.floor(i / 2) + 1}</th>`).join('')}
      <th class="n">Trab.</th><th class="n">Extras</th><th class="n">Noturno</th><th class="n">Débito</th><th class="n">Intra sup.</th><th class="n">Inter sup.</th><th></th><th class="c">Ocorrência</th><th>Obs.</th></tr></thead>
      <tbody>${dates.map((d) => {
        const m = P[d]?.marcacoes || [];
        return `<tr data-d="${d}"><td>${fmtDate(d).slice(0, 5)}</td><td>${WEEKDAYS_SHORT[weekday(d)]}</td><td class="prev" style="white-space:nowrap;font-size:.78rem"></td>
        ${Array.from({ length: nCols }, (_, i) => `<td class="c"><input class="t" data-k="${i}" value="${esc(m[i] || '')}" inputmode="numeric" maxlength="5"></td>`).join('')}
        <td class="n c-trab"></td><td class="n c-ext"></td><td class="n c-not"></td><td class="n c-deb"></td><td class="n c-intra"></td><td class="n c-inter"></td><td class="c-al"></td><td class="c-oc" style="white-space:nowrap"></td>
        <td><input data-obs value="${esc(P[d]?.obs || '')}" style="min-width:120px;padding:.3rem .4rem"></td></tr>`;
      }).join('')}</tbody>
      <tfoot><tr><td colspan="${3 + nCols}">Totais do mês</td><td class="n" id="t-trab"></td><td class="n" id="t-ext"></td><td class="n" id="t-not"></td><td class="n" id="t-deb"></td><td class="n" id="t-intra"></td><td class="n" id="t-inter"></td><td colspan="3"></td></tr></tfoot>
    </table></div></div>
    ${referencia.urls.length ? `<aside class="ref-panel card no-print"><div class="row"><b style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(referencia.nome)}">${esc(referencia.nome)}</b><button type="button" class="btn sm" id="refClose" aria-label="Fechar imagem">×</button></div>
      <div class="row" style="margin:.4rem 0"><small>Zoom</small><input type="range" id="refZoom" min="60" max="300" step="10" value="${referencia.zoom}" style="flex:1"></div>
      <div class="ref-scroll">${referencia.urls.map((u, i) => `<img src="${u}" alt="Página ${i + 1} do cartão" style="width:${referencia.zoom}%">`).join('')}</div></aside>` : ''}
    </div>`;

  const recalc = () => {
    const m = computeMonth({ employee: emp, year, month, db: st });
    m.days.forEach((d) => {
      const tr = el.querySelector(`tr[data-d="${d.date}"]`);
      tr.className = rowClass(d);
      tr.querySelector('.prev').textContent = previstoText(d.exp);
      const set = (c, v) => (tr.querySelector(c).innerHTML = v);
      const aus = d.exp.ausencia;
      set('.c-oc', `${aus ? `<button type="button" class="badge ${aus.abona !== false ? 'ok' : 'bad'}" data-ocedit="${aus.id}" title="Editar ocorrência" style="border:0;cursor:pointer">${esc(aus.tipo.length > 18 ? `${aus.tipo.slice(0, 17)}…` : aus.tipo)}${aus.minutos ? ` ${dur(aus.minutos)}` : ''}</button> ` : ''}<button type="button" class="btn sm oc-add" data-oc="${d.date}" title="Lançar ocorrência (folga, atestado, abono…)" aria-label="Lançar ocorrência em ${fmtDate(d.date)}">+</button>`);
      if (d.futuro) {
        ['.c-trab', '.c-ext', '.c-not', '.c-deb', '.c-intra', '.c-inter', '.c-al'].forEach((c) => set(c, ''));
        return;
      }
      set('.c-trab', dur(d.trabalhado));
      set('.c-ext', d.extras ? `<span class="pos">${dur(d.extras)}</span>` : '—');
      set('.c-not', dur(d.noturno));
      set('.c-deb', d.debito ? `<span class="neg">${dur(d.debito)}</span>` : '—');
      set('.c-intra', d.intra.suprimido ? `<span class="neg">${dur(d.intra.suprimido)}</span>` : '—');
      set('.c-inter', d.inter.suprimido ? `<span class="neg">${dur(d.inter.suprimido)}</span>` : '—');
      set('.c-al', alertIcons(d) + (d.tolerancia && d.trabalhadoReal ? ' <span class="badge gray" title="Variação dentro da tolerância do art. 58 §1º">tol.</span>' : ''));
    });
    const t = m.totais;
    $('#t-trab', el).textContent = dur(t.trabalhado);
    $('#t-ext', el).textContent = dur(t.extras);
    $('#t-not', el).textContent = dur(t.noturno);
    $('#t-deb', el).textContent = dur(t.debito);
    $('#t-intra', el).textContent = dur(t.intraSuprimido);
    $('#t-inter', el).textContent = dur(t.interSuprimido);
  };
  recalc();

  const saveRow = (tr) => {
    const d = tr.dataset.d;
    const vals = $$('input[data-k]', tr).map((i) => i.value.trim()).filter(Boolean);
    const obs = tr.querySelector('[data-obs]').value.trim();
    const antes = JSON.stringify(P[d]?.marcacoes || []);
    if (!vals.length && !obs) delete P[d];
    else P[d] = { ...(P[d] || {}), marcacoes: vals, obs, origem: P[d]?.origem === 'importado' && antes === JSON.stringify(vals) ? 'importado' : 'manual' };
    if (antes !== JSON.stringify(vals)) store.log('Marcação alterada', `${emp.nome} ${fmtDate(d)}: ${JSON.parse(antes).join(' ') || '—'} → ${vals.join(' ') || '—'}`);
    store.save();
    recalc();
  };
  el.addEventListener('change', (e) => {
    const inp = e.target;
    if (inp.dataset.k !== undefined) {
      const v = inp.value.trim();
      if (v && parseHM(v) === null) {
        inp.style.borderColor = 'var(--bad)';
        toast(`Horário inválido: ${v}`, 'err');
        return;
      }
      inp.style.borderColor = '';
      inp.value = v ? norm(v) : '';
    }
    const tr = inp.closest('tr[data-d]');
    if (tr) saveRow(tr);
  });
  // navegação estilo planilha: Enter desce, Tab/Shift+Tab direita/esquerda, setas movem entre células
  const celulas = (tr) => [...tr.querySelectorAll('input[data-k], input[data-obs]')];
  el.addEventListener('focusin', (e) => {
    if (e.target.matches('#grid input')) e.target.select();
  });
  el.addEventListener('keydown', (e) => {
    const inp = e.target;
    if (!inp.matches('#grid input')) return;
    const rows = [...el.querySelectorAll('#grid tbody tr')];
    const r = rows.indexOf(inp.closest('tr'));
    const cs = celulas(rows[r]);
    const c = cs.indexOf(inp);
    const ir = (rr, cc) => {
      const row = rows[rr];
      if (!row) return;
      const alvo = celulas(row);
      alvo[Math.max(0, Math.min(cc, alvo.length - 1))]?.focus();
    };
    const tudo = inp.selectionStart === 0 && inp.selectionEnd === inp.value.length;
    const noInicio = tudo || (inp.selectionStart === 0 && inp.selectionEnd === 0);
    const noFim = tudo || (inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length);
    if (e.key === 'Enter') {
      e.preventDefault();
      ir(r + (e.shiftKey ? -1 : 1), c);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) (c > 0 ? ir(r, c - 1) : ir(r - 1, cs.length - 1));
      else (c < cs.length - 1 ? ir(r, c + 1) : ir(r + 1, 0));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      ir(r + 1, c);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      ir(r - 1, c);
    } else if (e.key === 'ArrowLeft' && noInicio && c > 0) {
      e.preventDefault();
      ir(r, c - 1);
    } else if (e.key === 'ArrowRight' && noFim && c < cs.length - 1) {
      e.preventDefault();
      ir(r, c + 1);
    }
  });
  $('#refFile', el).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      referencia.urls.forEach((u) => URL.revokeObjectURL(u));
      referencia.urls = await referenceImages(f);
      referencia.nome = f.name;
      if (!referencia.urls.length) toast('Escolha uma imagem ou PDF', 'err');
      render();
    } catch (err) {
      toast(`Não foi possível abrir o arquivo: ${err.message}`, 'err');
    }
  });
  $('#refClose', el)?.addEventListener('click', () => {
    referencia.urls.forEach((u) => URL.revokeObjectURL(u));
    referencia.urls = [];
    render();
  });
  $('#refZoom', el)?.addEventListener('input', (e) => {
    referencia.zoom = Number(e.target.value);
    $$('.ref-scroll img', el).forEach((i) => (i.style.width = `${referencia.zoom}%`));
  });
  $('#fill', el).addEventListener('click', () => {
    let n = 0;
    dates.forEach((d) => {
      const exp = expectedFor(d, emp, st);
      if (exp.tipo === 'trabalho' && !(P[d]?.marcacoes?.length)) {
        P[d] = { marcacoes: exp.periodos.flat(), origem: 'previsto' };
        n++;
      }
    });
    store.log('Preenchimento com jornada prevista', `${emp.nome} ${month}/${year}: ${n} dia(s)`);
    store.save();
    toast(`${n} dia(s) preenchido(s) — revise as marcações reais`);
    render();
  });
  $('#clear', el).addEventListener('click', async () => {
    if (!await confirmBox(`Apagar todas as marcações de ${MONTHS[month - 1]}/${year} de ${emp.nome}?`)) return;
    dates.forEach((d) => delete P[d]);
    store.log('Mês apagado', `${emp.nome} ${month}/${year}`);
    store.save();
    render();
  });
  el.addEventListener('click', (e) => {
    const add = e.target.closest('[data-oc]');
    if (add) return lancarOcorrencia(emp, add.dataset.oc, recalc);
    const ed = e.target.closest('[data-ocedit]');
    if (ed) editAusencia(st.ausencias.find((a) => a.id === ed.dataset.ocedit), recalc);
  });
  $('#mesInteiro', el)?.addEventListener('click', () => {
    delete st.apuracao[emp.id][`${year}-${String(month).padStart(2, '0')}`];
    store.log('Período apurado removido', `${emp.nome} ${month}/${year}`);
    store.save();
    render();
  });
  $('#apurar', el).addEventListener('click', () => go('apuracao'));
}

// ---------------------------------------------------------------- Importação
const isAFD = (txt) => {
  const lines = txt.split(/\r?\n/).filter((l) => l.trim());
  const hits = lines.filter((l) => /^\d{9}[37]/.test(l) && l.length >= 34).length;
  return lines.length > 0 && hits / lines.length > 0.5;
};
const digits = (s) => String(s || '').replace(/\D/g, '');

/** Período coberto pelo arquivo: o declarado no espelho ou do primeiro ao último dia lido. */
const cobertura = (p) => {
  if (p.periodo) return p.periodo;
  const ds = p.registros.map((r) => r.date).sort();
  return ds.length ? { inicio: ds[0], fim: ds[ds.length - 1] } : null;
};
/** Registra o período apurado por competência (une com importações anteriores, ex.: 1ª e 2ª quinzena). */
export function registrarPeriodo(empId, { inicio, fim }) {
  const st = S();
  st.apuracao ||= {};
  st.apuracao[empId] ||= {};
  let [y, m] = inicio.split('-').map(Number);
  for (;;) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    const last = monthDays(y, m).at(-1);
    const ini = inicio > `${ym}-01` ? inicio : `${ym}-01`;
    const end = fim < last ? fim : last;
    const cur = st.apuracao[empId][ym];
    st.apuracao[empId][ym] = cur ? { inicio: cur.inicio < ini ? cur.inicio : ini, fim: cur.fim > end ? cur.fim : end } : { inicio: ini, fim: end };
    if (fim <= last) break;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
}

export function importar(el, { render, go }) {
  const st = S();
  const state = { texto: '', metodo: '', arquivo: '', parsed: null, afd: null, file: null, expediente: null };
  el.innerHTML = `<div class="grid g2">
    <div class="card"><h2>1. Arquivo</h2>
      <div class="drop" id="drop"><div class="big">📄</div><b>Arraste o arquivo aqui ou clique para escolher</b><div class="hint">Leitura exata, sem IA: PDF gerado pelo sistema de ponto, AFD do relógio (Portaria 671/2021 ou 1510/2009), CSV ou TXT. Fotos e PDFs escaneados abrem ao lado do cartão de ponto para digitação.</div>
        <input type="file" id="file" accept=".pdf,image/*,.txt,.csv,.afd,.dat" hidden></div>
      <div id="status" style="margin-top:.8rem"></div>
    </div>
    <div class="card"><h2>2. Parâmetros</h2>
      <div class="field"><label>Funcionário de destino</label><select id="emp">${st.funcionarios.map((f) => `<option value="${f.id}" ${f.id === ctx.empId ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select><div class="hint">Se o arquivo trouxer CPF/PIS de um funcionário cadastrado, ele é selecionado automaticamente.</div></div>
      <div class="grid g3"><div class="field"><label>Mês de referência</label><select id="mes">${monthOptions(ctx.month)}</select></div>
        <div class="field"><label>Ano</label><input type="number" id="ano" value="${ctx.year}"></div>
        <div class="field"><label>Colunas de marcação</label><select id="maxm"><option value="">Automático</option><option>2</option><option>4</option><option>6</option><option>8</option></select></div></div>
      <div class="field" style="margin-top:.7rem"><label>Ao gravar</label><select id="modo"><option value="sobrescrever">Substituir as marcações dos dias importados</option><option value="vazios">Gravar apenas em dias ainda sem marcação</option></select></div>
      <p class="hint">O mês/ano informados (ou lidos do nome do arquivo, ex.: <code>MARIA_11-2026.pdf</code>) só são usados quando o cartão não indica o período. Todo o processamento ocorre no seu navegador.</p>
    </div></div>
    <div id="result"></div>`;

  const status = (html) => ($('#status', el).innerHTML = html);
  const drop = $('#drop', el);
  const input = $('#file', el);
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]);
  });
  input.addEventListener('change', () => input.files[0] && handle(input.files[0]));

  const progress = () => {
    let pct = 15;
    return (msg) => {
      pct = Math.min(95, pct + 5);
      const bar = el.querySelector('.progress i');
      if (bar) bar.style.width = `${pct}%`;
      const p = $('#prog', el);
      if (p) p.textContent = msg;
    };
  };
  const refs = () => ({ year: Number($('#ano', el).value), month: Number($('#mes', el).value) });

  async function handle(file) {
    state.arquivo = file.name;
    state.file = file;
    const comp = periodFromFilename(file.name);
    if (comp) {
      $('#mes', el).value = String(comp.month);
      $('#ano', el).value = String(comp.year);
    }
    status(`<b>${esc(file.name)}</b><div class="progress" style="margin-top:.4rem"><i style="width:15%"></i></div><small id="prog">Lendo…</small>`);
    try {
      const r = await extractText(file, { onProgress: progress() });
      state.texto = r.texto;
      state.metodo = r.metodo;
      status(`<b>${esc(file.name)}</b> <span class="badge ${r.texto ? 'ok' : 'warn'}">${{ pdf: 'Texto do PDF', texto: 'Arquivo de texto', escaneado: 'PDF escaneado — sem texto', imagem: 'Imagem — sem texto' }[r.metodo]}</span> <small>${r.paginas} página(s)</small>`);
      if (!r.texto) return semTexto();
      interpret();
    } catch (e) {
      console.error(e);
      status(`<span class="badge bad">Erro</span> ${esc(e.message)}`);
    }
  }

  function semTexto() {
    const res = $('#result', el);
    res.innerHTML = `<div class="card"><h2>3. Digitar com a imagem ao lado</h2>
      <p>Este arquivo é uma ${state.metodo === 'imagem' ? 'imagem' : 'digitalização (PDF escaneado)'} e não contém texto para leitura automática. Abra o cartão de ponto com o arquivo ao lado e digite as marcações — <b>745</b> vira 07:45, <b>Enter</b> desce e <b>Tab</b> avança.</p>
      <button class="btn primary" id="abrirRef">Abrir no cartão de ponto com a imagem ao lado</button></div>`;
    $('#abrirRef', res).addEventListener('click', async () => {
      referencia.urls.forEach((u) => URL.revokeObjectURL(u));
      referencia.urls = await referenceImages(state.file);
      referencia.nome = state.arquivo;
      Object.assign(ctx, { empId: $('#emp', el).value || ctx.empId, ...refs() });
      ctx.save();
      go('cartao');
    });
  }

  function identify() {
    const f = state.parsed.funcionario;
    const match = st.funcionarios.find((e) => (f.cpf && digits(e.cpf) === digits(f.cpf)) || (f.pis && digits(e.pis) === digits(f.pis)) || (f.matricula && e.matricula && e.matricula === f.matricula)
      || (f.nome && e.nome && e.nome.toLowerCase().replace(/\s*\(exemplo\)/, '').trim() === f.nome.toLowerCase().trim()));
    if (match) $('#emp', el).value = match.id;
    return match;
  }

  function interpret() {
    if (isAFD(state.texto)) {
      state.afd = parseAFD(state.texto);
      state.parsed = null;
      return showAFD();
    }
    state.afd = null;
    state.parsed = parseTimesheetText(state.texto, { ...refs(), maxMarcacoes: Number($('#maxm', el).value) || undefined });
    state.expediente = parseExpediente(state.texto);
    showParsed(identify());
  }

  function showParsed(match) {
    const p = state.parsed;
    const emp = st.funcionarios.find((e) => e.id === $('#emp', el).value);
    const res = $('#result', el);
    const f = p.funcionario;
    res.innerHTML = `<div class="card"><div class="card-head"><h2>3. Conferência (${p.registros.length} dia(s) reconhecido(s))</h2>
      <div class="row">${state.texto ? '<button class="btn" id="reint">↻ Reinterpretar texto</button>' : ''}<button class="btn primary" id="gravar" ${p.registros.length && emp ? '' : 'disabled'}>Gravar no cartão de ponto</button></div></div>
      <div class="row" style="margin-bottom:.6rem">
        ${f.nome ? `<span class="badge">Nome no arquivo: ${esc(f.nome)}</span>` : ''}${f.cpf ? `<span class="badge">CPF ${esc(f.cpf)}</span>` : ''}${f.pis ? `<span class="badge">PIS ${esc(f.pis)}</span>` : ''}
        ${p.periodo ? `<span class="badge">Período ${fmtDate(p.periodo.inicio)} a ${fmtDate(p.periodo.fim)}</span>` : ''}
        ${match ? `<span class="badge ok">Identificado: ${esc(match.nome)}</span>` : (f.cpf || f.nome ? '<span class="badge warn">Funcionário do arquivo não encontrado no cadastro — confira o destino</span>' : '')}
      </div>
      ${!match && f.nome ? `<div class="alert info"><b>Funcionário do arquivo não cadastrado</b>${esc(f.nome)}${f.cpf ? ` · CPF ${esc(f.cpf)}` : ''}${f.admissao ? ` · admissão ${fmtDate(f.admissao)}` : ''} <button class="btn sm" id="novoFunc" style="margin-left:.5rem">Cadastrar e usar como destino</button></div>` : ''}
      ${state.expediente ? `<div class="alert info"><b>Jornada encontrada no espelho</b>${esc(Object.entries(state.expediente.dias).map(([w, per]) => `${WEEKDAYS_SHORT[w]} ${per.map((x) => x.join('–')).join(' ')}`).join(' · '))}${state.expediente.preAssinalado ? ' · intervalo pré-assinalado' : ''}
        <button class="btn sm" id="criarJornada" style="margin-left:.5rem">Criar jornada e vincular ao funcionário</button></div>` : ''}
      ${p.avisos.map((a) => `<div class="alert medio">${esc(a)}</div>`).join('')}
      <div class="grid" style="grid-template-columns:minmax(0,3fr) minmax(0,2fr);align-items:start">
        <div><div class="table-wrap"><table><thead><tr><th class="c"><input type="checkbox" id="all" checked></th><th>Data</th><th>Dia</th><th>Previsto</th><th>Marcações (editáveis)</th><th>Ocorrência</th><th>Leitura</th></tr></thead><tbody>
        ${p.registros.map((r, i) => {
          const exp = emp ? expectedFor(r.date, emp, st) : null;
          return `<tr><td class="c"><input type="checkbox" data-inc="${i}" checked></td><td>${fmtDate(r.date)}</td><td>${WEEKDAYS_SHORT[weekday(r.date)]}</td><td style="font-size:.75rem;white-space:nowrap">${exp ? esc(previstoText(exp)) : ''}</td>
          <td><input data-m="${i}" value="${esc(r.marcacoes.join(' '))}" style="min-width:170px;font-variant-numeric:tabular-nums"></td><td>${r.ocorrencia ? `<span class="badge warn">${r.ocorrencia}</span>` : ''}</td>
          <td>${r.confianca === 'alta' ? '<span class="badge ok">OK</span>' : `<span class="badge warn" title="${esc(r.raw)}">Revisar</span>`}</td></tr>`;
        }).join('') || '<tr><td colspan="7" class="empty">Nada reconhecido. Ajuste o texto ao lado e clique em Reinterpretar.</td></tr>'}
        </tbody></table></div>
        <label class="check" style="margin-top:.7rem"><input type="checkbox" id="mkAus" checked> Lançar atestado/férias para dias com ocorrência ATESTADO ou FÉRIAS</label>
        ${p.registros.some((r) => ['FOLGA', 'DSR', 'COMPENSADO'].includes(r.ocorrencia)) ? '<label class="check" style="margin-top:.4rem"><input type="checkbox" id="mkFolga" checked> Lançar FOLGA/DSR escritos no cartão como folga compensatória quando caírem em dia previsto de trabalho (não gera falta)</label>' : ''}
        ${cobertura(p) ? `<label class="check" style="margin-top:.4rem"><input type="checkbox" id="soPeriodo" checked> Apurar só o período coberto pelo arquivo (${fmtDate(cobertura(p).inicio)} a ${fmtDate(cobertura(p).fim)}) — dias fora dele não viram falta</label>` : ''}</div>
        <div style="position:sticky;top:70px">
          ${state.texto ? `<details open><summary style="cursor:pointer"><b>Texto extraído</b> — corrija erros de leitura e clique em Reinterpretar</summary><textarea class="raw" id="txt">${esc(state.texto)}</textarea></details>` : ''}</div>
      </div></div>`;
    $('#reint', res)?.addEventListener('click', () => {
      state.texto = $('#txt', res).value;
      interpret();
    });
    $('#novoFunc', res)?.addEventListener('click', () => {
      const novo = { id: uid(), nome: f.nome, cpf: f.cpf || '', pis: f.pis || '', matricula: f.matricula || '', admissao: f.admissao || '', cargo: '', salario: 0, adicionaisFixos: 0, jornadaId: st.jornadas[0]?.id || '', escalaId: '', regraId: st.regras[0]?.id };
      st.funcionarios.push(novo);
      store.log('Inclusão de funcionário (importação)', novo.nome);
      store.save();
      $('#emp', el).insertAdjacentHTML('beforeend', `<option value="${novo.id}">${esc(novo.nome)}</option>`);
      $('#emp', el).value = novo.id;
      toast('Funcionário cadastrado — complete salário e regra em Funcionários');
      showParsed(novo);
    });
    $('#criarJornada', res)?.addEventListener('click', () => {
      const empSel = st.funcionarios.find((e) => e.id === $('#emp', el).value);
      const e = state.expediente;
      const dias = {};
      for (let w = 0; w < 7; w++) dias[w] = e.dias[w] ? { periodos: e.dias[w] } : { folga: true, ...(w === 0 ? { dsr: true } : {}) };
      const sem = Object.values(dias).reduce((t, d) => t + (d.folga ? 0 : d.periodos.reduce((a, [i, o]) => a + ((parseHM(o) - parseHM(i) + 1440) % 1440), 0)), 0);
      const nome = `Espelho: ${Object.keys(e.dias).map((w) => WEEKDAYS_SHORT[w]).join('/')} (${Math.floor(sem / 60)}h${String(sem % 60).padStart(2, '0')} semanais)`;
      const existente = st.jornadas.find((j) => JSON.stringify(j.dias) === JSON.stringify(dias));
      const jor = existente || { id: uid(), nome, divisor: Math.round((sem / 60) * 5) || 220, dias };
      if (!existente) st.jornadas.push(jor);
      if (empSel) {
        empSel.jornadaId = jor.id;
        empSel.escalaId = '';
        if (e.preAssinalado) {
          const regra = st.regras.find((r) => r.id === empSel.regraId);
          if (regra) regra.intrajornada = { ...(regra.intrajornada || {}), preAssinalado: true };
        }
      }
      store.log('Jornada criada a partir de espelho', `${jor.nome}${empSel ? ` → ${empSel.nome}` : ''}`);
      store.save();
      toast(existente ? `Jornada já existia — vinculada a ${empSel?.nome || ''}` : `Jornada criada${empSel ? ` e vinculada a ${empSel.nome}` : ''}`);
      showParsed(empSel);
    });
    $('#all', res).addEventListener('change', (e) => $$('[data-inc]', res).forEach((c) => (c.checked = e.target.checked)));
    $('#gravar', res)?.addEventListener('click', () => {
      const empSel = st.funcionarios.find((e) => e.id === $('#emp', el).value);
      if (!empSel) return toast('Selecione o funcionário', 'err');
      const modo = $('#modo', el).value;
      st.ponto[empSel.id] ||= {};
      let n = 0;
      let a = 0;
      let invalid = 0;
      p.registros.forEach((r, i) => {
        if (!res.querySelector(`[data-inc="${i}"]`).checked) return;
        const raw = res.querySelector(`[data-m="${i}"]`).value.split(/\s+/).filter(Boolean);
        const marc = raw.map(norm).filter(Boolean);
        invalid += raw.length - marc.length;
        if ($('#mkAus', res).checked && ['ATESTADO', 'FERIAS'].includes(r.ocorrencia) && !st.ausencias.some((x) => x.funcionarioId === empSel.id && x.inicio <= r.date && x.fim >= r.date)) {
          st.ausencias.push({ id: uid(), funcionarioId: empSel.id, tipo: r.ocorrencia === 'FERIAS' ? 'Férias' : 'Atestado médico', inicio: r.date, fim: r.date, abona: true, minutos: 0, obs: `Importado de ${state.arquivo}` });
          a++;
        }
        if ($('#mkFolga', res)?.checked && ['FOLGA', 'DSR', 'COMPENSADO'].includes(r.ocorrencia) && !marc.length && expectedFor(r.date, empSel, st).tipo === 'trabalho') {
          st.ausencias.push({ id: uid(), funcionarioId: empSel.id, tipo: 'Folga compensatória / banco de horas', inicio: r.date, fim: r.date, abona: true, minutos: 0, obs: `"${r.ocorrencia}" no cartão ${state.arquivo}` });
          a++;
        }
        if (!marc.length) return;
        if (modo === 'vazios' && st.ponto[empSel.id][r.date]?.marcacoes?.length) return;
        st.ponto[empSel.id][r.date] = { marcacoes: marc, origem: 'importado', arquivo: state.arquivo, obs: r.ocorrencia || '' };
        n++;
      });
      const cob = cobertura(p);
      if (cob && $('#soPeriodo', res)?.checked) registrarPeriodo(empSel.id, cob);
      store.log('Importação de cartão', `${empSel.nome}: ${n} dia(s) de ${state.arquivo} (${state.metodo})`);
      store.save();
      const first = p.registros[0]?.date;
      if (first) Object.assign(ctx, { empId: empSel.id, year: Number(first.slice(0, 4)), month: Number(first.slice(5, 7)) });
      ctx.save();
      toast(`${n} dia(s) gravado(s)${a ? `, ${a} ausência(s) lançada(s)` : ''}${invalid ? ` — ${invalid} horário(s) inválido(s) ignorado(s)` : ''}`);
      go('cartao');
    });
  }

  function showAFD() {
    const ids = Object.keys(state.afd);
    const res = $('#result', el);
    const findEmp = (id) => st.funcionarios.find((e) => (e.cpf && digits(e.cpf).padStart(12, '0') === id.padStart(12, '0')) || (e.pis && digits(e.pis).padStart(12, '0') === id.padStart(12, '0')));
    res.innerHTML = `<div class="card"><div class="card-head"><h2>3. Arquivo AFD — ${ids.length} trabalhador(es)</h2><button class="btn primary" id="gravarAfd">Gravar marcações</button></div>
      <label class="check" style="margin-bottom:.7rem"><input type="checkbox" id="noite" checked> Unir jornadas noturnas que terminam no dia seguinte</label>
      <div class="table-wrap"><table><thead><tr><th>CPF / PIS no arquivo</th><th>Dias</th><th>Marcações</th><th>Período</th><th>Funcionário</th></tr></thead><tbody>
      ${ids.map((id) => {
        const days = Object.keys(state.afd[id]).sort();
        const m = findEmp(id);
        return `<tr><td>${esc(id)}</td><td>${days.length}</td><td>${days.reduce((s, d) => s + state.afd[id][d].length, 0)}</td><td>${fmtDate(days[0])} a ${fmtDate(days[days.length - 1])}</td>
        <td><select data-afd="${esc(id)}"><option value="">— ignorar —</option>${st.funcionarios.map((f) => `<option value="${f.id}" ${m?.id === f.id ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select></td></tr>`;
      }).join('')}</tbody></table></div></div>`;
    $('#gravarAfd', res).addEventListener('click', () => {
      const modo = $('#modo', el).value;
      let n = 0;
      $$('[data-afd]', res).forEach((sel) => {
        if (!sel.value) return;
        let map = state.afd[sel.dataset.afd];
        if ($('#noite', res).checked) map = mergeNightShifts(map);
        st.ponto[sel.value] ||= {};
        Object.entries(map).forEach(([d, marc]) => {
          if (modo === 'vazios' && st.ponto[sel.value][d]?.marcacoes?.length) return;
          st.ponto[sel.value][d] = { marcacoes: marc, origem: 'importado', arquivo: state.arquivo };
          n++;
        });
      });
      store.log('Importação AFD', `${n} dia(s) de ${state.arquivo}`);
      store.save();
      toast(`${n} dia(s) gravado(s)`);
      render();
    });
  }
}
