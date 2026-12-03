import { store } from './store.js';
import { ctx } from './context.js';
import { esc, monthOptions } from './ui.js';
import * as cad from './views/cadastros.js';
import * as op from './views/operacao.js';
import * as res from './views/resultados.js';

// [título, view, contexto: 'emp' (funcionário + mês) | 'month' | null]
const ROUTES = {
  painel: ['Painel do mês', res.painel, 'month'],
  cartao: ['Cartão de ponto', op.cartao, 'emp'],
  importar: ['Importar arquivo', op.importar, 'emp'],
  apuracao: ['Apuração e espelho de ponto', res.apuracao, 'emp'],
  funcionarios: ['Funcionários', cad.funcionarios, null],
  jornadas: ['Jornadas semanais', cad.jornadas, null],
  feriados: ['Feriados', cad.feriados, null],
  regras: ['Regras de cálculo (CCT / parâmetros)', cad.regras, null],
  config: ['Empresa e backup', res.config, null],
};

function ctxBar(kind) {
  const el = document.getElementById('ctx');
  if (!kind) {
    el.innerHTML = '';
    return;
  }
  const emp = ctx.employee();
  const emps = store.state.funcionarios;
  el.innerHTML = `
    ${kind === 'emp' ? `<select id="ctxEmp" style="min-width:220px" aria-label="Funcionário">${emps.length ? emps.map((f) => `<option value="${f.id}" ${emp && f.id === emp.id ? 'selected' : ''}>${esc(f.nome)}</option>`).join('') : '<option value="">Nenhum funcionário</option>'}</select>` : ''}
    <button class="btn sm" id="ctxPrev" aria-label="Mês anterior">‹</button>
    <select id="ctxMonth" aria-label="Mês">${monthOptions(ctx.month)}</select>
    <input id="ctxYear" type="number" value="${ctx.year}" style="width:90px" aria-label="Ano">
    <button class="btn sm" id="ctxNext" aria-label="Próximo mês">›</button>`;
  const set = (patch) => {
    Object.assign(ctx, patch);
    ctx.save();
    render();
  };
  el.querySelector('#ctxEmp')?.addEventListener('change', (e) => set({ empId: e.target.value }));
  el.querySelector('#ctxMonth').addEventListener('change', (e) => set({ month: Number(e.target.value) }));
  el.querySelector('#ctxYear').addEventListener('change', (e) => set({ year: Number(e.target.value) }));
  const shift = (n) => {
    const d = new Date(ctx.year, ctx.month - 1 + n, 1);
    set({ year: d.getFullYear(), month: d.getMonth() + 1 });
  };
  el.querySelector('#ctxPrev').addEventListener('click', () => shift(-1));
  el.querySelector('#ctxNext').addEventListener('click', () => shift(1));
}

export function render() {
  const key = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'painel');
  const [title, view, kind] = ROUTES[key] || ROUTES.painel;
  document.getElementById('pageTitle').textContent = title;
  document.title = `${title} — Efficio Ponto`;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${key}`));
  ctxBar(kind);
  // contêiner novo a cada tela: descarta os ouvintes de eventos da tela anterior
  const old = document.getElementById('view');
  const el = old.cloneNode(false);
  old.replaceWith(el);
  try {
    view(el, { render, go });
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="card"><h2>Erro ao abrir a tela</h2><pre class="raw">${esc(e.stack || e.message)}</pre></div>`;
  }
  document.body.classList.remove('nav-open');
}

export function go(route) {
  if (location.hash.replace(/^#\/?/, '') === route) render();
  else location.hash = `#${route}`;
}

window.addEventListener('hashchange', render);
document.getElementById('menuBtn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
document.querySelector('.main').addEventListener('click', (e) => {
  if (!e.target.closest('#menuBtn')) document.body.classList.remove('nav-open');
});
// menu só com ícones: a descrição aparece numa etiqueta ao passar o mouse (ou ao focar pelo teclado)
const tip = document.createElement('div');
tip.className = 'nav-tip';
tip.setAttribute('role', 'tooltip');
document.body.appendChild(tip);
const mostrarTip = (a) => {
  const r = a.getBoundingClientRect();
  tip.textContent = a.dataset.tip || a.textContent.trim();
  tip.style.left = `${r.right + 12}px`;
  tip.style.top = `${r.top + r.height / 2}px`;
  tip.classList.add('on');
};
const esconderTip = () => tip.classList.remove('on');
const nav = document.getElementById('nav');
nav.addEventListener('mouseover', (e) => {
  const a = e.target.closest('a');
  if (a) mostrarTip(a);
});
nav.addEventListener('mouseleave', esconderTip);
nav.addEventListener('focusin', (e) => e.target.closest('a') && mostrarTip(e.target.closest('a')));
nav.addEventListener('focusout', esconderTip);
nav.addEventListener('scroll', esconderTip);
nav.addEventListener('click', esconderTip);
render();
