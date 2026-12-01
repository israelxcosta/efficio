// Ambiente de execução: hospedagem comum ou página do Claude (artifact), que oferece capacidades
// como downloads e consulta ao Claude via window.claude.use(nome).
export const inArtifact = typeof window !== 'undefined' && !!window.claude && typeof window.claude.use === 'function';
const cache = {};
/** Resolve a capacidade (ou null quando indisponível). Memoizado. */
export function cap(name) {
  if (!inArtifact) return Promise.resolve(null);
  if (!cache[name]) cache[name] = Promise.resolve(window.claude.use(name)).catch(() => null);
  return cache[name];
}
/** Pasta com bibliotecas locais (pdf.js, Tesseract) quando publicadas junto da página; vazio = CDN. */
export const VENDOR = (typeof window !== 'undefined' && window.EFFICIO_VENDOR) || '';
export const absUrl = (p) => new URL(p, typeof location !== 'undefined' ? location.href : 'http://localhost/').href;
