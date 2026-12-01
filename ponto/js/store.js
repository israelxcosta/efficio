// Persistência local (localStorage) com dados iniciais e backup JSON.
import { nationalHolidays } from './holidays.js';
import { defaultRules } from './engine.js';
import { monthDays, weekday, addDays } from './time.js';

const KEY = 'efficio-ponto-v1';
export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

const P44 = [['08:00', '12:00'], ['13:00', '17:48']];
const semana = (util, sab = null) => ({
  0: { folga: true, dsr: true },
  1: { periodos: util }, 2: { periodos: util }, 3: { periodos: util }, 4: { periodos: util }, 5: { periodos: util },
  6: sab ? { periodos: sab } : { folga: true },
});

export const ESCALA_TEMPLATES = {
  '12x36 diurna (07h–19h)': { divisor: 220, ciclo: [{ periodos: [['07:00', '13:00'], ['14:00', '19:00']] }, { folga: true }] },
  '12x36 noturna (19h–07h)': { divisor: 220, ciclo: [{ periodos: [['19:00', '00:00'], ['01:00', '07:00']] }, { folga: true }] },
  '6x1 (7h20 diárias)': { divisor: 220, ciclo: [...Array(6)].map(() => ({ periodos: [['08:00', '12:00'], ['13:00', '16:20']] })).concat([{ folga: true, dsr: true }]) },
  '5x2 (8h48 diárias)': { divisor: 220, ciclo: [...Array(5)].map(() => ({ periodos: P44 })).concat([{ folga: true }, { folga: true, dsr: true }]) },
  '5x1 (8h diárias)': { divisor: 220, ciclo: [...Array(5)].map(() => ({ periodos: [['08:00', '12:00'], ['13:00', '17:00']] })).concat([{ folga: true, dsr: true }]) },
  '4x2 (12h)': { divisor: 220, ciclo: [...Array(4)].map(() => ({ periodos: [['07:00', '13:00'], ['14:00', '19:00']] })).concat([{ folga: true }, { folga: true, dsr: true }]) },
  '24x72': { divisor: 220, ciclo: [{ periodos: [['07:00', '12:00'], ['13:00', '19:00'], ['20:00', '00:00'], ['01:00', '07:00']] }, { folga: true }, { folga: true }, { folga: true }] },
};

function cctRules() {
  const r = defaultRules();
  r.nome = 'CCT exemplo — faixas 60% / 75% / 100%';
  r.faixas.util = [{ ate: 120, pct: 60 }, { ate: 300, pct: 75 }, { ate: null, pct: 100 }];
  r.faixas.sabado = [{ ate: 120, pct: 60 }, { ate: 300, pct: 75 }, { ate: null, pct: 100 }];
  r.noturno.pct = 25;
  return r;
}

export function seed() {
  const y = new Date().getFullYear();
  const s = {
    versao: 1,
    empresa: { nome: 'Minha empresa', cnpj: '', responsavel: '' },
    jornadas: [
      { id: 'j44', nome: '44h — Seg a Sex 8h48 (sábado compensado)', divisor: 220, dias: semana(P44) },
      { id: 'j44s', nome: '44h — Seg a Sex 8h + Sábado 4h', divisor: 220, dias: semana([['08:00', '12:00'], ['13:00', '17:00']], [['08:00', '12:00']]) },
      { id: 'j40', nome: '40h — Seg a Sex 8h', divisor: 200, dias: semana([['08:00', '12:00'], ['13:00', '17:00']]) },
      { id: 'j36', nome: '36h — Seg a Sáb 6h', divisor: 180, dias: semana([['08:00', '11:00'], ['11:15', '14:15']], [['08:00', '11:00'], ['11:15', '14:15']]) },
    ],
    escalas: [
      { id: 'e12d', nome: '12x36 diurna', dataBase: `${y}-01-01`, feriadoCompensado: false, ...structuredClone(ESCALA_TEMPLATES['12x36 diurna (07h–19h)']) },
      { id: 'e12n', nome: '12x36 noturna', dataBase: `${y}-01-01`, feriadoCompensado: false, ...structuredClone(ESCALA_TEMPLATES['12x36 noturna (19h–07h)']) },
      { id: 'e6x1', nome: '6x1', dataBase: `${y}-01-05`, feriadoCompensado: false, ...structuredClone(ESCALA_TEMPLATES['6x1 (7h20 diárias)']) },
    ],
    regras: [{ id: 'rclt', ...defaultRules() }, { id: 'rcct', ...cctRules() }],
    feriados: [...nationalHolidays(y), ...nationalHolidays(y + 1)].map((f) => ({ id: uid(), ...f, recorrente: false })),
    funcionarios: [],
    ausencias: [],
    ponto: {},
    auditoria: [],
  };
  addDemo(s);
  return s;
}

/** Dados de exemplo: dois funcionários com o mês anterior lançado. */
export function addDemo(s) {
  const now = new Date();
  const ref = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const Y = ref.getFullYear();
  const M = ref.getMonth() + 1;
  const ana = { id: uid(), nome: 'Ana Souza (exemplo)', cpf: '111.222.333-96', pis: '', matricula: '001', cargo: 'Assistente administrativo', admissao: `${Y - 2}-03-01`, salario: 3300, adicionaisFixos: 0, jornadaId: 'j44', escalaId: '', regraId: 'rcct', exemplo: true };
  const bruno = { id: uid(), nome: 'Bruno Lima (exemplo)', cpf: '444.555.666-00', pis: '', matricula: '002', cargo: 'Vigilante', admissao: `${Y - 1}-06-10`, salario: 2800, adicionaisFixos: 840, jornadaId: '', escalaId: 'e12n', regraId: 'rclt', exemplo: true };
  s.funcionarios.push(ana, bruno);
  const v = (base, i, k) => {
    const [h, m] = base.split(':').map(Number);
    const delta = ((i * 5 + k * 3) % 7) - 3; // -3..+3 min
    const t = (h * 60 + m + delta + 1440) % 1440;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  s.ponto[ana.id] = {};
  monthDays(Y, M).forEach((d, i) => {
    const wd = weekday(d);
    if (wd === 0 || wd === 6) return;
    if (s.feriados.some((f) => f.data === d && f.abrangencia === 'nacional')) return;
    let marc = [v('08:00', i, 1), v('12:00', i, 2), v('13:00', i, 3), v('17:48', i, 4)];
    if (i % 5 === 1) marc[3] = '19:55'; // HE ~2h
    if (i % 9 === 3) marc[3] = '22:40'; // HE com noturno e acima de 2h
    if (i === 10) marc = ['08:02', '12:00', '12:25', '17:50']; // intervalo suprimido
    if (i === 15) marc = ['09:40', '12:00', '13:00', '17:50']; // atraso abonado parcialmente
    s.ponto[ana.id][d] = { marcacoes: marc, origem: 'exemplo' };
  });
  const dAtestado = monthDays(Y, M).find((d, i) => i > 18 && weekday(d) >= 1 && weekday(d) <= 5);
  if (dAtestado) {
    delete s.ponto[ana.id][dAtestado];
    s.ausencias.push({ id: uid(), funcionarioId: ana.id, tipo: 'Atestado médico', inicio: dAtestado, fim: dAtestado, abona: true, minutos: 0, cid: '', obs: 'Exemplo' });
  }
  const d15 = monthDays(Y, M)[15];
  s.ausencias.push({ id: uid(), funcionarioId: ana.id, tipo: 'Declaração de comparecimento', inicio: d15, fim: d15, abona: true, minutos: 90, obs: 'Consulta médica (exemplo)' });

  s.ponto[bruno.id] = {};
  const esc = s.escalas.find((e) => e.id === 'e12n');
  monthDays(Y, M).forEach((d, i) => {
    const idx = (((Math.round((Date.parse(d) - Date.parse(esc.dataBase)) / 864e5)) % 2) + 2) % 2;
    if (idx !== 0) return;
    const fim = i % 4 === 0 ? '08:10' : v('07:00', i, 2);
    const marc = i % 6 === 0 ? [v('19:00', i, 1), fim] : [v('19:00', i, 1), '00:00', '01:00', fim];
    s.ponto[bruno.id][d] = { marcacoes: marc, origem: 'exemplo' };
  });
  return s;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.error(e);
  }
  return seed();
}

export const store = {
  state: load(),
  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch (e) {
      console.error('Não foi possível salvar no navegador', e);
    }
  },
  replace(s) {
    this.state = s;
    this.save();
  },
  reset(withDemo = true) {
    const s = seed();
    if (!withDemo) {
      s.funcionarios = [];
      s.ponto = {};
      s.ausencias = [];
    }
    this.replace(s);
  },
  log(acao, detalhe) {
    (this.state.auditoria ||= []).unshift({ quando: new Date().toISOString(), acao, detalhe });
    this.state.auditoria = this.state.auditoria.slice(0, 500);
  },
};
store.save();
export { addDays };
