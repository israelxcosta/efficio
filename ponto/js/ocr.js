// Leitura de arquivos sem IA: texto de PDFs gerados por sistemas de ponto (pdf.js), AFD, CSV e TXT.
// Imagens e PDFs escaneados não têm texto — o sistema os mostra ao lado do cartão para digitação.
import { VENDOR, absUrl } from './platform.js';

const PDFJS = VENDOR ? absUrl(`${VENDOR}pdfjs/pdf.min.mjs`) : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = VENDOR ? absUrl(`${VENDOR}pdfjs/pdf.worker.min.mjs`) : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

let pdfjsP;
export const loadPdfjs = () => (pdfjsP ||= import(PDFJS).then((lib) => {
  lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return lib;
}));

/** Agrupa itens de texto do pdf.js em linhas (mesma coordenada Y), da esquerda para a direita. */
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

export const isImage = (file) => file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|tiff?|heic)$/i.test(file.name);
export const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/**
 * Extrai o texto do arquivo. Retorna { texto, metodo: 'pdf'|'texto'|'escaneado'|'imagem', paginas }.
 * 'escaneado' e 'imagem' não têm texto legível sem OCR.
 */
export async function extractText(file, { onProgress } = {}) {
  if (isPdf(file)) {
    onProgress?.('Abrindo PDF…');
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push(itemsToLines((await page.getTextContent()).items));
    }
    const texto = pages.join('\n');
    const temTexto = texto.replace(/\s/g, '').length > 40 * doc.numPages && /\d{1,2}:\d{2}/.test(texto);
    return { texto: temTexto ? texto : '', metodo: temTexto ? 'pdf' : 'escaneado', paginas: doc.numPages };
  }
  if (isImage(file)) return { texto: '', metodo: 'imagem', paginas: 1 };
  return { texto: await file.text(), metodo: 'texto', paginas: 1 };
}

/** Renderiza as páginas de um PDF como imagens JPEG (para exibir ao lado do cartão). */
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

/** Imagens de referência de um arquivo (foto ou páginas do PDF), como URLs blob. */
export async function referenceImages(file) {
  if (isImage(file)) return [URL.createObjectURL(file)];
  if (isPdf(file)) return (await pdfToImages(file, { maxPages: 4, scale: 1.8 })).images.map((b) => URL.createObjectURL(b));
  return [];
}
