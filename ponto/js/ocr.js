// Extração de texto de PDF (pdf.js) e imagens/PDF escaneado (Tesseract.js, idioma português).
import { VENDOR, absUrl } from './platform.js';

// Com VENDOR definido (página publicada com as bibliotecas junto), tudo é carregado da própria origem.
const PDFJS = VENDOR ? absUrl(`${VENDOR}pdfjs/pdf.min.mjs`) : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = VENDOR ? absUrl(`${VENDOR}pdfjs/pdf.worker.min.mjs`) : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
const TESSERACT = VENDOR ? absUrl(`${VENDOR}tesseract/tesseract.min.js`) : 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const TESS_OPTS = VENDOR
  ? { workerPath: absUrl(`${VENDOR}tesseract/worker-wrapper.js`), corePath: absUrl(`${VENDOR}tesseract/core/`), langPath: absUrl(`${VENDOR}tesseract/lang`), workerBlobURL: false }
  : {};

let pdfjsP;
let tessP;
export const loadPdfjs = () => (pdfjsP ||= import(PDFJS).then((lib) => {
  lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return lib;
}));
const loadTesseract = () => (tessP ||= new Promise((resolve, reject) => {
  if (window.Tesseract) return resolve(window.Tesseract);
  const s = document.createElement('script');
  s.src = TESSERACT;
  s.onload = () => resolve(window.Tesseract);
  s.onerror = () => reject(new Error('Não foi possível carregar o OCR (verifique a conexão).'));
  document.head.appendChild(s);
}));

/** Agrupa itens de texto do pdf.js em linhas (mesma coordenada Y), ordenadas da esquerda para a direita. */
function itemsToLines(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) <= 3);
    if (!row) rows.push((row = { y, items: [] }));
    row.items.push({ x, str: it.str, w: it.width || 0 });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    let line = '';
    let end = null;
    for (const it of r.items) {
      if (end !== null) line += it.x - end > 12 ? '   ' : ' ';
      line += it.str.trim();
      end = it.x + it.w;
    }
    return line;
  }).join('\n');
}

function preprocess(source) {
  const w0 = source.naturalWidth || source.width;
  const h0 = source.naturalHeight || source.height;
  const scale = Math.min(3, Math.max(1, 2200 / w0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * scale);
  c.height = Math.round(h0 * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let min = 255;
  let max = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  const range = Math.max(1, max - min);
  const W = c.width;
  const H = c.height;
  const gray = new Uint8ClampedArray(W * H);
  const hist = new Array(256).fill(0);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    const g = ((d[i] - min) / range) * 255;
    gray[p] = g;
    hist[gray[p]]++;
  }
  // limiar de Otsu
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = gray.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  const dark = new Uint8Array(W * H);
  for (let p = 0; p < gray.length; p++) dark[p] = gray[p] < thr ? 1 : 0;
  // remove linhas de grade de tabelas (traços longos), que atrapalham o OCR
  const erase = new Uint8Array(W * H);
  const minH = Math.max(120, W * 0.06);
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && dark[y * W + x]) run++;
      else {
        if (run >= minH) for (let k = x - run; k < x; k++) erase[y * W + k] = 1;
        run = 0;
      }
    }
  }
  const minV = Math.max(90, H * 0.03);
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      if (y < H && dark[y * W + x]) run++;
      else {
        if (run >= minV) for (let k = y - run; k < y; k++) erase[k * W + x] = 1;
        run = 0;
      }
    }
  }
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    const v = dark[p] && !erase[p] ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

async function ocrCanvases(canvases, onProgress) {
  const T = await loadTesseract();
  const worker = await T.createWorker('por', 1, {
    ...TESS_OPTS,
    logger: (m) => m.status === 'recognizing text' && onProgress?.(`OCR: ${Math.round(m.progress * 100)}%`),
  });
  await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
  const out = [];
  for (let i = 0; i < canvases.length; i++) {
    onProgress?.(`Lendo página ${i + 1} de ${canvases.length}…`);
    const { data } = await worker.recognize(canvases[i]);
    out.push(data.text);
  }
  await worker.terminate();
  return out.join('\n');
}

const loadImage = (file) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Imagem inválida'));
  img.src = URL.createObjectURL(file);
});

/**
 * Extrai texto de um arquivo. Retorna { texto, metodo: 'texto'|'pdf'|'ocr', paginas }.
 */
export async function extractText(file, { onProgress, forceOcr = false } = {}) {
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) {
    onProgress?.('Abrindo PDF…');
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      pages.push(itemsToLines(tc.items));
    }
    const texto = pages.join('\n');
    const temTexto = texto.replace(/\s/g, '').length > 40 * doc.numPages && /\d{1,2}:\d{2}/.test(texto);
    if (temTexto && !forceOcr) return { texto, metodo: 'pdf', paginas: doc.numPages };
    onProgress?.('PDF escaneado — aplicando OCR…');
    const canvases = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 2.5 });
      const c = document.createElement('canvas');
      c.width = vp.width;
      c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      canvases.push(preprocess(c));
    }
    return { texto: await ocrCanvases(canvases, onProgress), metodo: 'ocr', paginas: doc.numPages };
  }
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|tiff?)$/.test(name)) {
    onProgress?.('Preparando imagem…');
    const img = await loadImage(file);
    return { texto: await ocrCanvases([preprocess(img)], onProgress), metodo: 'ocr', paginas: 1 };
  }
  return { texto: await file.text(), metodo: 'texto', paginas: 1 };
}

/** Renderiza as páginas de um PDF como imagens JPEG (para leitura por IA). */
export async function pdfToImages(file, { maxPages = 5, scale = 2 } = {}) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = vp.width;
    c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    out.push(await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92)));
  }
  return { images: out, paginas: doc.numPages };
}
