import { inflateSync } from 'node:zlib';
// "Baixar tudo" (zip of the public page) and the delivery receipt (PDF for the office).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { App } from '../src/app';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { downloadPublicZip } from '../src/modules/deliveries/public';
import { cnpj, myTask, PDF_BASE64 } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
});

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const publicGet = (path: string) =>
  app.inject({
    method: 'GET',
    url: `/api/public/deliveries/${path}`,
    headers: { 'user-agent': UA },
  });
const tokenOf = (url: string) => url.split('/d/')[1]!;
let seed = 41_000_000;

async function setup(owner: Client, names: string[]) {
  seed += 11;
  const client = await owner.post('/clients', {
    name: `Padaria Aurora ${seed} Ltda`,
    tradeName: 'Padaria Aurora',
    document: cnpj(seed),
    taxRegime: 'simples_nacional',
    simplesAnnex: 'I',
    contractStartDate: '2025-01-10',
    email: 'financeiro@aurora.com.br',
    responsibleName: 'Marta Lima',
    responsiblePhone: '(19) 99685-9637',
  });
  expect(client.status, JSON.stringify(client.body)).toBe(201);
  const task = await myTask(owner, {
    title: 'Folha de outubro',
    clientId: client.body.id,
    dueDate: '2026-10-30',
  });
  expect(task.status).toBe(201);
  const ids: string[] = [];
  for (const fileName of names) {
    const file = await owner.post(`/tasks/${task.body.id}/attachments`, {
      fileName,
      contentType: 'application/pdf',
      content: PDF_BASE64,
    });
    expect(file.status, JSON.stringify(file.body)).toBe(201);
    ids.push(file.body.id);
  }
  return { taskId: task.body.id as string, ids };
}

const send = (owner: Client, taskId: string, ids: string[]) =>
  owner.post(`/tasks/${taskId}/deliveries`, {
    channel: 'whatsapp',
    recipient: 'responsible',
    attachmentIds: ids,
  });

/**
 * The drawn text of a pdf-lib PDF without external tools (CI has no pdftotext): every Flate content stream
 * inflated and its `<hex> Tj` strings decoded (WinAnsi, read as Latin-1), one line per string.
 */
function pdfText(buf: Buffer): string {
  const raw = buf.toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    let content: string;
    try {
      content = inflateSync(buf.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
    } catch {
      continue; // fonts and images
    }
    for (const t of content.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) out.push(Buffer.from(t[1]!, 'hex').toString('latin1'));
  }
  return out.join('\n');
}

function unzipList(buf: Buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'zip-api-'));
  try {
    const file = join(dir, 'a.zip');
    writeFileSync(file, buf);
    execFileSync('unzip', ['-tq', file]);
    return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Baixar tudo', () => {
  it('zips only the delivered files in order, repeated names get a suffix, one download event per file', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const { taskId, ids } = await setup(ana, ['b.pdf', 'a.pdf', 'b.pdf', 'interno.pdf']);
    const created = await send(ana, taskId, [ids[0]!, ids[1]!, ids[2]!]);
    const token = tokenOf(created.body.url);
    const res = await publicGet(`${token}/zip`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('Padaria Aurora-Folha de outubro.zip');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(unzipList(res.rawPayload)).toEqual(['b.pdf', 'a.pdf', 'b (2).pdf']);
    const history = (await ana.get(`/tasks/${taskId}/deliveries`)).body[0];
    const downloaded = history.events.filter((e: { kind: string }) => e.kind === 'downloaded');
    expect(downloaded.map((e: { fileId: string }) => e.fileId).sort()).toEqual(
      [ids[0]!, ids[1]!, ids[2]!].sort(),
    );
  });

  it('a removed file is left out; bad, revoked and expired tokens are the same 404', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const { taskId, ids } = await setup(ana, ['a.pdf', 'b.pdf']);
    const created = await send(ana, taskId, ids);
    const token = tokenOf(created.body.url);
    await admin().execute(sql`delete from task_attachments where id = ${ids[0]!}`);
    expect(unzipList((await publicGet(`${token}/zip`)).rawPayload)).toEqual(['b.pdf']);
    expect((await publicGet(`${'x'.repeat(43)}/zip`)).statusCode).toBe(404);
    expect((await publicGet('curto/zip')).statusCode).toBe(404);
    expect((await ana.del(`/tasks/${taskId}/deliveries/${created.body.delivery.id}`)).status).toBe(
      204,
    );
    expect((await publicGet(`${token}/zip`)).statusCode).toBe(404);
    const again = await send(ana, taskId, [ids[1]!]);
    await admin().execute(
      sql`update task_deliveries set created_at = now() - interval '31 days', expires_at = now() - interval '1 day' where id = ${again.body.delivery.id}`,
    );
    expect((await publicGet(`${tokenOf(again.body.url)}/zip`)).statusCode).toBe(404);
  });

  it('refuses with 422 when the files together pass the limit', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const { taskId, ids } = await setup(ana, ['a.pdf', 'b.pdf']);
    const created = await send(ana, taskId, ids);
    // A task holds at most 50 MB, so the 100 MB limit is a safety net: exercised with a smaller one.
    await expect(
      downloadPublicZip(app.db, tokenOf(created.body.url), { ip: '1.2.3.4', userAgent: UA }, 10),
    ).rejects.toMatchObject({ statusCode: 422 });
    const res = await publicGet(`${tokenOf(created.body.url)}/zip`);
    expect(res.statusCode).toBe(200);
  });
});

describe('Comprovante', () => {
  it('a PDF for whoever sees the task, with the protocol; 404 for another office and for another task', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const { taskId, ids } = await setup(ana, ['holerites março.pdf', 'b.pdf']);
    const created = await send(ana, taskId, ids);
    const token = tokenOf(created.body.url);
    await publicGet(token);
    await publicGet(`${token}/zip`);
    const url = `/tasks/${taskId}/deliveries/${created.body.delivery.id}/receipt`;
    const res = await ana.get(url);
    expect(res.status).toBe(200);
    expect(res.raw.headers['content-type']).toBe('application/pdf');
    expect(res.raw.headers['content-disposition']).toMatch(
      /Comprovante-Padaria-Aurora-\d{4}-\d{2}-\d{2}\.pdf/,
    );
    const pdf = res.raw.rawPayload;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    const text = pdfText(pdf);
    for (const part of [
      'Comprovante de entrega',
      'Padaria Aurora',
      'Folha de outubro',
      'Ana Dona',
      'WhatsApp',
      'Marta Lima',
      'Abriu o link',
      'Baixou b.pdf',
      'Baixou holerites mar',
      'celular',
    ]) {
      expect(text, part).toContain(part);
    }
    // A long protocol runs over to more pages.
    await admin()
      .execute(sql`insert into task_delivery_events (workspace_id, delivery_id, kind, device, at)
      select workspace_id, id, 'opened', 'desktop', now() - interval '1 hour' from task_deliveries, generate_series(1, 150) where id = ${created.body.delivery.id}`);
    expect(
      (await PDFDocument.load((await ana.get(url)).raw.rawPayload)).getPageCount(),
    ).toBeGreaterThan(1);
    const eve = await registerUser(app, 'Eve Outra');
    expect((await eve.get(url)).status).toBe(404);
    const other = await setup(ana, ['c.pdf']);
    expect(
      (await ana.get(`/tasks/${other.taskId}/deliveries/${created.body.delivery.id}/receipt`))
        .status,
    ).toBe(404);
  });
});
