import { store, uid } from '../store.js';
import { ctx } from '../context.js';
import { esc, toast, $, $$, dur, confirmBox, monthOptions } from '../ui.js';
import { computeMonth, expectedFor, rulesFor } from '../engine.js';
import { parseTimesheetText, parseAFD, mergeNightShifts } from '../parser.js';
import { extractText } from '../ocr.js';
import { WEEKDAYS_SHORT, fmtDate, parseHM, fmtHM, monthDays, weekday, MONTHS } from '../time.js';
import { editAusencia, perText } from './cadastros.js';

const S = () => store.state;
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
    el.innerHTML = `<div class="card empty">Cadastre um funcionário para lançar o cartão de ponto.<br><br><a class="btn primary" href="#/funcionarios">Ir para funcionários</a></div>`;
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
      <button class="btn" id="aus">+ Atestado / ausência</button>
      <button class="btn danger" id="clear">Limpar mês</button>
      <a class="btn" href="#/importar">📥 Importar arquivo</a>
      <button class="btn primary" id="apurar">Ver apuração →</button></div>
      <p class="hint" style="margin:.6rem 0 0">Digite os horários (ex.: 0800 ou 8:00) — o cálculo é refeito ao sair do campo. Enter avança para o próximo campo. Jornadas que atravessam a meia-noite são lançadas no dia de início.</p></div>
    <div class="card" style="padding:0"><div class="table-wrap" style="max-height:none"><table id="grid"><thead><tr>
      <th>Data</th><th>Dia</th><th>Previsto</th>${Array.from({ length: nCols }, (_, i) => `<th class="c">${i % 2 ? 'S' : 'E'}${Math.floor(i / 2) + 1}</th>`).join('')}
      <th class="n">Trab.</th><th class="n">Extras</th><th class="n">Noturno</th><th class="n">Débito</th><th class="n">Intra sup.</th><th class="n">Inter sup.</th><th></th><th>Obs.</th></tr></thead>
      <tbody>${dates.map((d) => {
        const m = P[d]?.marcacoes || [];
        return `<tr data-d="${d}"><td>${fmtDate(d).slice(0, 5)}</td><td>${WEEKDAYS_SHORT[weekday(d)]}</td><td class="prev" style="white-space:nowrap;font-size:.78rem"></td>
        ${Array.from({ length: nCols }, (_, i) => `<td class="c"><input class="t" data-k="${i}" value="${esc(m[i] || '')}" inputmode="numeric" maxlength="5"></td>`).join('')}
        <td class="n c-trab"></td><td class="n c-ext"></td><td class="n c-not"></td><td class="n c-deb"></td><td class="n c-intra"></td><td class="n c-inter"></td><td class="c-al"></td>
        <td><input data-obs value="${esc(P[d]?.obs || '')}" style="min-width:120px;padding:.3rem .4rem"></td></tr>`;
      }).join('')}</tbody>
      <tfoot><tr><td colspan="${3 + nCols}">Totais do mês</td><td class="n" id="t-trab"></td><td class="n" id="t-ext"></td><td class="n" id="t-not"></td><td class="n" id="t-deb"></td><td class="n" id="t-intra"></td><td class="n" id="t-inter"></td><td colspan="2"></td></tr></tfoot>
    </table></div></div>`;

  const recalc = () => {
    const m = computeMonth({ employee: emp, year, month, db: st });
    m.days.forEach((d) => {
      const tr = el.querySelector(`tr[data-d="${d.date}"]`);
      tr.className = rowClass(d);
      tr.querySelector('.prev').textContent = previstoText(d.exp);
      const set = (c, v) => (tr.querySelector(c).innerHTML = v);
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
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault();
    const all = $$('#grid input', el);
    all[all.indexOf(e.target) + 1]?.focus();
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
  $('#clear', el).addEventListener('click', () => {
    if (!confirmBox(`Apagar todas as marcações de ${MONTHS[month - 1]}/${year} de ${emp.nome}?`)) return;
    dates.forEach((d) => delete P[d]);
    store.log('Mês apagado', `${emp.nome} ${month}/${year}`);
    store.save();
    render();
  });
  $('#aus', el).addEventListener('click', () => editAusencia(null, render, emp.id));
  $('#apurar', el).addEventListener('click', () => go('apuracao'));
}

// ---------------------------------------------------------------- Importação
const isAFD = (txt) => {
  const lines = txt.split(/\r?\n/).filter((l) => l.trim());
  const hits = lines.filter((l) => /^\d{9}[37]/.test(l) && l.length >= 34).length;
  return lines.length > 0 && hits / lines.length > 0.5;
};
const digits = (s) => String(s || '').replace(/\D/g, '');

export function importar(el, { render, go }) {
  const st = S();
  const state = { texto: '', metodo: '', arquivo: '', parsed: null, afd: null };
  el.innerHTML = `<div class="grid g2">
    <div class="card"><h2>1. Arquivo</h2>
      <div class="drop" id="drop"><div class="big">📄</div><b>Arraste o arquivo aqui ou clique para escolher</b><div class="hint">PDF (com texto ou escaneado), imagens (JPG, PNG, foto do cartão), AFD do relógio (Portaria 671/2021 ou 1510/2009), CSV ou TXT</div>
        <input type="file" id="file" accept=".pdf,image/*,.txt,.csv,.afd,.dat" hidden></div>
      <div id="status" style="margin-top:.8rem"></div>
    </div>
    <div class="card"><h2>2. Parâmetros</h2>
      <div class="field"><label>Funcionário de destino</label><select id="emp">${st.funcionarios.map((f) => `<option value="${f.id}" ${f.id === ctx.empId ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select><div class="hint">Se o arquivo trouxer CPF/PIS de um funcionário cadastrado, ele é selecionado automaticamente.</div></div>
      <div class="grid g3"><div class="field"><label>Mês de referência</label><select id="mes">${monthOptions(ctx.month)}</select></div>
        <div class="field"><label>Ano</label><input type="number" id="ano" value="${ctx.year}"></div>
        <div class="field"><label>Colunas de marcação</label><select id="maxm"><option value="">Automático</option><option>2</option><option>4</option><option>6</option><option>8</option></select></div></div>
      <label class="check"><input type="checkbox" id="force"> Forçar OCR em PDF (quando o texto do PDF vier embaralhado)</label>
      <div class="field" style="margin-top:.7rem"><label>Ao gravar</label><select id="modo"><option value="sobrescrever">Substituir as marcações dos dias importados</option><option value="vazios">Gravar apenas em dias ainda sem marcação</option></select></div>
      <p class="hint">O mês/ano informados só são usados quando o arquivo não indica o período. Todo o processamento ocorre no seu navegador — o arquivo não é enviado a servidores (o OCR baixa apenas o mecanismo de leitura).</p>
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

  async function handle(file) {
    state.arquivo = file.name;
    status(`<b>${esc(file.name)}</b><div class="progress" style="margin-top:.4rem"><i style="width:15%"></i></div><small id="prog">Lendo…</small>`);
    let pct = 15;
    try {
      const r = await extractText(file, {
        forceOcr: $('#force', el).checked,
        onProgress: (msg) => {
          pct = Math.min(95, pct + 5);
          const bar = el.querySelector('.progress i');
          if (bar) bar.style.width = `${pct}%`;
          const p = $('#prog', el);
          if (p) p.textContent = msg;
        },
      });
      state.texto = r.texto;
      state.metodo = r.metodo;
      status(`<b>${esc(file.name)}</b> <span class="badge ok">${{ pdf: 'Texto do PDF', ocr: 'OCR', texto: 'Arquivo de texto' }[r.metodo]}</span> <small>${r.paginas} página(s)</small>`);
      interpret();
    } catch (e) {
      console.error(e);
      status(`<span class="badge bad">Erro</span> ${esc(e.message)}`);
    }
  }

  function interpret() {
    if (isAFD(state.texto)) {
      state.afd = parseAFD(state.texto);
      state.parsed = null;
      return showAFD();
    }
    state.afd = null;
    state.parsed = parseTimesheetText(state.texto, { year: Number($('#ano', el).value), month: Number($('#mes', el).value), maxMarcacoes: Number($('#maxm', el).value) || undefined });
    const f = state.parsed.funcionario;
    const match = st.funcionarios.find((e) => (f.cpf && digits(e.cpf) === digits(f.cpf)) || (f.pis && digits(e.pis) === digits(f.pis)) || (f.matricula && e.matricula && e.matricula === f.matricula));
    if (match) $('#emp', el).value = match.id;
    showParsed(match);
  }

  function showParsed(match) {
    const p = state.parsed;
    const emp = st.funcionarios.find((e) => e.id === $('#emp', el).value);
    const res = $('#result', el);
    const f = p.funcionario;
    res.innerHTML = `<div class="card"><div class="card-head"><h2>3. Conferência (${p.registros.length} dia(s) reconhecido(s))</h2>
      <div class="row"><button class="btn" id="reint">↻ Reinterpretar texto</button><button class="btn primary" id="gravar" ${p.registros.length && emp ? '' : 'disabled'}>Gravar no cartão de ponto</button></div></div>
      <div class="row" style="margin-bottom:.6rem">
        ${f.nome ? `<span class="badge">Nome no arquivo: ${esc(f.nome)}</span>` : ''}${f.cpf ? `<span class="badge">CPF ${esc(f.cpf)}</span>` : ''}${f.pis ? `<span class="badge">PIS ${esc(f.pis)}</span>` : ''}
        ${p.periodo ? `<span class="badge">Período ${fmtDate(p.periodo.inicio)} a ${fmtDate(p.periodo.fim)}</span>` : ''}
        ${match ? `<span class="badge ok">Identificado: ${esc(match.nome)}</span>` : (f.cpf || f.nome ? '<span class="badge warn">Funcionário do arquivo não encontrado no cadastro — confira o destino</span>' : '')}
      </div>
      ${p.avisos.map((a) => `<div class="alert medio">${esc(a)}</div>`).join('')}
      <div class="grid g2">
        <div><div class="table-wrap"><table><thead><tr><th class="c"><input type="checkbox" id="all" checked></th><th>Data</th><th>Dia</th><th>Previsto</th><th>Marcações (editáveis)</th><th>Ocorrência</th><th>Leitura</th></tr></thead><tbody>
        ${p.registros.map((r, i) => {
          const exp = emp ? expectedFor(r.date, emp, st) : null;
          return `<tr><td class="c"><input type="checkbox" data-inc="${i}" checked></td><td>${fmtDate(r.date)}</td><td>${WEEKDAYS_SHORT[weekday(r.date)]}</td><td style="font-size:.8rem">${exp ? esc(previstoText(exp)) : ''}</td>
          <td><input data-m="${i}" value="${esc(r.marcacoes.join(' '))}" style="min-width:210px;font-variant-numeric:tabular-nums"></td><td>${r.ocorrencia ? `<span class="badge warn">${r.ocorrencia}</span>` : ''}</td>
          <td>${r.confianca === 'alta' ? '<span class="badge ok">OK</span>' : `<span class="badge warn" title="${esc(r.raw)}">Revisar</span>`}</td></tr>`;
        }).join('') || '<tr><td colspan="7" class="empty">Nada reconhecido. Ajuste o texto ao lado e clique em Reinterpretar.</td></tr>'}
        </tbody></table></div>
        <label class="check" style="margin-top:.7rem"><input type="checkbox" id="mkAus" checked> Lançar atestado/férias para dias com ocorrência ATESTADO ou FÉRIAS</label></div>
        <div><label>Texto extraído (corrija aqui erros de leitura e reinterprete)</label><textarea class="raw" id="txt">${esc(state.texto)}</textarea></div>
      </div></div>`;
    $('#reint', res).addEventListener('click', () => {
      state.texto = $('#txt', res).value;
      interpret();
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
        if (!marc.length) return;
        if (modo === 'vazios' && st.ponto[empSel.id][r.date]?.marcacoes?.length) return;
        st.ponto[empSel.id][r.date] = { marcacoes: marc, origem: 'importado', arquivo: state.arquivo, obs: r.ocorrencia || '' };
        n++;
      });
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
