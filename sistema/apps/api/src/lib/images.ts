// Images sent as data URIs (office logo and contract watermark, profile photo): the declared type must
// be PNG, JPEG or WebP (never SVG, which can carry scripts) and the bytes must carry that type's
// signature — a payload that is something else cannot enter disguised as an image. The dimensions are
// read from the header and capped (security audit 15/12/2026, H1): a PNG of 50 KB can declare 30000×30000
// pixels, and decoding it (pdf-lib, a browser) takes gigabytes and seconds of CPU. Pure (no Node-only
// API): runs in the browser demo too.

import { ValidationError } from './errors';
import { fromBase64 } from './crypto/encoding';

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

/** The image type the bytes really are (null for anything else). */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, PNG)) return 'image/png';
  if (startsWith(bytes, JPEG)) return 'image/jpeg';
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return 'image/webp';
  return null;
}

export interface DecodedImage {
  type: ImageType;
  bytes: Uint8Array;
}

/** Largest image accepted: per side and in total pixels. */
export interface ImageLimits {
  maxSide: number;
  maxPixels: number;
}

/** Watermark, profile photo, and any stored image shown in a browser. */
export const IMAGE_LIMITS: ImageLimits = { maxSide: 4000, maxPixels: 16_000_000 };
/**
 * The office logo, decoded by pdf-lib on the API's event loop for every boleto PDF: 2000×2000 RGBA of
 * 16 bits costs ~0.2 s and ~60 MB there (4000×4000: 0.7 s and 260 MB, too much for a 512 MB container).
 */
export const LOGO_LIMITS: ImageLimits = { maxSide: 2000, maxPixels: 4_000_000 };

export interface ImageSize {
  width: number;
  height: number;
}

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** Channels per PNG color type, and the bit depths each one allows. */
const PNG_COLOR: Record<number, { channels: number; depths: readonly number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
/** Animation chunks (APNG): each frame declares its own size, unchecked by decoders such as pdf-lib's. */
const APNG_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT']);
const ADAM7: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

interface PngInfo extends ImageSize {
  /** Bytes the image data must inflate to (filter byte per row included). */
  rawBytes: number;
  /** The zlib stream (IDAT chunks joined). */
  idat: Uint8Array;
}

/** Walks the PNG chunks: IHDR first, no animation, sane header; null when the file is not like that. */
function readPng(b: Uint8Array): PngInfo | null {
  if (b.length < 33 || u32be(b, 8) !== 13 || ascii(b, 12, 4) !== 'IHDR') return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  const depth = b[24]!;
  const color = PNG_COLOR[b[25]!];
  const interlace = b[28]!;
  if (!width || !height || !color || !color.depths.includes(depth) || b[26] !== 0 || b[27] !== 0 || interlace > 1) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let at = 8; ; ) {
    if (at + 12 > b.length) return null; // no IEND
    const len = u32be(b, at);
    const type = ascii(b, at + 4, 4);
    if (len > b.length - at - 12) return null;
    if (APNG_CHUNKS.has(type)) return null;
    if (type === 'IDAT') {
      parts.push(b.subarray(at + 8, at + 8 + len));
      size += len;
    }
    if (type === 'IEND') break;
    at += 12 + len;
  }
  if (size === 0) return null;
  const idat = new Uint8Array(size);
  let off = 0;
  for (const p of parts) {
    idat.set(p, off);
    off += p.length;
  }
  const bpp = color.channels * depth;
  const rowBytes = (w: number) => Math.ceil((w * bpp) / 8) + 1;
  let rawBytes = 0;
  if (interlace === 0) rawBytes = rowBytes(width) * height;
  else {
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = width > x0 ? Math.ceil((width - x0) / dx) : 0;
      const ph = height > y0 ? Math.ceil((height - y0) / dy) : 0;
      if (pw && ph) rawBytes += rowBytes(pw) * ph;
    }
  }
  return { width, height, rawBytes, idat };
}

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** The frame size of a JPEG (first SOF marker before the scan); null when there is none. */
function readJpeg(b: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    at += 2;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // no length
    if (marker === 0xd9 || marker === 0xda) return null; // end or scan before the frame header
    if (at + 2 > b.length) return null;
    if (JPEG_SOF.has(marker)) {
      if (at + 7 > b.length) return null;
      const height = u16be(b, at + 3);
      const width = u16be(b, at + 5);
      return width && height ? { width, height } : null;
    }
    const len = u16be(b, at);
    if (len < 2) return null;
    at += len;
  }
  return null;
}

/** The canvas of a WebP (lossy, lossless or extended); null for an animated or unreadable one. */
function readWebp(b: Uint8Array): ImageSize | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    const width = (b[26]! | (b[27]! << 8)) & 0x3fff;
    const height = (b[28]! | (b[29]! << 8)) & 0x3fff;
    return width && height ? { width, height } : null;
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    if (b[20]! & 0x02) return null; // animation
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  return null;
}

/** Width and height read from the header (null when the header is missing, damaged or animated). */
export function imageSize(type: ImageType, bytes: Uint8Array): ImageSize | null {
  if (type === 'image/png') {
    const png = readPng(bytes);
    return png && { width: png.width, height: png.height };
  }
  if (type === 'image/jpeg') return readJpeg(bytes);
  return readWebp(bytes);
}

const withinLimits = (size: ImageSize, limits: ImageLimits) =>
  size.width <= limits.maxSide && size.height <= limits.maxSide && size.width * size.height <= limits.maxPixels;

/**
 * Whether a stored or received image is safe to decode: an allowed type whose bytes are that type, a
 * readable header within `limits` and, for PNG, image data that inflates to no more than its declared
 * size (a 1×1 PNG may carry a stream that inflates to 500 MB, which pdf-lib inflates in full). Bounded
 * work: the inflation stops as soon as it passes the expected size.
 */
export async function isSafeImage(type: string, bytes: Uint8Array, limits: ImageLimits = IMAGE_LIMITS): Promise<boolean> {
  if (!(IMAGE_TYPES as readonly string[]).includes(type) || sniffImage(bytes) !== type) return false;
  if (type !== 'image/png') {
    const size = imageSize(type as ImageType, bytes);
    return size !== null && withinLimits(size, limits);
  }
  const png = readPng(bytes);
  return png !== null && withinLimits(png, limits) && (await inflatesWithin(png.idat, png.rawBytes + 1024));
}

/** Whether the zlib stream inflates without error to at most `max` bytes (stops reading past it). */
async function inflatesWithin(data: Uint8Array, max: number): Promise<boolean> {
  const reader = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return false;
      }
    }
  } catch {
    return false;
  }
}

function tooBigMessage(limits: ImageLimits): string {
  return `A imagem é grande demais: use no máximo ${limits.maxSide} × ${limits.maxSide} pixels.`;
}

/**
 * Decodes `data:image/<type>;base64,<data>` and checks the size, the signature and the dimensions (422
 * with a pt-BR message otherwise). Synchronous header checks only: callers that store an image use
 * {@link decodeSafeImageDataUri}, which also bounds the PNG data.
 */
export function decodeImageDataUri(value: string, maxBytes: number, tooLarge: string, limits: ImageLimits = IMAGE_LIMITS): DecodedImage {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) throw new ValidationError('Use PNG, JPG ou WebP.');
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(m[2]!);
  } catch {
    throw new ValidationError('Imagem inválida.');
  }
  if (bytes.length === 0) throw new ValidationError('Imagem inválida.');
  if (bytes.length > maxBytes) throw new ValidationError(tooLarge);
  const declared = m[1] as ImageType;
  if (sniffImage(bytes) !== declared) {
    throw new ValidationError('O conteúdo do arquivo não corresponde a uma imagem PNG, JPG ou WebP.');
  }
  const size = imageSize(declared, bytes);
  if (!size) throw new ValidationError('Imagem inválida ou animada. Use uma imagem PNG, JPG ou WebP estática.');
  if (!withinLimits(size, limits)) throw new ValidationError(tooBigMessage(limits));
  return { type: declared, bytes };
}

/** {@link decodeImageDataUri} plus the PNG data check of {@link isSafeImage}: for images that are stored. */
export async function decodeSafeImageDataUri(value: string, maxBytes: number, tooLarge: string, limits: ImageLimits = IMAGE_LIMITS): Promise<DecodedImage> {
  const image = decodeImageDataUri(value, maxBytes, tooLarge, limits);
  if (!(await isSafeImage(image.type, image.bytes, limits))) throw new ValidationError('Imagem inválida. Salve a imagem de novo como PNG, JPG ou WebP e envie outra vez.');
  return image;
}

/**
 * The data URI of a stored image, or null when the stored type is not an allowed image type, the bytes
 * are not that type or the header is past `limits` (an old or tampered row): what reaches the browser —
 * and the clients, in contracts and onboarding pages — is always a real PNG, JPEG or WebP of a sane size,
 * never SVG/HTML relabelled. `limits: null` keeps the stored image as it is (the data export).
 */
export function toDataUri(type: string, bytes: Uint8Array, limits: ImageLimits | null = IMAGE_LIMITS): string | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(type) || sniffImage(bytes) !== type) return null;
  if (limits) {
    const size = imageSize(type as ImageType, bytes);
    if (!size || !withinLimits(size, limits)) return null;
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}
