import { store, seed, addDemo } from '../store.js';
import { ctx } from '../context.js';
import { esc, brl, toast, $, dur, download, csv, confirmBox, num } from '../ui.js';
import { computeMonth, DAY_TYPES } from '../engine.js';
import { analyzeMonth } from '../analysis.js';
import { WEEKDAYS_SHORT, fmtDate, weekday, MONTHS, toHours, fmtDur } from '../time.js';
import { previstoText } from './operacao.js';
import { iaDisponivel, setIaConfig, IA_MODEL } from '../ia.js';
import { inArtifact } from '../platform.js';

const S = () => store.state;
const vinculo = (emp) => {
  const st = S();
  return emp.escalaId ? `Escala ${st.escalas.find((e) => e.id === emp.escalaId)?.nome || ''}` : st.jornadas.find((j) => j.id === emp.jornadaId)?.nome || '';
};
const allMonth = () => S().funcionarios.map((emp) => {
  const m = computeMonth({ employee: emp, year: ctx.year, month: ctx.month, db: S() });
  return { emp, m, a: analyzeMonth(m) };
});
const nivelBadge = (n) => ({ alto: 'bad', medio: 'warn', info: '' }[n] ?? '');
const faixaLbl = (f) => `${DAY_TYPES[f.tipo] || f.tipo} ${f.pct}%`;
const alertHtml = (x) => `<div class="alert ${x.nivel}"><b>${esc(x.titulo)}</b>${esc(x.detalhe)}<div class="base">${esc(x.base)}</div></div>`;
const sugHtml = (x) => `<div class="alert sug"><b>${esc(x.titulo)}</b>${esc(x.detalhe)}<div class="base">${esc(x.impacto)}</div></div>`;

// ---------------------------------------------------------------- Painel
export function painel(el, { go }) {
  const st = S();
  if (!st.funcionarios.length) {
    el.innerHTML = `<div class="card empty"><h2>Bem-vindo ao Efficio Ponto</h2><p>Comece cadastrando funcionários, jornadas e regras de cálculo.</p><a class="btn primary" href="#funcionarios">Cadastrar funcionário</a></div>`;
    return;
  }
  const rows = allMonth();
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  const altos = sum((r) => r.a.alertas.filter((x) => x.nivel === 'alto').length);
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
      <div class="kpi"><div class="lbl">Alertas críticos</div><div class="val" style="color:${altos ? 'var(--bad)' : 'var(--ok)'}">${altos}</div><div class="sub"><a href="#analise">ver conformidade</a></div></div>
    </div>
    <div class="card"><div class="card-head"><h2>Resumo por funcionário</h2><button class="btn" id="csv">Exportar CSV</button></div>
    <div class="table-wrap"><table><thead><tr><th>Funcionário</th><th>Jornada</th><th class="n">Previsto</th><th class="n">Trabalhado</th><th class="n">Extras</th><th class="n">Noturno</th><th class="n">Débito</th><th class="n">Intra/Inter sup.</th><th class="n">Adicionais</th><th>Alertas</th><th></th></tr></thead><tbody>
    ${rows.map(({ emp, m, a }) => `<tr><td><b>${esc(emp.nome)}</b></td><td><small>${esc(vinculo(emp))}</small></td><td class="n">${dur(m.totais.previsto)}</td><td class="n">${dur(m.totais.trabalhado)}</td>
      <td class="n">${m.banco ? `<span class="badge">banco ${fmtDur(m.banco.saldo)}</span>` : `<span class="pos">${dur(m.totais.extras)}</span>`}</td><td class="n">${dur(m.totais.noturno)}</td><td class="n">${m.totais.debito ? `<span class="neg">${dur(m.totais.debito)}</span>` : '—'}</td>
      <td class="n">${dur(m.totais.intraSuprimido + m.totais.interSuprimido)}</td><td class="n">${brl(m.valores.total)}</td>
      <td>${['alto', 'medio'].map((n) => { const c = a.alertas.filter((x) => x.nivel === n).length; return c ? `<span class="badge ${nivelBadge(n)}">${c} ${n === 'alto' ? 'crítico(s)' : 'atenção'}</span> ` : ''; }).join('') || '<span class="badge ok">OK</span>'}</td>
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
  const a = analyzeMonth(m);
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
        <div><b>Jornada / escala</b>${esc(vinculo(emp))}</div><div><b>Regra de cálculo</b>${esc(R.nome)}</div><div><b>Divisor / hora normal</b>${v.divisor} / ${brl(v.horaNormal)}</div><div><b>Salário + adicionais fixos</b>${brl(v.base)}${!v.base ? ' <span class="badge warn no-print">cadastre o salário</span>' : ''}</div>
        ${m.periodo ? `<div><b>Período apurado</b>${fmtDate(m.periodo.inicio)} a ${fmtDate(m.periodo.fim)}</div>` : ''}
      </div>
      <div class="table-wrap"><table><thead><tr><th>Data</th><th>Dia</th><th>Previsto</th><th>Marcações</th><th class="n">Trab.</th><th class="n">Extras</th><th>Faixas</th><th class="n">Not.</th><th class="n">HE not.</th><th class="n">Débito</th><th class="n">Abono</th><th class="n">Intra</th><th class="n">Inter</th><th>Ocorrências</th></tr></thead><tbody>
      ${days.map((d) => `<tr class="${cls(d)}">
        <td>${fmtDate(d.date).slice(0, 5)}</td><td>${WEEKDAYS_SHORT[weekday(d.date)]}</td><td style="font-size:.78rem">${esc(previstoText(d.exp))}</td>
        <td style="font-size:.8rem;white-space:nowrap">${esc(d.punches.join(' '))}${d.rec?.origem === 'importado' ? ' <span class="badge gray" title="Importado">imp</span>' : ''}</td>
        ${d.futuro ? '<td colspan="10"></td>' : `<td class="n">${dur(d.trabalhado)}</td><td class="n">${dur(d.extras)}</td><td style="font-size:.75rem">${d.faixas.map((f) => `${f.pct}%: ${fmtDur(f.min)}`).join('<br>')}</td>
        <td class="n">${dur(d.noturno)}</td><td class="n">${dur(d.extrasNoturnas)}</td><td class="n">${dur(d.debito)}</td><td class="n">${dur(d.abonado)}</td><td class="n">${dur(d.intra.suprimido)}</td><td class="n">${dur(d.inter.suprimido)}</td>
        <td style="font-size:.75rem">${esc([d.rec?.obs, ...d.alertas.map((x) => x.msg)].filter(Boolean).join('; '))}</td>`}</tr>`).join('')}
      </tbody><tfoot><tr><td colspan="4">Totais</td><td class="n">${dur(t.trabalhado)}</td><td class="n">${dur(t.extras)}</td><td></td><td class="n">${dur(t.noturno)}</td><td class="n">${dur(t.extrasNoturnas)}</td><td class="n">${dur(t.debito)}</td><td class="n">${dur(t.abonado)}</td><td class="n">${dur(t.intraSuprimido)}</td><td class="n">${dur(t.interSuprimido)}</td><td></td></tr></tfoot></table></div>
    </div>
    <div class="grid g2">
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
      <div class="card"><h3>Valores estimados</h3><table><tbody>
        <tr><td>Hora normal (${brl(v.base)} ÷ ${v.divisor})</td><td class="n">${brl(v.horaNormal)}</td></tr>
        ${v.he.map((h) => `<tr><td>HE ${esc(faixaLbl(h))} — ${num(h.min / 60)}h × ${brl(v.horaNormal)} × ${num(1 + h.pct / 100)}</td><td class="n">${brl(h.valor)}</td></tr>`).join('')}
        <tr><td>Adicional noturno ${R.noturno.pct}% <span class="law">CLT 73</span></td><td class="n">${brl(v.noturno)}</td></tr>
        <tr><td>Adicional noturno sobre HE noturnas <span class="law">OJ 97</span></td><td class="n">${brl(v.oj97)}</td></tr>
        <tr><td>Dobra do 7º dia consecutivo trabalhado <span class="law">OJ 410</span></td><td class="n">${brl(v.oj410)}</td></tr>
        <tr><td>Intervalo intrajornada (indenizatório após 11/11/2017) <span class="law">CLT 71 §4º</span></td><td class="n">${brl(v.intra)}</td></tr>
        <tr><td>Interjornada <span class="law">OJ 355</span></td><td class="n">${brl(v.inter)}</td></tr>
        <tr><td>Reflexo no DSR (${v.diasDSR} DSR/feriados ÷ ${v.diasUteis} dias úteis)${m.rules.interjornada.reflexoDSR ? ', inclui interjornada' : ''} <span class="law">Súm. 172</span></td><td class="n">${brl(v.dsr)}</td></tr>
        <tr><td><b>Total de adicionais</b></td><td class="n"><b>${brl(v.total)}</b></td></tr>
        <tr><td>Desconto de atrasos/faltas (referência)</td><td class="n neg">${brl(v.descontoDebito)}</td></tr>
        ${v.dsrPerdidos ? `<tr><td>Perda de ${v.dsrPerdidos} DSR/feriado por falta injustificada <span class="law">Lei 605 art. 6º</span></td><td class="n neg">${brl(v.descontoDSR)}</td></tr>` : ''}
      </tbody></table>
      <p class="hint">Reflexos em 13º, férias + 1/3 e FGTS (8%) incidem sobre as parcelas salariais habituais (HE, adicional noturno e DSR). O intervalo intrajornada pós-reforma tem natureza indenizatória.</p></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>Alertas de conformidade (${a.alertas.length})</h3>${a.alertas.map(alertHtml).join('') || '<p class="muted">Nenhum alerta no período. ✔</p>'}</div>
      <div class="card"><h3>Sugestões de melhoria (${a.sugestoes.length})</h3>${a.sugestoes.map(sugHtml).join('') || '<p class="muted">Sem sugestões para o período.</p>'}</div>
    </div>
    <div class="sign"><div>${esc(emp.nome)}<br><small>Empregado</small></div><div>${esc(st.empresa.responsavel || st.empresa.nome)}<br><small>Empregador</small></div></div>
    <p class="hint">Apuração automatizada para conferência. Valide com a convenção coletiva aplicável e com o profissional responsável antes de lançar em folha ou utilizar em processo.</p>`;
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

// ---------------------------------------------------------------- Conformidade
export function analise(el, { go }) {
  const rows = allMonth();
  if (!rows.length) {
    el.innerHTML = '<div class="card empty">Cadastre funcionários para analisar.</div>';
    return;
  }
  const allAlerts = rows.flatMap((r) => r.a.alertas.map((x) => ({ ...x, emp: r.emp })));
  const byCode = {};
  allAlerts.forEach((x) => ((byCode[x.codigo] ||= { ...x, emps: [] }).emps.push(x.emp.nome)));
  const ordem = ['alto', 'medio', 'info'];
  const custoRisco = rows.reduce((s, r) => s + r.m.valores.intra + r.m.valores.inter, 0);
  const heTot = rows.reduce((s, r) => s + r.m.totais.extras, 0);
  const top = [...rows].sort((a, b) => b.m.totais.extras - a.m.totais.extras).filter((r) => r.m.totais.extras > 0).slice(0, 5);
  const nAlto = allAlerts.filter((x) => x.nivel === 'alto').length;
  const nMedio = allAlerts.filter((x) => x.nivel === 'medio').length;
  const score = Math.max(0, 100 - nAlto * 10 - nMedio * 4);
  el.innerHTML = `<div class="grid g4" style="margin-bottom:1rem">
      <div class="kpi"><div class="lbl">Índice de conformidade</div><div class="val" style="color:${score >= 80 ? 'var(--ok)' : score >= 50 ? 'var(--warn)' : 'var(--bad)'}">${score}/100</div><div class="sub">−10 por alerta crítico, −4 por atenção</div></div>
      <div class="kpi"><div class="lbl">Alertas críticos</div><div class="val">${nAlto}</div><div class="sub">${nMedio} de atenção</div></div>
      <div class="kpi"><div class="lbl">Custo de intervalos suprimidos</div><div class="val">${brl(custoRisco)}</div><div class="sub">evitável com gestão de escala</div></div>
      <div class="kpi"><div class="lbl">Horas extras no mês</div><div class="val">${dur(heTot)}</div><div class="sub">${rows.filter((r) => r.m.totais.extras > 0).length} funcionário(s)</div></div></div>
    <div class="grid g2">
      <div class="card"><h2>Riscos encontrados na empresa</h2>
        ${Object.values(byCode).sort((a, b) => ordem.indexOf(a.nivel) - ordem.indexOf(b.nivel)).map((x) => `<div class="alert ${x.nivel}"><b>${esc(x.titulo)} — ${x.emps.length} funcionário(s)</b>${esc(x.emps.join(', '))}<div class="base">${esc(x.base)}</div></div>`).join('') || '<p class="muted">Nenhum risco identificado. ✔</p>'}</div>
      <div class="card"><h2>Recomendações gerais</h2>
        ${top.length ? `<div class="alert sug"><b>Concentração de horas extras</b>${top.map((r) => `${esc(r.emp.nome)}: ${fmtDur(r.m.totais.extras)}`).join(' · ')}<div class="base">Redistribua demandas ou avalie reforço de equipe nos setores com maior concentração.</div></div>` : ''}
        ${byCode.INTRA_SUPRIMIDO ? '<div class="alert sug"><b>Política de intervalo</b>Oriente gestores a não permitir retorno antes de 1h de intervalo ou negocie, via CCT/ACT, intervalo de 30 min (art. 611-A III).<div class="base">Elimina pagamentos do art. 71 §4º.</div></div>' : ''}
        ${byCode.HE_ACIMA_LIMITE || byCode.JORNADA_EXCESSIVA ? '<div class="alert sug"><b>Limite diário de prorrogação</b>Exija autorização prévia para horas extras e acompanhe jornadas acima de 10h.<div class="base">CLT art. 59 (máx. 2h extras/dia) e art. 61 (necessidade imperiosa).</div></div>' : ''}
        ${byCode.DSR_SETIMO_DIA || byCode.SEM_DOMINGO ? '<div class="alert sug"><b>Escala de folgas</b>Cadastre escalas de revezamento (6x1, 5x2) garantindo folga antes do 7º dia e domingos de folga periódicos.<div class="base">CLT art. 67; OJ 410 SDI-1; Lei 10.101/2000 art. 6º.</div></div>' : ''}
        <div class="alert sug"><b>Acordos e documentação</b>Mantenha acordos de compensação/banco de horas escritos e assinados, a CCT vigente arquivada e espelhos de ponto assinados mensalmente.<div class="base">CLT arts. 59 §§2º, 5º e 6º e 74 §2º; Súm. 85 e 338 TST.</div></div>
        <div class="alert sug"><b>Guarda dos registros</b>Preserve cartões de ponto e AFD por no mínimo 5 anos (prescrição quinquenal — CF art. 7º XXIX).<div class="base">Controle de ponto obrigatório acima de 20 empregados por estabelecimento (CLT art. 74 §2º).</div></div>
      </div></div>
    <div class="card"><h2>Detalhe por funcionário</h2>${rows.map(({ emp, a }) => `<details style="border-bottom:1px solid var(--border);padding:.6rem 0"><summary style="cursor:pointer"><b>${esc(emp.nome)}</b> — ${a.alertas.length} alerta(s), ${a.sugestoes.length} sugestão(ões) <button class="btn sm" data-ap="${emp.id}" style="margin-left:.5rem">Apuração</button></summary>
      <div class="grid g2" style="margin-top:.6rem"><div>${a.alertas.map(alertHtml).join('') || '<p class="muted">Sem alertas.</p>'}</div>
      <div>${a.sugestoes.map(sugHtml).join('') || '<p class="muted">Sem sugestões.</p>'}</div></div></details>`).join('')}</div>`;
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ap]');
    if (!b) return;
    e.preventDefault();
    ctx.empId = b.dataset.ap;
    ctx.save();
    go('apuracao');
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
    ${inArtifact ? '<div class="card"><h2>Leitura com IA (Claude) <span class="badge ok">disponível</span></h2><p class="hint">Nesta página do Claude, a leitura de cartões manuscritos e de relógio mecânico usa a sua própria conta Claude — não é preciso chave de API. Na primeira leitura o Claude pede sua permissão. A imagem do cartão é enviada ao Claude para transcrição (avalie a LGPD).</p></div>' : ''}
    <div class="card" ${inArtifact ? 'hidden' : ''}><h2>Leitura com IA (Claude) <span class="badge ${iaDisponivel() ? 'ok' : 'gray'}">${iaDisponivel() ? 'ativa' : 'desativada'}</span></h2>
      <p class="hint">Opcional. Lê cartões <b>manuscritos</b>, de <b>relógio mecânico</b> e fotos que o OCR gratuito não reconhece. Usa a chave de API da sua conta Anthropic (<a href="https://console.anthropic.com/" target="_blank" rel="noopener">console.anthropic.com</a>); o custo de cada leitura é cobrado nessa conta. Modelo: ${IA_MODEL}.</p>
      <form id="iaForm" class="row" autocomplete="off"><input type="password" name="apiKey" placeholder="${iaDisponivel() ? 'Chave salva — digite outra para substituir' : 'sk-ant-…'}" style="max-width:420px">
        <button class="btn primary">Salvar chave</button>${iaDisponivel() ? '<button type="button" class="btn danger" id="iaDel">Remover chave</button>' : ''}</form>
      <p class="hint"><b>Privacidade (LGPD):</b> com a IA ativada, a imagem do cartão (com nome e horários do funcionário) é enviada à API da Anthropic para transcrição. Confirme a base legal e informe os titulares. A chave fica apenas neste navegador e não entra no backup; qualquer pessoa com acesso a este navegador poderá usá-la — prefira uma chave exclusiva, com limite de gastos.</p></div>
    <div class="card"><h2>Trilha de alterações</h2><p class="hint">Registro das inclusões, importações e alterações de marcações, para rastreabilidade dos ajustes (Portaria MTP 671/2021).</p>
      <div class="table-wrap" style="max-height:340px"><table><thead><tr><th>Quando</th><th>Ação</th><th>Detalhe</th></tr></thead><tbody>
      ${(st.auditoria || []).slice(0, 200).map((x) => `<tr><td>${new Date(x.quando).toLocaleString('pt-BR')}</td><td>${esc(x.acao)}</td><td>${esc(x.detalhe)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Sem registros.</td></tr>'}</tbody></table></div></div>`;
  $('#emp', el).addEventListener('submit', (e) => {
    e.preventDefault();
    Object.assign(st.empresa, Object.fromEntries(new FormData(e.target).entries()));
    store.save();
    toast('Empresa salva');
  });
  $('#iaForm', el).addEventListener('submit', (e) => {
    e.preventDefault();
    const k = e.target.apiKey.value.trim();
    if (!k) return toast('Digite a chave', 'err');
    if (!k.startsWith('sk-ant-')) return toast('A chave deve começar com sk-ant-', 'err');
    setIaConfig({ apiKey: k });
    store.log('Leitura com IA', 'Chave de API configurada');
    store.save();
    toast('Leitura com IA ativada');
    render();
  });
  $('#iaDel', el)?.addEventListener('click', () => {
    setIaConfig(null);
    store.log('Leitura com IA', 'Chave de API removida');
    store.save();
    toast('Chave removida');
    render();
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

// ---------------------------------------------------------------- Ajuda
export function ajuda(el) {
  const item = (t, txt, base) => `<div class="alert info"><b>${t}</b>${txt}<div class="base">${base}</div></div>`;
  el.innerHTML = `<div class="grid g2"><div class="card"><h2>Como usar</h2><ol style="line-height:1.7;padding-left:1.1rem">
    <li><b>Cadastros:</b> revise as <a href="#regras">regras de cálculo</a> conforme a CCT (faixas de HE, adicional noturno, intervalos), cadastre <a href="#jornadas">jornadas</a> ou <a href="#escalas">escalas</a>, os <a href="#feriados">feriados</a> locais e os <a href="#funcionarios">funcionários</a>.</li>
    <li><b>Marcações:</b> <a href="#importar">importe</a> o PDF, a foto do cartão ou o AFD do relógio e confira a leitura; ou digite no <a href="#cartao">cartão de ponto</a>.</li>
    <li><b>Ocorrências:</b> no cartão de ponto, use o botão <b>+</b> do dia para lançar folga, atestado médico, abono (dia ou horas), falta, férias e licenças.</li>
    <li><b>Resultados:</b> confira a <a href="#apuracao">apuração e o espelho</a> (imprimível em PDF) e a <a href="#analise">análise de conformidade</a> com sugestões.</li>
    <li><b>Backup:</b> exporte periodicamente em <a href="#config">Empresa e backup</a>.</li></ol>
    <h3>Ordem de prioridade da jornada prevista</h3><p>Ausência abonada → feriado → escala (se houver) → jornada semanal. Dia sem jornada prevista e trabalhado vira hora extra integral com a tabela de folga, sábado, domingo ou feriado.</p>
    <h3>Dicas para o OCR</h3><ul style="line-height:1.6;padding-left:1.1rem"><li>Fotos retas, bem iluminadas e em alta resolução.</li><li>Prefira PDFs gerados pelo sistema de ponto (texto nativo) — a leitura é exata.</li><li>Corrija o texto extraído na tela de conferência e clique em “Reinterpretar”.</li><li>Se o espelho tiver colunas de totais após as marcações, escolha o número de colunas de marcação.</li></ul></div>
    <div class="card"><h2>Base legal aplicada</h2>
    ${item('Horas extras e faixas', 'Adicional mínimo de 50% e faixas maiores definidas em CCT/ACT, por tipo de dia e acumulação diária, semanal ou mensal. Limite de 2h extras por dia.', 'CF art. 7º XVI; CLT art. 59; STF Tema 1.046 (negociado sobre legislado)')}
    ${item('Tolerância de marcação', 'Variações de até 5 min por marcação, limitadas a 10 min diários, não são descontadas nem computadas. Ultrapassado o limite, conta-se todo o tempo.', 'CLT art. 58 §1º; Súm. 366 e 449 TST')}
    ${item('Adicional noturno', 'Das 22h às 5h, adicional mínimo de 20% e hora de 52min30s. Cumprida integralmente a jornada noturna e prorrogada, o adicional incide também nas horas prorrogadas. O adicional integra a base das HE noturnas.', 'CLT art. 73; Súm. 60 TST; OJ 97 e 388 SDI-1')}
    ${item('Intervalo intrajornada', 'Mínimo de 1h para jornadas acima de 6h e 15 min acima de 4h. Para fatos a partir de 11/11/2017, paga-se só o tempo suprimido, com 50%, com natureza indenizatória; até 10/11/2017, a hora integral com natureza salarial (Súm. 437 I e III) — o critério é a data do fato, também para contratos em curso. Redução eventual de até 5 min no total não gera pagamento. CCT pode reduzir o intervalo a 30 min.', 'CLT arts. 71 e 611-A III; Súm. 437 TST; TST Pleno — IRR Tema 14 (2019) e Tema 23 (2024)')}
    ${item('Intervalo interjornada', 'Mínimo de 11h entre jornadas; somado ao DSR, 35h. O tempo suprimido é pago como hora extra.', 'CLT art. 66; Súm. 110 TST; OJ 355 SDI-1')}
    ${item('DSR e feriados', 'Repouso semanal de 24h, preferencialmente aos domingos, antes do 7º dia. Trabalho em DSR ou feriado sem folga compensatória é pago em dobro (folgas que não são o DSR geram HE comum). HE habituais refletem no DSR. Falta injustificada na semana faz perder a remuneração do repouso e do feriado.', 'CF art. 7º XV; Lei 605/49 arts. 6º e 9º; CLT art. 67; Súm. 146 e 172 TST; OJ 410 SDI-1')}
    ${item('Escalas 12x36 e banco de horas', '12x36 por acordo individual escrito, ACT ou CCT, com feriados e prorrogação noturna considerados compensados (art. 59-A, parágrafo único; ADI 5994). A Súm. 444 (feriado em dobro) aplica-se só a fatos anteriores a 11/11/2017. Banco de horas: 6 meses por acordo individual, 12 meses por negociação coletiva; saldo na rescisão pago pela remuneração da data (art. 59 §3º).', 'CLT arts. 59 §§2º, 3º, 5º e 6º, 59-A e 59-B; Súm. 85 TST')}
    ${item('Abonos', 'Faltas justificadas por atestado médico e as hipóteses do art. 473 da CLT não geram desconto nem perda do DSR.', 'Lei 605/49 art. 6º; CLT art. 473')}
    ${item('Controle de ponto', 'Obrigatório para estabelecimentos com mais de 20 empregados; permitida a pré-assinalação do intervalo. Registros invariáveis são inválidos como prova.', 'CLT art. 74 §2º; Portaria MTP 671/2021; Súm. 338 TST')}
    <p class="hint">Este sistema é uma ferramenta de apoio. Os resultados devem ser validados por profissional habilitado, considerando a convenção coletiva aplicável e a jurisprudência atualizada.</p></div></div>`;
}
