import { store, seed, addDemo } from '../store.js';
import { ctx } from '../context.js';
import { esc, brl, toast, $, dur, download, csv, confirmBox, num } from '../ui.js';
import { computeMonth, DAY_TYPES } from '../engine.js';
import { WEEKDAYS_SHORT, fmtDate, weekday, MONTHS, toHours, fmtDur } from '../time.js';
import { previstoText } from './operacao.js';
import { inArtifact } from '../platform.js';

const S = () => store.state;
const vinculo = (emp) => {
  const st = S();
  return emp.escalaId ? `Escala ${st.escalas.find((e) => e.id === emp.escalaId)?.nome || ''}` : st.jornadas.find((j) => j.id === emp.jornadaId)?.nome || '';
};
const allMonth = () => S().funcionarios.map((emp) => {
  const m = computeMonth({ employee: emp, year: ctx.year, month: ctx.month, db: S() });
  return { emp, m };
});
const nivelBadge = (n) => ({ alto: 'bad', medio: 'warn', info: '' }[n] ?? '');
const faixaLbl = (f) => `${f.tipo === 'intra' ? 'Intervalo suprimido' : DAY_TYPES[f.tipo] || f.tipo} ${f.pct}%`;

// ---------------------------------------------------------------- Painel
export function painel(el, { go }) {
  const st = S();
  if (!st.funcionarios.length) {
    el.innerHTML = `<div class="card empty"><h2>Bem-vindo ao Efficio Ponto</h2><p>Comece cadastrando funcionários, jornadas e regras de cálculo.</p><a class="btn primary" href="#funcionarios">Cadastrar funcionário</a></div>`;
    return;
  }
  const rows = allMonth();
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  const exemplo = st.funcionarios.some((f) => f.exemplo);
  el.innerHTML = `${exemplo ? '<div class="alert info no-print"><b>Dados de exemplo carregados</b>Os funcionários marcados “(exemplo)” mostram os recursos do sistema. Remova-os em Funcionários ou em Empresa e backup → “Começar do zero”.</div>' : ''}
    <div class="grid g4" style="margin-bottom:1rem">
      <div class="kpi"><div class="lbl">Funcionários</div><div class="val">${rows.length}</div><div class="sub">${MONTHS[ctx.month - 1]}/${ctx.year}</div></div>
      <div class="kpi"><div class="lbl">Horas extras</div><div class="val">${dur(sum((r) => r.m.totais.extras))}</div><div class="sub">${brl(sum((r) => r.m.valores.heTotal))} + DSR ${brl(sum((r) => r.m.valores.dsr))}</div></div>
      <div class="kpi"><div class="lbl">Adicional noturno</div><div class="val">${dur(sum((r) => r.m.totais.noturno))}</div><div class="sub">${brl(sum((r) => r.m.valores.noturno + r.m.valores.oj97))}</div></div>
      <div class="kpi"><div class="lbl">Intervalos suprimidos</div><div class="val">${dur(sum((r) => r.m.totais.intraSuprimido + r.m.totais.interSuprimido))}</div><div class="sub">${brl(sum((r) => r.m.valores.intra + r.m.valores.inter))}</div></div>
      <div class="kpi"><div class="lbl">Total de adicionais</div><div class="val">${brl(sum((r) => r.m.valores.total))}</div><div class="sub">estimativa do mês</div></div>
      <div class="kpi"><div class="lbl">Atrasos / faltas</div><div class="val">${dur(sum((r) => r.m.totais.debito))}</div><div class="sub">${brl(sum((r) => r.m.valores.descontoDebito))}</div></div>
      <div class="kpi"><div class="lbl">Abonos</div><div class="val">${dur(sum((r) => r.m.totais.abonado))}</div><div class="sub">atestados e licenças</div></div>
      <div class="kpi"><div class="lbl">Horas trabalhadas</div><div class="val">${dur(sum((r) => r.m.totais.trabalhado))}</div><div class="sub">previstas ${dur(sum((r) => r.m.totais.previsto))}</div></div>
    </div>
    <div class="card"><div class="card-head"><h2>Resumo por funcionário</h2><button class="btn" id="csv">Exportar CSV</button></div>
    <div class="table-wrap"><table><thead><tr><th>Funcionário</th><th>Jornada</th><th class="n">Previsto</th><th class="n">Trabalhado</th><th class="n">Extras</th><th class="n">Noturno</th><th class="n">Débito</th><th class="n">Intra/Inter sup.</th><th class="n">Adicionais</th><th></th></tr></thead><tbody>
    ${rows.map(({ emp, m }) => `<tr><td><b>${esc(emp.nome)}</b></td><td><small>${esc(vinculo(emp))}</small></td><td class="n">${dur(m.totais.previsto)}</td><td class="n">${dur(m.totais.trabalhado)}</td>
      <td class="n">${m.banco ? `<span class="badge">banco ${fmtDur(m.banco.saldo)}</span>` : `<span class="pos">${dur(m.totais.extras)}</span>`}</td><td class="n">${dur(m.totais.noturno)}</td><td class="n">${m.totais.debito ? `<span class="neg">${dur(m.totais.debito)}</span>` : '—'}</td>
      <td class="n">${dur(m.totais.intraSuprimido + m.totais.interSuprimido)}</td><td class="n">${brl(m.valores.total)}</td>
      <td class="n"><button class="btn sm" data-ap="${emp.id}">Apuração</button></td></tr>`).join('')}
    </tbody></table></div></div>`;
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ap]');
    if (b) {
      ctx.empId = b.dataset.ap;
      ctx.save();
      go('apuracao');
    }
  });
  $('#csv', el).addEventListener('click', () => exportResumo(rows));
}

function exportResumo(rows) {
  const faixas = [...new Set(rows.flatMap((r) => r.m.totais.faixas.map(faixaLbl)))].sort();
  const head = ['Funcionário', 'CPF', 'Matrícula', 'Previsto (h)', 'Trabalhado (h)', 'Extras (h)', ...faixas.map((f) => `HE ${f} (h)`), 'Noturno (h)', 'HE noturnas (h)', 'Débito (h)', 'Abonado (h)', 'Intra suprimido (h)', 'Inter suprimido (h)', 'Hora normal', 'Valor HE', 'Adic. noturno', 'Reflexo noturno s/ HE', 'Intrajornada', 'Interjornada', 'DSR s/ HE', 'Total adicionais', 'Desconto débito', 'Saldo banco (h)'];
  const body = rows.map(({ emp, m }) => {
    const t = m.totais;
    const v = m.valores;
    return [emp.nome, emp.cpf, emp.matricula, toHours(t.previsto), toHours(t.trabalhado), toHours(t.extras), ...faixas.map((f) => toHours(t.faixas.find((x) => faixaLbl(x) === f)?.min || 0)), toHours(t.noturno), toHours(t.extrasNoturnas), toHours(t.debito), toHours(t.abonado), toHours(t.intraSuprimido), toHours(t.interSuprimido), v.horaNormal, v.heTotal, v.noturno, v.oj97, v.intra, v.inter, v.dsr, v.total, v.descontoDebito, m.banco ? toHours(m.banco.saldo) : ''].map((x) => (typeof x === 'number' ? String(x).replace('.', ',') : x));
  });
  download(`resumo-ponto-${ctx.year}-${String(ctx.month).padStart(2, '0')}.csv`, csv([head, ...body]), 'text/csv');
}

// ---------------------------------------------------------------- Apuração / espelho
export function apuracao(el, { go }) {
  const st = S();
  const emp = ctx.employee();
  if (!emp) {
    el.innerHTML = '<div class="card empty">Cadastre um funcionário primeiro.</div>';
    return;
  }
  const m = computeMonth({ employee: emp, year: ctx.year, month: ctx.month, db: st });
  const t = m.totais;
  const v = m.valores;
  const R = m.rules;
  const days = m.days;
  const cls = (d) => [d.futuro ? 'future' : '', d.exp.tipo === 'feriado' ? 'holiday' : '', d.exp.tipo === 'abono' ? 'abono' : '', ['dsr', 'folga'].includes(d.exp.tipo) ? 'weekend' : ''].join(' ');
  el.innerHTML = `<div class="row no-print" style="margin-bottom:1rem"><button class="btn" id="edit">← Editar cartão</button><span class="spacer"></span>
      <button class="btn" id="csvd">Exportar CSV diário</button><button class="btn primary" id="print">🖨 ${inArtifact ? 'Baixar espelho para imprimir' : 'Imprimir / salvar PDF'}</button></div>
    <div class="card"><div class="card-head"><div><h2 style="margin:0">Espelho de ponto — ${MONTHS[ctx.month - 1]}/${ctx.year}</h2><small>${esc(st.empresa.nome)}${st.empresa.cnpj ? ` · CNPJ ${esc(st.empresa.cnpj)}` : ''}</small></div></div>
      <div class="espelho-head">
        <div><b>Funcionário</b>${esc(emp.nome)}</div><div><b>CPF / PIS</b>${esc(emp.cpf || '—')} ${emp.pis ? `/ ${esc(emp.pis)}` : ''}</div><div><b>Cargo</b>${esc(emp.cargo || '—')}</div><div><b>Admissão</b>${fmtDate(emp.admissao) || '—'}</div>
        <div><b>Jornada / escala</b>${esc(vinculo(emp))}</div><div><b>Regra de cálculo</b>${esc(R.nome)}</div>
        ${m.periodo ? `<div><b>Período apurado</b>${fmtDate(m.periodo.inicio)} a ${fmtDate(m.periodo.fim)}</div>` : ''}
      </div>
      <div class="table-wrap"><table><thead><tr><th>Data</th><th>Dia</th><th>Previsto</th><th>Marcações</th><th class="n">Trab.</th><th class="n">Extras</th><th>Faixas</th><th class="n">Not.</th><th class="n">HE not.</th><th class="n">Débito</th><th class="n">Abono</th><th class="n">Intra</th><th class="n">Inter</th><th>Ocorrências</th></tr></thead><tbody>
      ${days.map((d) => `<tr class="${cls(d)}">
        <td>${fmtDate(d.date).slice(0, 5)}</td><td>${WEEKDAYS_SHORT[weekday(d.date)]}</td><td style="font-size:.78rem">${esc(previstoText(d.exp))}</td>
        <td style="font-size:.8rem;white-space:nowrap">${esc(d.punches.join(' '))}${d.rec?.origem === 'importado' ? ' <span class="badge gray" title="Importado">imp</span>' : ''}</td>
        ${d.futuro ? '<td colspan="10"></td>' : `<td class="n">${dur(d.trabalhado)}</td><td class="n">${dur(d.extras)}</td><td style="font-size:.75rem">${d.faixas.map((f) => `${f.pct}%: ${fmtDur(f.min)}`).join('<br>')}</td>
        <td class="n">${dur(d.noturno)}</td><td class="n">${dur(d.extrasNoturnas)}</td><td class="n">${dur(d.debito)}</td><td class="n">${dur(d.abonado)}</td><td class="n">${dur(d.intra.suprimido)}</td><td class="n">${dur(d.inter.suprimido)}</td>
        <td style="font-size:.75rem">${esc([d.exp.ausencia ? `${d.exp.ausencia.tipo}${d.exp.ausencia.minutos ? ` (${fmtDur(d.exp.ausencia.minutos)})` : ''}` : '', d.rec?.obs].filter(Boolean).join('; '))}${d.alertas.length ? `<span class="no-print muted">${d.exp.ausencia || d.rec?.obs ? '; ' : ''}${esc(d.alertas.map((x) => x.msg).join('; '))}</span>` : ''}</td>`}</tr>`).join('')}
      </tbody><tfoot><tr><td colspan="4">Totais</td><td class="n">${dur(t.trabalhado)}</td><td class="n">${dur(t.extras)}</td><td></td><td class="n">${dur(t.noturno)}</td><td class="n">${dur(t.extrasNoturnas)}</td><td class="n">${dur(t.debito)}</td><td class="n">${dur(t.abonado)}</td><td class="n">${dur(t.intraSuprimido)}</td><td class="n">${dur(t.interSuprimido)}</td><td></td></tr></tfoot></table></div>
    </div>
    <div>
      <div class="card"><h3>Resumo de horas</h3><table><tbody>
        <tr><td>Horas previstas</td><td class="n">${dur(t.previsto)}</td></tr>
        <tr><td>Horas trabalhadas (com hora noturna reduzida)</td><td class="n">${dur(t.trabalhado)}</td></tr>
        <tr><td>Horas trabalhadas (relógio)</td><td class="n">${dur(t.trabalhadoReal)}</td></tr>
        ${t.faixas.map((f) => `<tr><td>&nbsp;&nbsp;HE ${esc(faixaLbl(f))}</td><td class="n">${fmtDur(f.min)}</td></tr>`).join('')}
        <tr><td><b>Total de horas extras</b></td><td class="n"><b>${dur(t.extras)}</b></td></tr>
        <tr><td>Horas noturnas (fictas)</td><td class="n">${dur(t.noturno)}</td></tr>
        <tr><td>Horas extras noturnas</td><td class="n">${dur(t.extrasNoturnas)}</td></tr>
        <tr><td>Intervalo intrajornada suprimido / pago</td><td class="n">${dur(t.intraSuprimido)} / ${dur(t.intraPago)}</td></tr>
        <tr><td>Interjornada suprimida</td><td class="n">${dur(t.interSuprimido)}</td></tr>
        <tr><td>Atrasos e faltas (débito)</td><td class="n">${dur(t.debito)}</td></tr>
        <tr><td>Horas abonadas</td><td class="n">${dur(t.abonado)}</td></tr>
        <tr><td>Dias trabalhados</td><td class="n">${t.diasTrabalhados}</td></tr>
        ${m.banco ? `<tr><td><b>Banco de horas — crédito / débito / saldo do mês</b></td><td class="n"><b>${fmtDur(m.banco.credito)} / ${fmtDur(m.banco.debito)} / ${fmtDur(m.banco.saldo)}</b></td></tr>` : ''}
      </tbody></table></div>
    </div>
    <div class="sign"><div>${esc(emp.nome)}<br><small>Empregado</small></div><div>${esc(st.empresa.responsavel || st.empresa.nome)}<br><small>Empregador</small></div></div>
    <p class="hint no-print">Apuração automatizada para conferência. Valide com a convenção coletiva aplicável e com o profissional responsável antes de lançar em folha ou utilizar em processo.</p>`;
  $('#edit', el).addEventListener('click', () => go('cartao'));
  $('#print', el).addEventListener('click', async () => {
    if (!inArtifact) return window.print();
    // páginas incorporadas não imprimem: gera um HTML autônomo para abrir e imprimir/salvar em PDF
    let css = '';
    try {
      css = await (await fetch('css/app.css')).text();
    } catch {
      /* sem estilos */
    }
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.no-print').forEach((n) => n.remove());
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Espelho de ponto — ${esc(emp.nome)} — ${MONTHS[ctx.month - 1]}/${ctx.year}</title><style>${css}</style><style>@page{size:A4 landscape;margin:10mm}.sign{display:flex!important}</style></head><body onload="setTimeout(()=>print(),300)"><div class="content">${clone.innerHTML}</div></body></html>`;
    download(`espelho-${emp.nome.replace(/\W+/g, '-')}-${ctx.year}-${String(ctx.month).padStart(2, '0')}.html`, html, 'text/html');
  });
  $('#csvd', el).addEventListener('click', () => {
    const head = ['Data', 'Dia', 'Previsto', 'Marcações', 'Trabalhado', 'Extras', 'Faixas', 'Noturno', 'HE noturnas', 'Débito', 'Abonado', 'Intra suprimido', 'Inter suprimido', 'Ocorrências'];
    const body = days.filter((d) => !d.futuro).map((d) => [fmtDate(d.date), WEEKDAYS_SHORT[weekday(d.date)], previstoText(d.exp), d.punches.join(' '), fmtDur(d.trabalhado), fmtDur(d.extras), d.faixas.map((f) => `${f.pct}%=${fmtDur(f.min)}`).join(' '), fmtDur(d.noturno), fmtDur(d.extrasNoturnas), fmtDur(d.debito), fmtDur(d.abonado), fmtDur(d.intra.suprimido), fmtDur(d.inter.suprimido), d.alertas.map((x) => x.msg).join(' | ')]);
    download(`espelho-${emp.nome.replace(/\W+/g, '-')}-${ctx.year}-${String(ctx.month).padStart(2, '0')}.csv`, csv([head, ...body]), 'text/csv');
  });
}

// ---------------------------------------------------------------- Empresa e backup
export function config(el, { render }) {
  const st = S();
  el.innerHTML = `<div class="grid g2">
    <div class="card"><h2>Dados da empresa</h2><form id="emp">
      <div class="field"><label>Razão social</label><input name="nome" value="${esc(st.empresa.nome)}"></div>
      <div class="grid g2"><div class="field"><label>CNPJ</label><input name="cnpj" value="${esc(st.empresa.cnpj)}"></div><div class="field"><label>Responsável (assinatura do espelho)</label><input name="responsavel" value="${esc(st.empresa.responsavel)}"></div></div>
      <button class="btn primary">Salvar</button></form></div>
    <div class="card"><h2>Backup e restauração</h2>
      <p class="hint">Os dados ficam no armazenamento deste navegador. Exporte backups regularmente e guarde em local seguro (contém dados pessoais — LGPD).</p>
      <div class="row"><button class="btn primary" id="exp">⬇ Exportar backup (JSON)</button><label class="btn" style="margin:0">⬆ Restaurar backup<input type="file" id="imp" accept=".json" hidden></label></div>
      <hr style="border:0;border-top:1px solid var(--border);margin:1rem 0">
      <div class="row"><button class="btn" id="demo">Adicionar dados de exemplo</button><button class="btn danger" id="zero">Começar do zero</button></div>
      <p class="hint">“Começar do zero” apaga funcionários, marcações e ausências e mantém jornadas, escalas, regras e feriados.</p></div></div>
    <div class="card"><h2>Trilha de alterações</h2><p class="hint">Registro das inclusões, importações e alterações de marcações, para rastreabilidade dos ajustes (Portaria MTP 671/2021).</p>
      <div class="table-wrap" style="max-height:340px"><table><thead><tr><th>Quando</th><th>Ação</th><th>Detalhe</th></tr></thead><tbody>
      ${(st.auditoria || []).slice(0, 200).map((x) => `<tr><td>${new Date(x.quando).toLocaleString('pt-BR')}</td><td>${esc(x.acao)}</td><td>${esc(x.detalhe)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Sem registros.</td></tr>'}</tbody></table></div></div>`;
  $('#emp', el).addEventListener('submit', (e) => {
    e.preventDefault();
    Object.assign(st.empresa, Object.fromEntries(new FormData(e.target).entries()));
    store.save();
    toast('Empresa salva');
  });
  $('#exp', el).addEventListener('click', () => download(`efficio-ponto-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(st, null, 1), 'application/json'));
  $('#imp', el).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data.funcionarios || !data.regras) throw new Error('Arquivo não é um backup do Efficio Ponto');
      if (!await confirmBox('Substituir todos os dados atuais pelo backup?')) return;
      store.replace(data);
      toast('Backup restaurado');
      render();
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  $('#demo', el).addEventListener('click', () => {
    addDemo(st);
    store.save();
    toast('Dados de exemplo adicionados');
    render();
  });
  $('#zero', el).addEventListener('click', async () => {
    if (!await confirmBox('Apagar funcionários, marcações e ausências? Exporte um backup antes, se necessário.')) return;
    const s = seed();
    Object.assign(s, { funcionarios: [], ponto: {}, ausencias: [], empresa: st.empresa, jornadas: st.jornadas, escalas: st.escalas, regras: st.regras, feriados: st.feriados });
    store.replace(s);
    ctx.empId = '';
    ctx.save();
    toast('Dados apagados');
    render();
  });
}
