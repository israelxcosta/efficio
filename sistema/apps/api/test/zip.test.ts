// The ZIP writer: opened by the system `unzip` (listing, integrity test and content), UTF-8 names, repeated names.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildZip, crc32, uniqueZipNames } from '../src/lib/zip';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('zip', () => {
  it('crc32 of the check string', () => {
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
  });

  it('names: repeats get " (2)", separators never survive', () => {
    expect(uniqueZipNames(['a.pdf', 'a.pdf', 'A.pdf', 'b', 'b', '../x/y.txt'])).toEqual([
      'a.pdf',
      'a (2).pdf',
      'A (3).pdf',
      'b',
      'b (2)',
      '_x_y.txt',
    ]);
  });

  it('unzip lists, tests and extracts what was written (UTF-8 names, empty file, binary)', () => {
    const binary = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256);
    const zip = buildZip([
      { name: 'holerite março.pdf', data: bytes('conteúdo %PDF') },
      { name: 'vazio.txt', data: new Uint8Array(0) },
      { name: 'binario.bin', data: binary },
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
    try {
      const file = join(dir, 'a.zip');
      writeFileSync(file, zip);
      // Names straight from the central directory (how `unzip -l` prints UTF-8 names depends on the
      // machine's unzip build and locale).
      const z = Buffer.from(zip);
      const names: string[] = [];
      let cd = z.readUInt32LE(z.length - 22 + 16); // end of central directory → its offset
      for (let i = 0; i < 3; i++) {
        expect(z.readUInt32LE(cd)).toBe(0x02014b50);
        expect(z.readUInt16LE(cd + 8) & 0x0800).toBe(0x0800); // UTF-8 flag
        const len = z.readUInt16LE(cd + 28);
        names.push(z.subarray(cd + 46, cd + 46 + len).toString('utf8'));
        cd += 46 + len + z.readUInt16LE(cd + 30) + z.readUInt16LE(cd + 32);
      }
      expect(names).toEqual(['holerite março.pdf', 'vazio.txt', 'binario.bin']);
      expect(execFileSync('unzip', ['-l', file], { encoding: 'utf8' })).toContain('3 files');
      expect(execFileSync('unzip', ['-tq', file], { encoding: 'utf8' })).toContain('No errors');
      expect(execFileSync('unzip', ['-p', file, 'holerite*'], { encoding: 'utf8' })).toBe('conteúdo %PDF');
      expect(
        Buffer.from(
          execFileSync('unzip', ['-p', file, 'binario.bin'], { maxBuffer: 1 << 20 }),
        ).equals(Buffer.from(binary)),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
