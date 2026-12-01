import { store, uid, ESCALA_TEMPLATES } from '../store.js';
import { ctx } from '../context.js';
import { esc, brl, modal, toast, fd, $, $$, dur, confirmBox } from '../ui.js';
import { defaultRules, mergeRules, weigh, toAbs, DAY_TYPES, divisorFor } from '../engine.js';
import { nationalHolidays } from '../holidays.js';
import { WEEKDAYS, fmtDate, weekday, addDays, todayISO, parseHM, fmtDur } from '../time.js';

const S = () => store.state;
const save = (msg) => {
  store.save();
  if (msg) toast(msg);
};
const minutesOf = (periodos) => {
  const abs = toAbs((periodos || []).flat());
  let t = 0;
  for (let i = 0; i + 1 < abs.length; i += 2) t += abs[i + 1] - abs[i];
  return t;
};
const perText = (d) => (!d || d.folga ? (d?.dsr ? 'DSR' : 'Folga') : d.periodos.map((p) => p.join('–')).join('  '));
const hm = (min) => (min === null || min === undefined || min === '' ? '' : fmtDur(min));

// ---------------------------------------------------------------- Funcionários
export function funcionarios(el, { render, go }) {
  const st = S();
  el.innerHTML = `<div class="card">
    <div class="card-head"><h2>Funcionários (${st.funcionarios.length})</h2>
      <div class="row"><input id="busca" placeholder="Buscar por nome, CPF ou matrícula" style="width:260px"><button class="btn primary" id="novo">+ Novo funcionário</button></div></div>
    <div class="table-wrap"><table><thead><tr><th>Nome</th><th>CPF</th><th>Matrícula</th><th>Cargo</th><th>Jornada / escala</th><th>Regra</th><th class="n">Salário</th><th class="n">Hora normal</th><th></th></tr></thead>
    <tbody id="lista"></tbody></table></div></div>`;
  const nomeVinculo = (f) => (f.escalaId ? `🔁 ${st.escalas.find((e) => e.id === f.escalaId)?.nome || '?'}` : `📅 ${st.jornadas.find((j) => j.id === f.jornadaId)?.nome || '—'}`);
  const fill = () => {
    const q = $('#busca', el).value.toLowerCase();
    const rows = st.funcionarios.filter((f) => !q || [f.nome, f.cpf, f.matricula].join(' ').toLowerCase().includes(q));
    $('#lista', el).innerHTML = rows.length ? rows.map((f) => {
      const div = divisorFor(f, st);
      const hora = ((Number(f.salario) || 0) + (Number(f.adicionaisFixos) || 0)) / div;
      return `<tr><td><b>${esc(f.nome)}</b></td><td>${esc(f.cpf)}</td><td>${esc(f.matricula)}</td><td>${esc(f.cargo)}</td><td>${esc(nomeVinculo(f))}</td>
      <td>${esc(st.regras.find((r) => r.id === f.regraId)?.nome || '—')}</td><td class="n">${brl(f.salario)}</td><td class="n">${brl(hora)} <small>÷${div}</small></td>
      <td class="n"><button class="btn sm" data-ponto="${f.id}">Cartão</button> <button class="btn sm" data-edit="${f.id}">Editar</button> <button class="btn sm danger" data-del="${f.id}">Excluir</button></td></tr>`;
    }).join('') : '<tr><td colspan="9" class="empty">Nenhum funcionário cadastrado.</td></tr>';
  };
  fill();
  $('#busca', el).addEventListener('input', fill);
  $('#novo', el).addEventListener('click', () => editFuncionario(null, render));
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.edit) editFuncionario(st.funcionarios.find((f) => f.id === b.dataset.edit), render);
    if (b.dataset.ponto) {
      ctx.empId = b.dataset.ponto;
      ctx.save();
      go('cartao');
    }
    if (b.dataset.del) {
      const f = st.funcionarios.find((x) => x.id === b.dataset.del);
      if (!await confirmBox(`Excluir ${f.nome}, com todas as marcações e ausências?`)) return;
      st.funcionarios = st.funcionarios.filter((x) => x.id !== f.id);
      delete st.ponto[f.id];
      st.ausencias = st.ausencias.filter((a) => a.funcionarioId !== f.id);
      store.log('Exclusão de funcionário', f.nome);
      save('Funcionário excluído');
      render();
    }
  });
}

export function editFuncionario(f, done) {
  const st = S();
  const v = f || { regraId: st.regras[0]?.id, jornadaId: st.jornadas[0]?.id, escalaId: '' };
  const opt = (list, sel, empty) => (empty ? `<option value="">${empty}</option>` : '') + list.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.nome)}</option>`).join('');
  modal({
    title: f ? 'Editar funcionário' : 'Novo funcionário',
    wide: true,
    body: `<div class="grid g3">
      <div class="field" style="grid-column:span 2"><label>Nome completo *</label><input name="nome" required value="${esc(v.nome)}"></div>
      <div class="field"><label>Matrícula</label><input name="matricula" value="${esc(v.matricula)}"></div>
      <div class="field"><label>CPF</label><input name="cpf" value="${esc(v.cpf)}" placeholder="000.000.000-00"></div>
      <div class="field"><label>PIS/NIS</label><input name="pis" value="${esc(v.pis)}"></div>
      <div class="field"><label>Admissão</label><input type="date" name="admissao" value="${esc(v.admissao)}"></div>
      <div class="field"><label>Cargo / função</label><input name="cargo" value="${esc(v.cargo)}"></div>
      <div class="field"><label>Salário-base (R$)</label><input type="number" step="0.01" name="salario" value="${esc(v.salario)}"></div>
      <div class="field"><label>Adicionais fixos habituais (R$)</label><input type="number" step="0.01" name="adicionaisFixos" value="${esc(v.adicionaisFixos)}"><div class="hint">Periculosidade, insalubridade etc. — integram a base da HE (Súm. 132 e 264 TST)</div></div>
    </div>
    <fieldset><legend>Jornada</legend><div class="grid g3">
      <div class="field"><label>Jornada semanal</label><select name="jornadaId">${opt(st.jornadas, v.jornadaId, '—')}</select></div>
      <div class="field"><label>Escala (substitui a jornada)</label><select name="escalaId">${opt(st.escalas, v.escalaId, 'Sem escala')}</select></div>
      <div class="field"><label>Divisor de horas (opcional)</label><input type="number" name="divisor" value="${esc(v.divisor)}" placeholder="padrão da jornada"><div class="hint">220 (44h), 200 (40h), 180 (36h) — CLT art. 64; Súm. 431 TST</div></div>
      <div class="field"><label>Regra de cálculo</label><select name="regraId">${opt(st.regras, v.regraId)}</select></div>
    </div></fieldset>`,
    onSave(form) {
      const d = fd(form);
      if (!d.nome.trim()) {
        toast('Informe o nome', 'err');
        return false;
      }
      if (!d.jornadaId && !d.escalaId) {
        toast('Escolha uma jornada ou uma escala', 'err');
        return false;
      }
      const rec = { ...v, ...d, salario: Number(d.salario) || 0, adicionaisFixos: Number(d.adicionaisFixos) || 0, divisor: d.divisor ? Number(d.divisor) : '' };
      if (f) Object.assign(f, rec);
      else {
        rec.id = uid();
        st.funcionarios.push(rec);
        ctx.empId = rec.id;
        ctx.save();
      }
      store.log(f ? 'Alteração de funcionário' : 'Inclusão de funcionário', rec.nome);
      save('Funcionário salvo');
      done();
    },
  });
}

// ---------------------------------------------------------------- editor de períodos (jornada/escala)
const dayRow = (label, d, i, nPer = 3) => {
  const tipo = !d || d.folga ? (d?.dsr ? 'dsr' : 'folga') : 'trabalho';
  const per = d?.periodos || [];
  const cells = Array.from({ length: nPer }, (_, k) => `<td><input class="t" name="p${i}_${k}_0" value="${esc(per[k]?.[0] || '')}" placeholder="--:--"></td><td><input class="t" name="p${i}_${k}_1" value="${esc(per[k]?.[1] || '')}" placeholder="--:--"></td>`).join('');
  return `<tr data-i="${i}"><td><b>${label}</b></td><td><select name="tipo${i}" style="width:120px"><option value="trabalho" ${tipo === 'trabalho' ? 'selected' : ''}>Trabalho</option><option value="folga" ${tipo === 'folga' ? 'selected' : ''}>Folga</option><option value="dsr" ${tipo === 'dsr' ? 'selected' : ''}>DSR</option></select></td>${cells}<td class="n tot"></td></tr>`;
};
const readDay = (form, i, nPer = 3) => {
  const tipo = form[`tipo${i}`].value;
  if (tipo !== 'trabalho') return { folga: true, ...(tipo === 'dsr' ? { dsr: true } : {}) };
  const periodos = [];
  for (let k = 0; k < nPer; k++) {
    const a = form[`p${i}_${k}_0`].value;
    const b = form[`p${i}_${k}_1`].value;
    if (parseHM(a) !== null && parseHM(b) !== null) periodos.push([fmtNorm(a), fmtNorm(b)]);
  }
  return periodos.length ? { periodos } : { folga: true };
};
const fmtNorm = (t) => {
  const m = parseHM(t);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const periodHeader = (n = 3) => Array.from({ length: n }, (_, k) => `<th class="c">Entrada ${k + 1}</th><th class="c">Saída ${k + 1}</th>`).join('');

// ---------------------------------------------------------------- Jornadas
export function jornadas(el, { render }) {
  const st = S();
  el.innerHTML = `<div class="card-head"><div><h2>Jornadas semanais</h2><small>Horário contratual por dia da semana. Para revezamentos (12x36, 6x1…) use <a href="#escalas">Escalas</a>.</small></div><button class="btn primary" id="nova">+ Nova jornada</button></div>
  <div class="grid g2" id="lista"></div>`;
  $('#lista', el).innerHTML = st.jornadas.map((j) => {
    const sem = Object.values(j.dias || {}).reduce((s, d) => s + (d.folga ? 0 : minutesOf(d.periodos)), 0);
    const uso = st.funcionarios.filter((f) => f.jornadaId === j.id && !f.escalaId).length;
    return `<div class="card"><div class="card-head"><h3>${esc(j.nome)}</h3><span class="badge">${fmtDur(sem)}/semana · ÷${j.divisor}</span></div>
      <table><tbody>${[1, 2, 3, 4, 5, 6, 0].map((w) => `<tr><td style="width:90px">${WEEKDAYS[w]}</td><td>${esc(perText(j.dias?.[w]))}</td><td class="n">${j.dias?.[w]?.folga ? '' : fmtDur(minutesOf(j.dias?.[w]?.periodos))}</td></tr>`).join('')}</tbody></table>
      <div class="row" style="margin-top:.7rem"><small>${uso} funcionário(s)</small><span class="spacer"></span><button class="btn sm" data-dup="${j.id}">Duplicar</button><button class="btn sm" data-edit="${j.id}">Editar</button><button class="btn sm danger" data-del="${j.id}" ${uso ? 'disabled title="Em uso"' : ''}>Excluir</button></div></div>`;
  }).join('') || '<div class="card empty">Nenhuma jornada.</div>';
  $('#nova', el).addEventListener('click', () => editJornada(null, render));
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const j = st.jornadas.find((x) => x.id === (b.dataset.edit || b.dataset.dup || b.dataset.del));
    if (b.dataset.edit) editJornada(j, render);
    if (b.dataset.dup) {
      st.jornadas.push({ ...structuredClone(j), id: uid(), nome: `${j.nome} (cópia)` });
      save('Jornada duplicada');
      render();
    }
    if (b.dataset.del && await confirmBox(`Excluir a jornada "${j.nome}"?`)) {
      st.jornadas = st.jornadas.filter((x) => x.id !== j.id);
      save('Jornada excluída');
      render();
    }
  });
}

function editJornada(j, done) {
  const st = S();
  const v = j || { nome: '', divisor: 220, dias: { 0: { folga: true, dsr: true }, 6: { folga: true } } };
  const order = [1, 2, 3, 4, 5, 6, 0];
  modal({
    title: j ? 'Editar jornada' : 'Nova jornada',
    wide: true,
    body: `<div class="grid g3"><div class="field" style="grid-column:span 2"><label>Nome *</label><input name="nome" value="${esc(v.nome)}" required></div>
      <div class="field"><label>Divisor</label><input type="number" name="divisor" value="${esc(v.divisor)}"><div class="hint" id="divHint"></div></div></div>
      <div class="table-wrap"><table><thead><tr><th>Dia</th><th>Tipo</th>${periodHeader()}<th class="n">Total</th></tr></thead><tbody>
      ${order.map((w) => dayRow(WEEKDAYS[w], v.dias?.[w], w)).join('')}</tbody><tfoot><tr><td colspan="8">Total semanal</td><td class="n" id="semTot"></td></tr></tfoot></table></div>
      <div class="hint">Limites constitucionais: 8h diárias e 44h semanais (CF art. 7º XIII). Intervalos não são computados na jornada (CLT art. 71 §2º).</div>`,
    onOpen(form) {
      const upd = () => {
        let sem = 0;
        order.forEach((w) => {
          const d = readDay(form, w);
          const m = d.folga ? 0 : minutesOf(d.periodos);
          sem += m;
          form.querySelector(`tr[data-i="${w}"] .tot`).textContent = m ? fmtDur(m) : '—';
        });
        $('#semTot', form).textContent = fmtDur(sem);
        $('#divHint', form).textContent = `Sugerido: ${Math.round((sem / 60) * 5)} (carga semanal × 5)`;
      };
      form.addEventListener('input', upd);
      upd();
    },
    onSave(form) {
      const d = fd(form);
      if (!d.nome.trim()) return toast('Informe o nome', 'err'), false;
      const dias = {};
      order.forEach((w) => (dias[w] = readDay(form, w)));
      const rec = { ...v, nome: d.nome.trim(), divisor: Number(d.divisor) || 220, dias };
      if (j) Object.assign(j, rec);
      else st.jornadas.push({ ...rec, id: uid() });
      save('Jornada salva');
      done();
    },
  });
}

// ---------------------------------------------------------------- Escalas
export function escalas(el, { render }) {
  const st = S();
  el.innerHTML = `<div class="card-head"><div><h2>Escalas de revezamento</h2><small>Ciclos que se repetem a partir de uma data base (12x36, 6x1, 5x2, 24x72…).</small></div><button class="btn primary" id="nova">+ Nova escala</button></div>
  <div class="grid g2" id="lista"></div>`;
  const hoje = todayISO();
  $('#lista', el).innerHTML = st.escalas.map((e) => {
    const n = e.ciclo.length;
    const dias = Array.from({ length: 28 }, (_, k) => {
      const d = addDays(hoje, k);
      const idx = ((Math.round((Date.parse(d) - Date.parse(e.dataBase)) / 864e5) % n) + n) % n;
      const c = e.ciclo[idx];
      return `<div class="${c.folga ? 'f' : 'w'}" title="${fmtDate(d)} — ${esc(perText(c))}">${d.slice(8)}<br>${c.folga ? (c.dsr ? 'DSR' : 'F') : 'T'}</div>`;
    }).join('');
    const uso = st.funcionarios.filter((f) => f.escalaId === e.id).length;
    return `<div class="card"><div class="card-head"><h3>${esc(e.nome)}</h3><span class="badge">ciclo de ${n} dia(s) · ÷${e.divisor}</span></div>
      <div class="hint" style="margin-bottom:.5rem">Data base: ${fmtDate(e.dataBase)} ${e.feriadoCompensado ? '· feriados compensados (art. 59-A §ún.)' : ''}</div>
      <table><tbody>${e.ciclo.map((c, i) => `<tr><td style="width:70px">Dia ${i + 1}</td><td>${esc(perText(c))}</td><td class="n">${c.folga ? '' : fmtDur(minutesOf(c.periodos))}</td></tr>`).join('')}</tbody></table>
      <div style="margin:.7rem 0 .3rem"><small>Próximos 28 dias</small></div><div class="cal">${dias}</div>
      <div class="row" style="margin-top:.7rem"><small>${uso} funcionário(s)</small><span class="spacer"></span><button class="btn sm" data-edit="${e.id}">Editar</button><button class="btn sm danger" data-del="${e.id}" ${uso ? 'disabled title="Em uso"' : ''}>Excluir</button></div></div>`;
  }).join('') || '<div class="card empty">Nenhuma escala.</div>';
  $('#nova', el).addEventListener('click', () => editEscala(null, render));
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const e = st.escalas.find((x) => x.id === (b.dataset.edit || b.dataset.del));
    if (b.dataset.edit) editEscala(e, render);
    if (b.dataset.del && await confirmBox(`Excluir a escala "${e.nome}"?`)) {
      st.escalas = st.escalas.filter((x) => x.id !== e.id);
      save('Escala excluída');
      render();
    }
  });
}

function editEscala(e, done) {
  const st = S();
  let v = structuredClone(e || { nome: '', dataBase: todayISO(), divisor: 220, feriadoCompensado: false, ciclo: [{ periodos: [['07:00', '13:00'], ['14:00', '19:00']] }, { folga: true }] });
  const N = 4;
  const body = () => `<div class="grid g4">
      <div class="field" style="grid-column:span 2"><label>Nome *</label><input name="nome" value="${esc(v.nome)}"></div>
      <div class="field"><label>Data base (dia 1 do ciclo)</label><input type="date" name="dataBase" value="${esc(v.dataBase)}"></div>
      <div class="field"><label>Divisor</label><input type="number" name="divisor" value="${esc(v.divisor)}"></div></div>
    <div class="row" style="margin-bottom:.8rem"><label class="check"><input type="checkbox" name="feriadoCompensado" ${v.feriadoCompensado ? 'checked' : ''}> Feriados já compensados na escala (12x36 — CLT art. 59-A, parágrafo único)</label></div>
    <div class="row" style="margin-bottom:.8rem"><label style="margin:0">Modelo:</label><select id="tpl" style="width:auto"><option value="">— carregar modelo —</option>${Object.keys(ESCALA_TEMPLATES).map((k) => `<option>${esc(k)}</option>`).join('')}</select>
      <span class="spacer"></span><button type="button" class="btn sm" id="addDia">+ Dia no ciclo</button><button type="button" class="btn sm" id="remDia">− Remover último</button></div>
    <div class="table-wrap"><table><thead><tr><th>Dia</th><th>Tipo</th>${periodHeader(N)}<th class="n">Total</th></tr></thead>
    <tbody>${v.ciclo.map((c, i) => dayRow(`Dia ${i + 1}`, c, i, N)).join('')}</tbody></table></div>
    <div class="hint">Jornada 12x36 exige acordo individual escrito, ACT ou CCT (CLT art. 59-A). Jornada noturna atravessa a meia-noite normalmente (ex.: 19:00–00:00 e 01:00–07:00).</div>`;
  const readAll = (form) => {
    const d = fd(form);
    v = { ...v, nome: d.nome, dataBase: d.dataBase, divisor: Number(d.divisor) || 220, feriadoCompensado: !!form.feriadoCompensado.checked, ciclo: v.ciclo.map((_, i) => readDay(form, i, N)) };
  };
  const wire = (form) => {
    const upd = () => v.ciclo.forEach((_, i) => {
      const d = readDay(form, i, N);
      form.querySelector(`tr[data-i="${i}"] .tot`).textContent = d.folga ? '—' : fmtDur(minutesOf(d.periodos));
    });
    form.addEventListener('input', upd);
    upd();
    const redraw = () => {
      form.querySelector('.body').innerHTML = body();
      wire(form);
    };
    $('#tpl', form).addEventListener('change', (ev) => {
      if (!ev.target.value) return;
      readAll(form);
      const t = structuredClone(ESCALA_TEMPLATES[ev.target.value]);
      v = { ...v, ...t, nome: v.nome || ev.target.value };
      redraw();
    });
    $('#addDia', form).addEventListener('click', () => {
      readAll(form);
      v.ciclo.push({ folga: true });
      redraw();
    });
    $('#remDia', form).addEventListener('click', () => {
      readAll(form);
      if (v.ciclo.length > 1) v.ciclo.pop();
      redraw();
    });
  };
  modal({
    title: e ? 'Editar escala' : 'Nova escala',
    wide: true,
    body: body(),
    onOpen: wire,
    onSave(form) {
      readAll(form);
      if (!v.nome.trim()) return toast('Informe o nome', 'err'), false;
      if (!v.dataBase) return toast('Informe a data base', 'err'), false;
      if (e) Object.assign(e, v);
      else st.escalas.push({ ...v, id: uid() });
      save('Escala salva');
      done();
    },
  });
}

// ---------------------------------------------------------------- Feriados
export function feriados(el, { render }) {
  const st = S();
  const ano = Number(sessionStorage.getItem('ferAno')) || new Date().getFullYear();
  const lista = st.feriados.filter((f) => f.recorrente || f.data.startsWith(String(ano))).sort((a, b) => a.data.slice(5).localeCompare(b.data.slice(5)));
  const abr = { nacional: 'Nacional', estadual: 'Estadual', municipal: 'Municipal', facultativo: 'Ponto facultativo', empresa: 'Da empresa / CCT' };
  el.innerHTML = `<div class="card"><div class="card-head"><h2>Feriados de ${ano}</h2>
    <div class="row"><input type="number" id="ano" value="${ano}" style="width:90px"><button class="btn" id="imp">Importar nacionais de ${ano}</button><button class="btn primary" id="novo">+ Feriado</button></div></div>
    <p class="hint">Feriados “considerados” zeram a jornada prevista; trabalho nesses dias usa a tabela de HE “Feriado” (Lei 605/49 art. 9º; Súm. 146 TST). Pontos facultativos (Carnaval, Corpus Christi) vêm desmarcados — marque se a empresa ou a CCT os conceder. Cadastre também os feriados estaduais e municipais do local de trabalho.</p>
    <div class="table-wrap"><table><thead><tr><th>Data</th><th>Dia</th><th>Nome</th><th>Abrangência</th><th class="c">Repete todo ano</th><th class="c">Considerar</th><th></th></tr></thead><tbody>
    ${lista.map((f) => {
      const d = f.recorrente ? `${ano}${f.data.slice(4)}` : f.data;
      const ativo = f.considerar !== undefined ? f.considerar : f.abrangencia !== 'facultativo';
      return `<tr><td>${fmtDate(d)}</td><td>${WEEKDAYS[weekday(d)]}</td><td>${esc(f.nome)}</td><td><span class="badge ${f.abrangencia === 'facultativo' ? 'gray' : ''}">${abr[f.abrangencia] || f.abrangencia}</span></td>
      <td class="c">${f.recorrente ? '✔' : ''}</td><td class="c"><input type="checkbox" data-tog="${f.id}" ${ativo ? 'checked' : ''}></td>
      <td class="n"><button class="btn sm" data-edit="${f.id}">Editar</button> <button class="btn sm danger" data-del="${f.id}">Excluir</button></td></tr>`;
    }).join('') || '<tr><td colspan="7" class="empty">Nenhum feriado neste ano.</td></tr>'}
    </tbody></table></div></div>`;
  $('#ano', el).addEventListener('change', (e) => {
    sessionStorage.setItem('ferAno', e.target.value);
    render();
  });
  $('#imp', el).addEventListener('click', () => {
    let n = 0;
    nationalHolidays(ano).forEach((h) => {
      if (!st.feriados.some((f) => f.data === h.data)) {
        st.feriados.push({ id: uid(), ...h, recorrente: false });
        n++;
      }
    });
    save(`${n} feriado(s) importado(s)`);
    render();
  });
  const edit = (f) => modal({
    title: f ? 'Editar feriado' : 'Novo feriado',
    body: `<div class="grid g2"><div class="field"><label>Data *</label><input type="date" name="data" value="${esc(f?.data || `${ano}-01-01`)}"></div>
      <div class="field"><label>Abrangência</label><select name="abrangencia">${Object.entries(abr).map(([k, l]) => `<option value="${k}" ${f?.abrangencia === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <div class="field"><label>Nome *</label><input name="nome" value="${esc(f?.nome)}"></div>
      <label class="check"><input type="checkbox" name="recorrente" ${f?.recorrente ? 'checked' : ''}> Repete todo ano (mesmo dia e mês)</label>`,
    onSave(form) {
      const d = fd(form);
      if (!d.data || !d.nome) return toast('Preencha data e nome', 'err'), false;
      const rec = { data: d.data, nome: d.nome, abrangencia: d.abrangencia, recorrente: !!form.recorrente.checked };
      if (f) Object.assign(f, rec);
      else st.feriados.push({ id: uid(), ...rec, considerar: d.abrangencia !== 'facultativo' });
      save('Feriado salvo');
      render();
    },
  });
  $('#novo', el).addEventListener('click', () => edit(null));
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const f = st.feriados.find((x) => x.id === (b.dataset.edit || b.dataset.del));
    if (b.dataset.edit) edit(f);
    if (b.dataset.del) {
      st.feriados = st.feriados.filter((x) => x.id !== f.id);
      save('Feriado excluído');
      render();
    }
  });
  el.addEventListener('change', (e) => {
    if (!e.target.dataset.tog) return;
    const f = st.feriados.find((x) => x.id === e.target.dataset.tog);
    f.considerar = e.target.checked;
    save();
  });
}

// ---------------------------------------------------------------- Regras de cálculo
export function regras(el, { render }) {
  const st = S();
  el.innerHTML = `<div class="card-head"><div><h2>Regras de cálculo</h2><small>Parâmetros da CCT/ACT ou da política da empresa: faixas de horas extras, adicional noturno, intervalos, tolerância e banco de horas.</small></div><button class="btn primary" id="nova">+ Nova regra</button></div>
  <div class="grid g2">${st.regras.map((r0) => {
    const r = mergeRules(r0);
    const uso = st.funcionarios.filter((f) => f.regraId === r0.id).length;
    const fx = (t) => r.faixas[t].map((b) => `${b.pct}%${b.ate ? ` até ${fmtDur(b.ate)}` : b === r.faixas[t][0] ? '' : ' acima'}`).join(' → ');
    return `<div class="card"><div class="card-head"><h3>${esc(r.nome)}</h3><span class="badge">${uso} funcionário(s)</span></div>
    <table><tbody>
      ${Object.keys(DAY_TYPES).map((t) => `<tr><td style="width:150px">HE — ${DAY_TYPES[t]}</td><td>${fx(t)}</td></tr>`).join('')}
      <tr><td>Acumulação das faixas</td><td>${{ diaria: 'Diária', semanal: 'Semanal', mensal: 'Mensal' }[r.baseFaixas]}</td></tr>
      <tr><td>Adicional noturno</td><td>${r.noturno.pct}% · ${r.noturno.inicio}–${r.noturno.fim}${r.noturno.horaReduzida ? ' · hora reduzida' : ''}${r.noturno.prorrogacao ? ' · prorrogação' : ''}</td></tr>
      <tr><td>Intrajornada</td><td>${r.intrajornada.minimoAcima6h} min (&gt;6h) / ${r.intrajornada.minimoAte6h} min (&gt;4h) · ${{ auto: 'por data do fato (Tema 23)', integral: 'hora integral', suprimido: 'só o suprimido' }[r.intrajornada.modo] || r.intrajornada.modo} +${r.intrajornada.pct}%</td></tr>
      <tr><td>Interjornada</td><td>${r.interjornada.minimo / 60}h · +${r.interjornada.pct}%</td></tr>
      <tr><td>Tolerância</td><td>${r.toleranciaMarcacao} min/marcação · ${r.toleranciaDiaria} min/dia</td></tr>
      <tr><td>Banco de horas</td><td>${r.bancoHoras.ativo ? `Ativo (${r.bancoHoras.prazoMeses} meses)` : 'Não'}</td></tr>
    </tbody></table>
    <div class="row" style="margin-top:.7rem"><span class="spacer"></span><button class="btn sm" data-dup="${r0.id}">Duplicar</button><button class="btn sm" data-edit="${r0.id}">Editar</button><button class="btn sm danger" data-del="${r0.id}" ${uso || st.regras.length === 1 ? 'disabled' : ''}>Excluir</button></div></div>`;
  }).join('')}</div>`;
  $('#nova', el).addEventListener('click', () => editRegra(null, render));
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const r = st.regras.find((x) => x.id === (b.dataset.edit || b.dataset.dup || b.dataset.del));
    if (b.dataset.edit) editRegra(r, render);
    if (b.dataset.dup) {
      st.regras.push({ ...structuredClone(r), id: uid(), nome: `${r.nome} (cópia)` });
      save('Regra duplicada');
      render();
    }
    if (b.dataset.del && await confirmBox(`Excluir a regra "${r.nome}"?`)) {
      st.regras = st.regras.filter((x) => x.id !== r.id);
      save('Regra excluída');
      render();
    }
  });
}

function editRegra(r0, done) {
  const st = S();
  const r = structuredClone(mergeRules(r0 || { nome: 'Nova regra' }));
  const bandTable = (t) => `<div class="card" style="padding:.7rem;margin:0"><div class="row"><b>${DAY_TYPES[t]}</b><span class="spacer"></span><button type="button" class="btn sm" data-addband="${t}">+ faixa</button></div>
    <table><thead><tr><th>Até (horas extras acumuladas)</th><th>Adicional %</th><th></th></tr></thead><tbody data-bands="${t}">
    ${r.faixas[t].map((b, i) => bandRow(t, b, i)).join('')}</tbody></table></div>`;
  const bandRow = (t, b, i) => `<tr><td><input class="t" style="width:6rem" data-b="${t}" data-k="ate" data-i="${i}" value="${b.ate ? fmtDur(b.ate) : ''}" placeholder="sem limite"></td><td><input class="t" type="number" data-b="${t}" data-k="pct" data-i="${i}" value="${b.pct}"></td><td><button type="button" class="btn sm danger" data-rmband="${t}" data-i="${i}">×</button></td></tr>`;
  const chk = (name, val, label) => `<label class="check"><input type="checkbox" name="${name}" ${val ? 'checked' : ''}> ${label}</label>`;
  modal({
    title: r0 ? 'Editar regra de cálculo' : 'Nova regra de cálculo',
    wide: true,
    body: `<div class="grid g3"><div class="field" style="grid-column:span 2"><label>Nome (ex.: CCT Comércio 2026)</label><input name="nome" value="${esc(r.nome)}"></div>
      <div class="field"><label>Acumulação das faixas</label><select name="baseFaixas">${[['diaria', 'Diária (por dia)'], ['semanal', 'Semanal (seg–dom)'], ['mensal', 'Mensal (competência)']].map(([k, l]) => `<option value="${k}" ${r.baseFaixas === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
    <fieldset><legend>Faixas de horas extras <span class="law">CF 7º XVI · CLT 59 · Tema 1.046 STF</span></legend>
      <p class="hint">Cada faixa vale até o total acumulado indicado (ex.: até 2:00 → 60%; até 5:00 → 75%; sem limite → 100%). A última faixa deve ficar sem limite. O mínimo constitucional é 50%.</p>
      <div class="grid g3">${Object.keys(DAY_TYPES).map(bandTable).join('')}</div></fieldset>
    <div class="grid g2">
    <fieldset><legend>Adicional noturno <span class="law">CLT 73 · Súm. 60 TST</span></legend><div class="grid g3">
      <div class="field"><label>Início</label><input name="n_inicio" value="${r.noturno.inicio}"></div><div class="field"><label>Fim</label><input name="n_fim" value="${r.noturno.fim}"></div><div class="field"><label>Adicional %</label><input type="number" name="n_pct" value="${r.noturno.pct}"></div></div>
      ${chk('n_red', r.noturno.horaReduzida, 'Hora noturna reduzida (52min30s)')} ${chk('n_pro', r.noturno.prorrogacao, 'Prorrogação quando a jornada cobre todo o horário noturno (Súm. 60 II / OJ 388)')}
      ${chk('n_mista', r.noturno.prorrogacaoMista, 'Prorrogação também em jornada majoritariamente noturna (ex.: 23h–7h) — tese controvertida, IRR Tema 92 TST')}
      <p class="hint">Urbano: 22h–5h, 20%. Rural: lavoura 21h–5h e pecuária 20h–4h, 25%, sem hora reduzida (Lei 5.889/73 art. 7º).</p></fieldset>
    <fieldset><legend>Intervalo intrajornada <span class="law">CLT 71 · Súm. 437</span></legend><div class="grid g3">
      <div class="field"><label>Mínimo &gt; 6h (min)</label><input type="number" name="i_6" value="${r.intrajornada.minimoAcima6h}"></div>
      <div class="field"><label>Mínimo &gt; 4h (min)</label><input type="number" name="i_4" value="${r.intrajornada.minimoAte6h}"></div>
      <div class="field"><label>Adicional %</label><input type="number" name="i_pct" value="${r.intrajornada.pct}"></div>
      <div class="field" style="grid-column:span 2"><label>Pagamento da supressão</label><select name="i_modo"><option value="auto" ${r.intrajornada.modo === 'auto' ? 'selected' : ''}>Pela data do fato: hora integral até 10/11/2017 (Súm. 437 I) e só o suprimido depois (art. 71 §4º) — Tema 23 TST</option><option value="suprimido" ${r.intrajornada.modo === 'suprimido' ? 'selected' : ''}>Sempre só o tempo suprimido</option><option value="integral" ${r.intrajornada.modo === 'integral' ? 'selected' : ''}>Sempre a hora integral (norma coletiva mais benéfica)</option></select></div>
      <div class="field"><label>Máximo (min)</label><input type="number" name="i_max" value="${r.intrajornada.maximo}"></div>
      <div class="field"><label>Tolerar reduções eventuais de até (min)</label><input type="number" name="i_tol" min="0" max="5" value="${r.intrajornada.tolerancia}"></div>
      <div class="field"><label>Máx. de dias tolerados no mês</label><input type="number" name="i_ev" min="0" value="${r.intrajornada.eventualMaxDias}"></div>
      <div class="field"><label>Pausas de até (min) contam como trabalho</label><input type="number" name="i_pausa" min="0" value="${r.intrajornada.pausaMinima}"></div>
      <div class="hint" style="grid-column:span 3">TST Pleno, IRR Tema 14 (2019): redução <b>eventual</b> e ínfima, de até 5 min no total, não gera pagamento; acima disso, ou se habitual, paga-se todo o período. Acima do número de dias informado, a redução é tratada como habitual. Pausas curtas não previstas em lei são tempo à disposição (Súm. 118 TST) — 0 desativa.</div></div>
      ${chk('i_ficta', r.intrajornada.usarHoraFicta, 'Considerar a hora noturna reduzida para saber se a jornada passa de 6h (corrente jurisprudencial)')}
      ${chk('i_pre', r.intrajornada.preAssinalado, 'Intervalo pré-assinalado quando houver só entrada e saída (CLT art. 74 §2º)')}
      <p class="hint">CCT pode reduzir para até 30 min em jornadas acima de 6h (art. 611-A III).</p></fieldset>
    <fieldset><legend>Interjornada e DSR <span class="law">CLT 66/67 · OJ 355 · Súm. 110/172</span></legend><div class="grid g2">
      <div class="field"><label>Descanso mínimo entre jornadas (h)</label><input type="number" step="0.5" name="e_min" value="${r.interjornada.minimo / 60}"></div>
      <div class="field"><label>Adicional sobre o suprimido %</label><input type="number" name="e_pct" value="${r.interjornada.pct}"></div></div>
      ${chk('e_110', r.interjornada.sumula110, 'Exigir 35h quando houver DSR entre as jornadas (Súm. 110 TST)')}
      ${chk('dsr', r.dsrReflexo, 'Calcular reflexo das HE e do adicional noturno no DSR (Súm. 172 TST)')}
      ${chk('e_dsr', r.interjornada.reflexoDSR, 'Incluir a interjornada no reflexo do DSR (natureza salarial — OJ 355)')}
      ${chk('perda', r.perdaDSR, 'Descontar o DSR e o feriado da semana com falta injustificada (Lei 605/49 art. 6º)')}
      ${chk('oj410', r.dobraSetimoDia, 'Pagar em dobro o 7º dia consecutivo trabalhado (OJ 410 SDI-1)')}</fieldset>
    <fieldset><legend>Tolerância, limites e banco de horas <span class="law">CLT 58 §1º · 59</span></legend><div class="grid g2">
      <div class="field"><label>Tolerância por marcação (min)</label><input type="number" name="t_m" value="${r.toleranciaMarcacao}"></div>
      <div class="field"><label>Tolerância diária (min)</label><input type="number" name="t_d" value="${r.toleranciaDiaria}"></div>
      <div class="hint" style="grid-column:span 2">Legal: 5 min por marcação e 10 min por dia (art. 58 §1º). Ampliar por norma coletiva é controvertido (Súm. 449 TST × art. 611-A / Tema 1.046 STF).</div>
      <div class="field"><label>Alerta de HE diária acima de (h)</label><input type="number" step="0.5" name="l_he" value="${r.limiteHEDiario / 60}"></div>
      <div class="field"><label>Alerta de jornada acima de (h)</label><input type="number" step="0.5" name="l_j" value="${r.limiteJornadaDiaria / 60}"></div></div>
      ${chk('b_on', r.bancoHoras.ativo, 'Banco de horas: créditos e débitos vão para saldo em vez de pagamento')}
      <div class="field" style="margin-top:.5rem"><label>Prazo de compensação (meses)</label><input type="number" name="b_m" value="${r.bancoHoras.prazoMeses}" style="width:120px"><div class="hint">6 meses por acordo individual escrito (art. 59 §5º); até 12 meses por CCT/ACT (art. 59 §2º).</div></div></fieldset>
    </div>`,
    onOpen(form) {
      form.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        syncBands(form);
        if (b.dataset.addband) {
          const t = b.dataset.addband;
          const list = r.faixas[t];
          const last = list[list.length - 1];
          if (!last.ate) last.ate = (list.length > 1 ? Number(list[list.length - 2].ate) : 0) + 120;
          list.push({ ate: null, pct: Number(last.pct) + 25 });
        }
        if (b.dataset.rmband) {
          const list = r.faixas[b.dataset.rmband];
          if (list.length > 1) list.splice(Number(b.dataset.i), 1);
          list[list.length - 1].ate = null;
        }
        if (b.dataset.addband || b.dataset.rmband) {
          const t = b.dataset.addband || b.dataset.rmband;
          form.querySelector(`[data-bands="${t}"]`).innerHTML = r.faixas[t].map((x, i) => bandRow(t, x, i)).join('');
        }
      });
    },
    onSave(form) {
      syncBands(form);
      const d = fd(form);
      for (const t of Object.keys(r.faixas)) {
        const l = r.faixas[t];
        if (l.some((b) => Number(b.pct) < 50)) return toast(`Faixa de ${DAY_TYPES[t]} abaixo de 50% (CF art. 7º XVI)`, 'err'), false;
        l[l.length - 1].ate = null;
      }
      Object.assign(r, {
        nome: d.nome || 'Regra',
        baseFaixas: d.baseFaixas,
        toleranciaMarcacao: Number(d.t_m),
        toleranciaDiaria: Number(d.t_d),
        limiteHEDiario: Number(d.l_he) * 60,
        limiteJornadaDiaria: Number(d.l_j) * 60,
        dsrReflexo: !!form.dsr.checked,
        noturno: { inicio: d.n_inicio, fim: d.n_fim, pct: Number(d.n_pct), horaReduzida: !!form.n_red.checked, prorrogacao: !!form.n_pro.checked, prorrogacaoMista: !!form.n_mista.checked },
        intrajornada: { minimoAcima6h: Number(d.i_6), minimoAte6h: Number(d.i_4), pct: Number(d.i_pct), modo: d.i_modo, maximo: Number(d.i_max), preAssinalado: !!form.i_pre.checked, tolerancia: Math.min(5, Number(d.i_tol) || 0), eventualMaxDias: Number(d.i_ev) || 0, pausaMinima: Number(d.i_pausa) || 0, usarHoraFicta: !!form.i_ficta.checked },
        interjornada: { minimo: Number(d.e_min) * 60, pct: Number(d.e_pct), sumula110: !!form.e_110.checked, reflexoDSR: !!form.e_dsr.checked },
        perdaDSR: !!form.perda.checked,
        dobraSetimoDia: !!form.oj410.checked,
        bancoHoras: { ativo: !!form.b_on.checked, prazoMeses: Number(d.b_m) || 6 },
      });
      if (r0) {
        Object.keys(r0).forEach((k) => k !== 'id' && delete r0[k]);
        Object.assign(r0, r);
      } else st.regras.push({ ...r, id: uid() });
      save('Regra salva');
      done();
    },
  });
  function syncBands(form) {
    $$('[data-b]', form).forEach((inp) => {
      const b = r.faixas[inp.dataset.b][Number(inp.dataset.i)];
      if (!b) return;
      if (inp.dataset.k === 'pct') b.pct = Number(inp.value);
      else b.ate = parseDurInput(inp.value);
    });
  }
}
const parseDurInput = (v) => {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d+)(?:[:h,.](\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 60 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
};

// ---------------------------------------------------------------- Ausências / atestados
export const TIPOS_AUSENCIA = [
  ['Atestado médico', true, 'Lei 605/49 art. 6º §2º'],
  ['Declaração de comparecimento', false, 'Horas — abono depende de CCT ou liberalidade da empresa'],
  ['Atestado de acompanhamento (filho até 6 anos)', true, 'CLT art. 473 XI — 1 dia/ano'],
  ['Consultas pré-natal (cônjuge)', true, 'CLT art. 473 X — até 6 consultas'],
  ['Exames preventivos de câncer', true, 'CLT art. 473 XII — até 3 dias/12 meses'],
  ['Licença casamento (gala)', true, 'CLT art. 473 II — 3 dias consecutivos'],
  ['Licença nojo (falecimento)', true, 'CLT art. 473 I — 2 dias consecutivos'],
  ['Licença-paternidade', true, 'ADCT art. 10 §1º — 5 dias (20 na Empresa Cidadã)'],
  ['Licença-maternidade', true, 'CLT art. 392 — 120 dias'],
  ['Doação de sangue', true, 'CLT art. 473 IV — 1 dia a cada 12 meses'],
  ['Alistamento eleitoral', true, 'CLT art. 473 V — até 2 dias'],
  ['Comparecimento em juízo / testemunha', true, 'CLT art. 473 VIII e art. 822'],
  ['Vestibular', true, 'CLT art. 473 VII (ENEM: interpretação extensiva)'],
  ['Serviço militar', true, 'CLT art. 473 VI'],
  ['Mesário / convocação eleitoral', true, 'Lei 9.504/97 art. 98 — 2 dias por dia de convocação'],
  ['Jurado (Tribunal do Júri)', true, 'CPP art. 441'],
  ['Consultas e exames da gestante', true, 'CLT art. 392 §4º II — mínimo de 6 consultas'],
  ['Aborto não criminoso', true, 'CLT art. 395 — 2 semanas'],
  ['Licença-maternidade por adoção', true, 'CLT art. 392-A'],
  ['Afastamento por doença (primeiros 15 dias)', true, 'Lei 8.213/91 art. 60 §3º — pagos pela empresa'],
  ['Férias', true, 'CLT art. 129'],
  ['Folga compensatória / banco de horas', true, 'Compensação'],
  ['Afastamento INSS', true, 'Lei 8.213/91 art. 60 — a partir do 16º dia'],
  ['Falta justificada (abonada pela empresa)', true, 'Liberalidade'],
  ['Falta injustificada', false, 'Desconto do dia e perda do DSR (Lei 605/49 art. 6º)'],
  ['Suspensão disciplinar', false, 'CLT art. 474 — máx. 30 dias'],
];

export function ausencias(el, { render }) {
  const st = S();
  const filtro = sessionStorage.getItem('ausFiltro') || '';
  const nome = (id) => st.funcionarios.find((f) => f.id === id)?.nome || '—';
  const list = st.ausencias.filter((a) => !filtro || a.funcionarioId === filtro).sort((a, b) => b.inicio.localeCompare(a.inicio));
  el.innerHTML = `<div class="card"><div class="card-head"><h2>Atestados, licenças e ausências</h2>
    <div class="row"><select id="filtro" style="width:240px"><option value="">Todos os funcionários</option>${st.funcionarios.map((f) => `<option value="${f.id}" ${f.id === filtro ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select>
    <button class="btn primary" id="novo">+ Lançar ausência</button></div></div>
    <p class="hint">Ausências abonadas por dia inteiro zeram a jornada prevista (não geram falta). Declarações por horas abatem atrasos/saídas antecipadas do dia.</p>
    <div class="table-wrap"><table><thead><tr><th>Funcionário</th><th>Tipo</th><th>Período</th><th>Duração</th><th class="c">Abona</th><th>CID / observação</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr><td>${esc(nome(a.funcionarioId))}</td><td>${esc(a.tipo)}</td><td>${fmtDate(a.inicio)}${a.fim && a.fim !== a.inicio ? ` a ${fmtDate(a.fim)}` : ''}</td>
      <td>${a.minutos ? `${fmtDur(a.minutos)} por dia` : 'Dia inteiro'}</td><td class="c">${a.abona !== false ? '<span class="badge ok">Sim</span>' : '<span class="badge bad">Não</span>'}</td>
      <td>${esc([a.cid, a.obs].filter(Boolean).join(' · '))}</td><td class="n"><button class="btn sm" data-edit="${a.id}">Editar</button> <button class="btn sm danger" data-del="${a.id}">Excluir</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nenhuma ausência lançada.</td></tr>'}
    </tbody></table></div></div>`;
  $('#filtro', el).addEventListener('change', (e) => {
    sessionStorage.setItem('ausFiltro', e.target.value);
    render();
  });
  $('#novo', el).addEventListener('click', () => editAusencia(null, render, filtro || ctx.empId));
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = st.ausencias.find((x) => x.id === (b.dataset.edit || b.dataset.del));
    if (b.dataset.edit) editAusencia(a, render);
    if (b.dataset.del && await confirmBox('Excluir esta ausência?')) {
      st.ausencias = st.ausencias.filter((x) => x.id !== a.id);
      store.log('Exclusão de ausência', `${nome(a.funcionarioId)} ${a.tipo} ${a.inicio}`);
      save('Ausência excluída');
      render();
    }
  });
}

export function editAusencia(a, done, empId, data) {
  const st = S();
  if (!st.funcionarios.length) return toast('Cadastre um funcionário primeiro', 'err');
  const v = a || { funcionarioId: empId || st.funcionarios[0].id, tipo: 'Atestado médico', inicio: data || todayISO(), fim: data || todayISO(), abona: true, minutos: 0 };
  modal({
    title: a ? 'Editar ausência' : 'Lançar atestado / ausência',
    body: `<div class="field"><label>Funcionário</label><select name="funcionarioId">${st.funcionarios.map((f) => `<option value="${f.id}" ${f.id === v.funcionarioId ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select></div>
    <div class="field"><label>Tipo</label><select name="tipo">${TIPOS_AUSENCIA.map(([t, ab, base]) => `<option value="${esc(t)}" data-abona="${ab}" ${t === v.tipo ? 'selected' : ''}>${esc(t)} — ${esc(base)}</option>`).join('')}</select></div>
    <div class="grid g2"><div class="field"><label>Início</label><input type="date" name="inicio" value="${esc(v.inicio)}"></div><div class="field"><label>Fim</label><input type="date" name="fim" value="${esc(v.fim || v.inicio)}"></div></div>
    <div class="grid g2"><div class="field"><label>Abrangência</label><select name="parcial"><option value="">Dia(s) inteiro(s)</option><option value="1" ${v.minutos ? 'selected' : ''}>Horas por dia</option></select></div>
    <div class="field"><label>Horas abonadas por dia</label><input name="horas" value="${v.minutos ? fmtDur(v.minutos) : ''}" placeholder="ex.: 2:30"></div></div>
    <label class="check" style="margin-bottom:.8rem"><input type="checkbox" name="abona" ${v.abona !== false ? 'checked' : ''}> Abona (não gera falta nem desconto)</label>
    <div class="grid g2"><div class="field"><label>CID (opcional)</label><input name="cid" value="${esc(v.cid)}"></div><div class="field"><label>Observação</label><input name="obs" value="${esc(v.obs)}"></div></div>
    <p class="hint">Atestado médico: a CID só pode constar com autorização do paciente (normas do CFM). Atenção à LGPD — dado pessoal sensível.</p>`,
    onOpen(form) {
      form.tipo.addEventListener('change', () => {
        form.abona.checked = form.tipo.selectedOptions[0].dataset.abona === 'true';
        if (/Declaração/.test(form.tipo.value)) form.parcial.value = '1';
      });
    },
    onSave(form) {
      const d = fd(form);
      if (!d.inicio) return toast('Informe a data', 'err'), false;
      const minutos = d.parcial ? parseDurInput(d.horas) : 0;
      if (d.parcial && !minutos) return toast('Informe as horas abonadas (ex.: 2:00)', 'err'), false;
      const fim = d.fim && d.fim >= d.inicio ? d.fim : d.inicio;
      const rec = { funcionarioId: d.funcionarioId, tipo: d.tipo, inicio: d.inicio, fim, minutos: minutos || 0, abona: !!form.abona.checked, cid: d.cid, obs: d.obs };
      if (a) Object.assign(a, rec);
      else st.ausencias.push({ id: uid(), ...rec });
      store.log(a ? 'Alteração de ausência' : 'Lançamento de ausência', `${rec.tipo} ${rec.inicio}`);
      save('Ausência salva');
      done?.();
    },
  });
}
export { perText, minutesOf, hm };

// ---------------------------------------------------------------- Ocorrência rápida no cartão de ponto
const RAPIDAS = [
  ['folga', 'Folga', 'Folga compensatória / banco de horas', true, 'dia'],
  ['atestado', 'Atestado médico', 'Atestado médico', true, 'dia'],
  ['abono', 'Abonar', 'Falta justificada (abonada pela empresa)', true, 'dia'],
  ['horas', 'Abonar horas', 'Declaração de comparecimento', true, 'horas'],
  ['falta', 'Falta injustificada', 'Falta injustificada', false, 'dia'],
  ['ferias', 'Férias', 'Férias', true, 'dia'],
  ['outro', 'Outra…', '', true, 'dia'],
];

/** Modal de lançamento rápido de ocorrência para um dia do cartão de ponto. */
export function lancarOcorrencia(emp, data, done) {
  const st = S();
  const existentes = st.ausencias.filter((a) => a.funcionarioId === emp.id && a.inicio <= data && (a.fim || a.inicio) >= data);
  const form = modal({
    title: `Ocorrência — ${WEEKDAYS[weekday(data)]}, ${fmtDate(data)}`,
    saveLabel: 'Lançar',
    body: `<p class="hint" style="margin-top:0">${esc(emp.nome)}</p>
    ${existentes.length ? `<div class="alert info" style="margin-bottom:.8rem"><b>Já lançado neste dia</b>${existentes.map((a) => `<div class="row" style="margin-top:.3rem"><span class="badge ${a.abona !== false ? 'ok' : 'bad'}">${esc(a.tipo)}</span><small>${fmtDate(a.inicio)}${a.fim && a.fim !== a.inicio ? ` a ${fmtDate(a.fim)}` : ''}${a.minutos ? ` · ${fmtDur(a.minutos)}` : ''}</small><span class="spacer"></span><button type="button" class="btn sm danger" data-rmaus="${a.id}">Remover</button></div>`).join('')}</div>` : ''}
    <label>Tipo de ocorrência</label>
    <div class="row" style="gap:.4rem;margin-bottom:.8rem">${RAPIDAS.map(([k, label], i) => `<label class="ocpick"><input type="radio" name="rap" value="${k}" ${i === 0 ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
    <div class="field" id="outroBox" hidden><label>Qual?</label><select name="tipoOutro">${TIPOS_AUSENCIA.map(([t, ab, base]) => `<option value="${esc(t)}" data-abona="${ab}">${esc(t)} — ${esc(base)}</option>`).join('')}</select></div>
    <div class="grid g3"><div class="field"><label>De</label><input type="date" name="inicio" value="${data}"></div>
      <div class="field"><label>Até</label><input type="date" name="fim" value="${data}"></div>
      <div class="field"><label>Abrangência</label><select name="parcial"><option value="">Dia(s) inteiro(s)</option><option value="1">Horas por dia</option></select></div></div>
    <div class="grid g2"><div class="field" id="horasBox" hidden><label>Horas por dia</label><input name="horas" placeholder="ex.: 2:30"></div>
      <div class="field"><label>Observação / CID</label><input name="obs" placeholder="opcional"></div></div>
    <label class="check"><input type="checkbox" name="abona" checked> Abona (não gera falta nem desconto)</label>
    <p class="hint" id="ocHint"></p>`,
    onOpen(f) {
      const sync = () => {
        const k = f.rap.value;
        const r = RAPIDAS.find((x) => x[0] === k);
        f.querySelector('#outroBox').hidden = k !== 'outro';
        if (k === 'outro') f.abona.checked = f.tipoOutro.selectedOptions[0].dataset.abona === 'true';
        else f.abona.checked = r[3];
        if (r[4] === 'horas') f.parcial.value = '1';
        else if (k !== 'outro') f.parcial.value = '';
        f.querySelector('#horasBox').hidden = !f.parcial.value;
        const tipo = k === 'outro' ? f.tipoOutro.value : r[2];
        const base = TIPOS_AUSENCIA.find((x) => x[0] === tipo)?.[2] || '';
        f.querySelector('#ocHint').textContent = `${tipo}${base ? ` — ${base}` : ''}`;
      };
      f.addEventListener('change', (e) => {
        if (e.target.name === 'parcial') f.querySelector('#horasBox').hidden = !f.parcial.value;
        else if (e.target.name !== 'abona') sync();
      });
      f.addEventListener('click', (e) => {
        const b = e.target.closest('[data-rmaus]');
        if (!b) return;
        const a = st.ausencias.find((x) => x.id === b.dataset.rmaus);
        st.ausencias = st.ausencias.filter((x) => x.id !== b.dataset.rmaus);
        store.log('Exclusão de ocorrência', `${emp.nome} ${a?.tipo} ${a?.inicio}`);
        save('Ocorrência removida');
        b.closest('.row').remove();
        done?.();
      });
      sync();
    },
    onSave(f) {
      const d = fd(f);
      const r = RAPIDAS.find((x) => x[0] === d.rap);
      const tipo = d.rap === 'outro' ? d.tipoOutro : r[2];
      const minutos = d.parcial ? parseDurInput(d.horas) : 0;
      if (d.parcial && !minutos) return toast('Informe as horas (ex.: 2:00)', 'err'), false;
      const inicio = d.inicio || data;
      const fim = d.fim && d.fim >= inicio ? d.fim : inicio;
      st.ausencias.push({ id: uid(), funcionarioId: emp.id, tipo, inicio, fim, minutos: minutos || 0, abona: !!f.abona.checked, cid: '', obs: d.obs });
      store.log('Lançamento de ocorrência', `${emp.nome}: ${tipo} ${fmtDate(inicio)}${fim !== inicio ? ` a ${fmtDate(fim)}` : ''}`);
      save('Ocorrência lançada');
      done?.();
    },
  });
  return form;
}
