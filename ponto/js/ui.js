// Helpers de interface.
import { fmtDur, MONTHS } from './time.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const num = (v, d = 2) => (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
export const dur = (m) => (m ? fmtDur(m) : '—');
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg, type = 'ok') {
  const t = document.createElement('div');
  t.className = `toast ${type === 'err' ? 'err' : ''}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

/** Abre modal com formulário. onSave(form, modalEl) -> false mantém aberto. */
export function modal({ title, body, onSave, saveLabel = 'Salvar', wide = false, onOpen }) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<form class="modal ${wide ? 'wide' : ''}" novalidate>
    <header><h2>${esc(title)}</h2><button type="button" class="x" data-close aria-label="Fechar">×</button></header>
    <div class="body">${body}</div>
    <footer><button type="button" class="btn" data-close>Cancelar</button>${onSave ? `<button class="btn primary" type="submit">${esc(saveLabel)}</button>` : ''}</footer>
  </form>`;
  const form = bg.querySelector('form');
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => {
    if (e.target === bg || e.target.closest('[data-close]')) close();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!onSave) return close();
    if (onSave(form, bg) !== false) close();
  });
  document.body.appendChild(bg);
  onOpen?.(form);
  form.querySelector('input:not([type=hidden]),select,textarea')?.focus();
  return form;
}

export function confirmBox(msg) {
  return window.confirm(msg);
}

export const fd = (form) => Object.fromEntries(new FormData(form).entries());

export function monthOptions(sel) {
  return MONTHS.map((m, i) => `<option value="${i + 1}" ${i + 1 === Number(sel) ? 'selected' : ''}>${m}</option>`).join('');
}

export function download(name, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const csv = (rows) => '﻿' + rows.map((r) => r.map((c) => {
  const s = String(c ?? '');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(';')).join('\n');

export { fmtDur };
