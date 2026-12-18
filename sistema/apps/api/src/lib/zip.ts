// Minimal ZIP writer (method 0 "store", no compression: the delivered files are mostly PDFs, already
// compressed). Pure TypeScript with no Node-only imports: the API modules also run in the browser (demo).
// Layout: [local header + name + data]* [central directory entry + name]* [end of central directory].
// Names are UTF-8 (general purpose bit 11). Limits of the classic format (no ZIP64): 65535 entries, 4 GiB.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  /** Defaults to now. */
  modified?: Date;
}

const UTF8_FLAG = 0x0800;
const encoder = new TextEncoder();

let table: Uint32Array | null = null;
function crcTable(): Uint32Array {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

export function crc32(data: Uint8Array): number {
  const t = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time (2-second resolution, years 1980-2107). */
function dosDateTime(d: Date): { date: number; time: number } {
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
  };
}

export function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > 0xffff) throw new RangeError('ZIP com arquivos demais');
  const prepared = entries.map((e) => {
    const name = encoder.encode(e.name);
    const { date, time } = dosDateTime(e.modified ?? new Date());
    return { name, data: e.data, crc: crc32(e.data), date, time };
  });
  let total = 22;
  for (const p of prepared) total += 30 + p.name.length + p.data.length + 46 + p.name.length;
  if (total > 0xffffffff) throw new RangeError('ZIP maior que 4 GiB');

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  const offsets: number[] = [];
  for (const p of prepared) {
    offsets.push(pos);
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true); // version needed
    view.setUint16(pos + 6, UTF8_FLAG, true);
    view.setUint16(pos + 8, 0, true); // store
    view.setUint16(pos + 10, p.time, true);
    view.setUint16(pos + 12, p.date, true);
    view.setUint32(pos + 14, p.crc, true);
    view.setUint32(pos + 18, p.data.length, true);
    view.setUint32(pos + 22, p.data.length, true);
    view.setUint16(pos + 26, p.name.length, true);
    view.setUint16(pos + 28, 0, true);
    out.set(p.name, pos + 30);
    out.set(p.data, pos + 30 + p.name.length);
    pos += 30 + p.name.length + p.data.length;
  }
  const centralStart = pos;
  prepared.forEach((p, i) => {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true); // version made by
    view.setUint16(pos + 6, 20, true); // version needed
    view.setUint16(pos + 8, UTF8_FLAG, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, p.time, true);
    view.setUint16(pos + 14, p.date, true);
    view.setUint32(pos + 16, p.crc, true);
    view.setUint32(pos + 20, p.data.length, true);
    view.setUint32(pos + 24, p.data.length, true);
    view.setUint16(pos + 28, p.name.length, true);
    // extra, comment, disk, internal attrs, external attrs: zero
    view.setUint32(pos + 42, offsets[i]!, true);
    out.set(p.name, pos + 46);
    pos += 46 + p.name.length;
  });
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, pos - centralStart, true);
  view.setUint32(pos + 16, centralStart, true);
  return out;
}

/** Names unique inside the zip: a repeat becomes "name (2).ext", "name (3).ext"; "/" and "\" never survive. */
export function uniqueZipNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const clean =
      raw
        .replace(/[\\/\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .trim() || 'arquivo';
    const dot = clean.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
    let name = clean;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}
