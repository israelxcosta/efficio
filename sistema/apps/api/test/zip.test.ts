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
      const listing = execFileSync('unzip', ['-l', file], { encoding: 'utf8' });
      expect(listing).toContain('holerite março.pdf');
      expect(listing).toContain('vazio.txt');
      expect(listing).toContain('3 files');
      expect(execFileSync('unzip', ['-tq', file], { encoding: 'utf8' })).toContain('No errors');
      expect(execFileSync('unzip', ['-p', file, 'holerite março.pdf'], { encoding: 'utf8' })).toBe(
        'conteúdo %PDF',
      );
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
