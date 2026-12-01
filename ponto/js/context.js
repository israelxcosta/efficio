// Seleção global (funcionário e competência), persistida no navegador.
import { store } from './store.js';

const KEY = 'efficio-ponto-ctx';
const now = new Date();
const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
})();

export const ctx = {
  empId: saved.empId || '',
  year: saved.year || prev.getFullYear(),
  month: saved.month || prev.getMonth() + 1,
  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ empId: this.empId, year: this.year, month: this.month }));
    } catch {
      /* armazenamento indisponível */
    }
  },
  employee() {
    const list = store.state.funcionarios;
    let e = list.find((f) => f.id === this.empId);
    if (!e && list.length) {
      e = list[0];
      this.empId = e.id;
    }
    return e || null;
  },
};
