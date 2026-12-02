// Deliveries to clients (owner, 02/12/2026): the files of a task go by e-mail or WhatsApp as a link valid for
// 30 days; every opening and download is recorded; the messages come from the office's templates.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_DELIVERY_TEMPLATES, fillDeliveryTemplate, whatsappGroupLink } from '@effinance/shared';
import type { App } from '../src/app';
import { safeReplyTo, type MemoryMailer } from '../src/lib/mailer';
import { admin, createTestApp, registerUser, resetDb, type Client } from './helpers';
import { cnpj, member, myTask, PDF_BASE64 } from './task-helpers';

let app: App;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  outbox().length = 0;
});

const outbox = () => (app.platform.mailer as MemoryMailer).outbox;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const publicGet = (path: string) => app.inject({ method: 'GET', url: `/api/public/deliveries/${path}`, headers: { 'user-agent': UA } });
let seed = 31_000_000;

async function clientWithContacts(owner: Client, extra: Record<string, unknown> = {}) {
  seed += 11;
  const res = await owner.post('/clients', {
    name: `Padaria Aurora ${seed} Ltda`,
    tradeName: 'Padaria Aurora',
    document: cnpj(seed),
    taxRegime: 'simples_nacional',
    simplesAnnex: 'I',
    contractStartDate: '2025-01-10',
    email: 'financeiro@aurora.com.br',
    responsibleName: 'Marta Lima',
    responsiblePhone: '(19) 99685-9637',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function taskWithFile(owner: Client, clientId: string) {
  const task = await myTask(owner, { title: 'Folha de outubro', clientId, dueDate: '2026-10-30' });
  expect(task.status, JSON.stringify(task.body)).toBe(201);
  const file = await owner.post(`/tasks/${task.body.id}/attachments`, { fileName: 'holerites-outubro.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
  expect(file.status, JSON.stringify(file.body)).toBe(201);
  return { taskId: task.body.id as string, fileId: file.body.id as string };
}

const tokenOf = (url: string) => url.split('/d/')[1]!;

describe('templates', () => {
  it('factory texts until saved; saving needs `office` and the {link} key', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const carla = await member(app, ana, 'viewer', 'Carla Colaboradora');
    expect((await ana.get('/deliveries/templates')).body).toEqual({ ...DEFAULT_DELIVERY_TEMPLATES, saved: false });
    const input = { emailSubject: 'Documentos {tarefa}', emailBody: 'Olá {cliente}: {link}', whatsappText: 'Oi {cliente} {link}', signature: 'Equipe {escritorio}' };
    expect((await carla.put('/deliveries/templates', input)).status).toBe(403);
    expect((await ana.put('/deliveries/templates', { ...input, whatsappText: 'sem link' })).status).toBe(400);
    expect((await ana.put('/deliveries/templates', { ...input, emailBody: 'Só a mensagem: o e-mail traz os arquivos e o link.' })).status).toBe(200);
    expect((await ana.put('/deliveries/templates', { ...input, emailSubject: 'duas\nlinhas' })).status).toBe(400);
    const saved = await ana.put('/deliveries/templates', input);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await carla.get('/deliveries/templates')).body).toEqual({ ...input, saved: true });
  });

  it('fills known keys and leaves unknown ones; group links are normalized', () => {
    expect(fillDeliveryTemplate('{cliente} · {x} · {link}', { '{cliente}': 'Aurora', '{link}': 'https://e/d/t' })).toBe('Aurora · {x} · https://e/d/t');
    expect(whatsappGroupLink('chat.whatsapp.com/AbCdEf1234567890')).toBe('https://chat.whatsapp.com/AbCdEf1234567890');
    expect(whatsappGroupLink('https://wa.me/5519999999999')).toBeNull();
    expect(safeReplyTo('contato@efficio.com.br')).toBe('contato@efficio.com.br');
    expect(safeReplyTo('a@b.com\r\nBcc: x@y.com')).toBeUndefined();
    expect(safeReplyTo('Nome <a@b.com>')).toBeUndefined();
  });
});

describe('deliveries', () => {
  it('by e-mail: the server sends the link from the template; "Concluir com envio" concludes the task', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana);
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const res = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [fileId], conclude: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.url).toMatch(/\/d\/[A-Za-z0-9_-]{43}$/);
    expect(res.body.openUrl).toBeNull();
    expect(res.body.delivery).toMatchObject({ channel: 'email', recipient: 'company', to: 'financeiro@aurora.com.br', status: 'active', files: [{ id: fileId, name: 'holerites-outubro.pdf' }] });

    const mail = outbox().find((m) => m.to === 'financeiro@aurora.com.br')!;
    expect(mail.subject).toBe('Folha de outubro · Outubro de 2026');
    expect(mail.text).toContain('Olá, Padaria Aurora.');
    expect(mail.text).toContain('• holerites-outubro.pdf');
    expect(mail.text).toContain(res.body.url);
    // The HTML: the same card as the page — files with "Baixar" opening the page, the full link below.
    expect(mail.html).toContain('>efficio<sup');
    expect(mail.html).toContain('holerites-outubro.pdf');
    expect(mail.html).toContain(`href="${res.body.url}?baixar=${fileId}"`);
    expect(mail.html).toContain(`>${res.body.url}</a>`);
    expect(mail.html).toContain('Padaria Aurora · Outubro de 2026');
    expect((await ana.get(`/tasks/${taskId}`)).body.status).toBe('done');

    const stored = await admin().execute(sql`select recipient_to, token_hash from task_deliveries where task_id = ${taskId}`);
    const row = (stored as unknown as { recipient_to: string; token_hash: string }[])[0]!;
    expect(row.recipient_to).not.toContain('aurora');
    expect(row.token_hash).not.toBe(tokenOf(res.body.url));
  });

  it('by WhatsApp: wa.me with the message to the responsible, or the group invite link; the group never by e-mail', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana, { whatsappGroup: 'https://chat.whatsapp.com/AbCdEf1234567890' });
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const direct = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [fileId] });
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    expect(direct.body.openUrl).toMatch(/^https:\/\/wa\.me\/5519996859637\?text=/);
    expect(decodeURIComponent(direct.body.openUrl.split('text=')[1])).toContain(direct.body.url);
    expect(direct.body.delivery.recipientName).toBe('Marta Lima');

    const group = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'group', attachmentIds: [fileId] });
    expect(group.status).toBe(201);
    expect(group.body.openUrl).toBe('https://chat.whatsapp.com/AbCdEf1234567890');
    expect(group.body.message).toContain(group.body.url);
    expect((await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'group', attachmentIds: [fileId] })).status).toBe(400);
    expect(outbox()).toHaveLength(0);
    expect((await ana.get(`/tasks/${taskId}`)).body.status).not.toBe('done');
  });

  it('clear refusals: no client, no e-mail in the registry, a file of another task', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana, { email: null });
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const noEmail = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [fileId] });
    expect(noEmail.status).toBe(422);
    expect(noEmail.body.message).toContain('não tem e-mail da empresa');
    const noGroup = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'group', attachmentIds: [fileId] });
    expect(noGroup.body.message).toContain('grupo do WhatsApp');

    const internal = await myTask(ana, { title: 'Interna' });
    const file2 = await ana.post(`/tasks/${internal.body.id}/attachments`, { fileName: 'a.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    expect((await ana.post(`/tasks/${internal.body.id}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [file2.body.id] })).status).toBe(422);
    expect((await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [file2.body.id] })).status).toBe(422);
  });

  it('the public page lists and serves only the delivered files and records the protocol; revoked and expired links are a 404', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana);
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const other = await ana.post(`/tasks/${taskId}/attachments`, { fileName: 'interno.pdf', contentType: 'application/pdf', content: PDF_BASE64 });
    const created = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [fileId] });
    const token = tokenOf(created.body.url);

    const page = await publicGet(token);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.json()).toMatchObject({ clientName: 'Padaria Aurora', title: 'Folha de outubro', competence: 'Outubro de 2026', files: [{ id: fileId, name: 'holerites-outubro.pdf' }] });
    expect(page.json().files).toHaveLength(1);

    const download = await publicGet(`${token}/files/${fileId}`);
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.rawPayload.equals(Buffer.from(PDF_BASE64, 'base64'))).toBe(true);
    expect((await publicGet(`${token}/files/${other.body.id}`)).statusCode).toBe(404);

    const history = (await ana.get(`/tasks/${taskId}/deliveries`)).body;
    expect(history).toHaveLength(1);
    const kinds = history[0].events.map((e: { kind: string }) => e.kind).sort();
    expect(kinds).toEqual(['downloaded', 'opened']);
    expect(history[0].events.find((e: { kind: string }) => e.kind === 'downloaded')).toMatchObject({ fileName: 'holerites-outubro.pdf', device: 'mobile', os: 'iOS' });

    expect((await ana.del(`/tasks/${taskId}/deliveries/${created.body.delivery.id}`)).status).toBe(204);
    expect((await publicGet(token)).statusCode).toBe(404);
    expect((await ana.get(`/tasks/${taskId}/deliveries`)).body[0].status).toBe('revoked');

    const again = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [fileId] });
    await admin().execute(sql`update task_deliveries set created_at = now() - interval '31 days', expires_at = now() - interval '1 day' where id = ${again.body.delivery.id}`);
    expect((await publicGet(tokenOf(again.body.url))).statusCode).toBe(404);
    expect((await publicGet('x'.repeat(43))).statusCode).toBe(404);
    expect((await publicGet('curto')).statusCode).toBe(404);
  });

  it('past the cap of events, the first download of each file is still recorded and listed (pentest 02/12/2026, B-1)', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana);
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const created = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [fileId] });
    const id = created.body.delivery.id as string;
    // Someone with the link floods the protocol up to the cap (openings only).
    await admin().execute(sql`insert into task_delivery_events (workspace_id, delivery_id, kind, device, at)
      select workspace_id, id, 'opened', 'desktop', now() - interval '1 hour' from task_deliveries, generate_series(1, 1000) where id = ${id}`);
    expect((await publicGet(`${tokenOf(created.body.url)}/files/${fileId}`)).statusCode).toBe(200);
    const [row] = (await admin().execute(sql`select count(*) filter (where kind = 'downloaded')::int as d from task_delivery_events where delivery_id = ${id}`)) as unknown as { d: number }[];
    expect(row!.d).toBe(1);
    const listed = (await ana.get(`/tasks/${taskId}/deliveries`)).body[0];
    expect(listed.events.some((e: { kind: string }) => e.kind === 'downloaded')).toBe(true);
  });

  it('another workspace never sees nor revokes the deliveries', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana);
    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const created = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'whatsapp', recipient: 'responsible', attachmentIds: [fileId] });
    const eve = await registerUser(app, 'Eve Outra');
    expect((await eve.get(`/tasks/${taskId}/deliveries`)).status).toBe(404);
    expect((await eve.del(`/tasks/${taskId}/deliveries/${created.body.delivery.id}`)).status).toBe(404);
    expect((await publicGet(tokenOf(created.body.url))).statusCode).toBe(200);
  });
});

describe('delivery e-mail HTML', () => {
  it('escapes every value written by people (file names, titles, the message)', async () => {
    const { deliveryEmailHtml } = await import('../src/modules/deliveries/email');
    const html = deliveryEmailHtml({
      officeName: 'Efficio Contabilidade',
      title: '<script>alert(1)</script>',
      clientName: 'A & B "Ltda"',
      competence: null,
      message: 'Olá <img src=x onerror=alert(1)>',
      signature: '',
      pageUrl: 'https://efficio.com.br/d/abc',
      expires: '01/01/2027',
      files: [{ id: '11111111-1111-4111-8111-111111111111', name: '"><b>x</b>.pdf', sizeBytes: 2048 }],
    });
    expect(html).not.toMatch(/<script>|<img |<b>x/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('A &amp; B &quot;Ltda&quot;');
    expect(html).toContain('2 KB');
  });
});

describe('extra e-mails of the company (owner, 02/12/2026)', () => {
  it('the delivery by e-mail goes to the company e-mail and every extra one, one message each; stored encrypted', async () => {
    const ana = await registerUser(app, 'Ana Dona');
    const clientId = await clientWithContacts(ana, { extraEmails: ['Contabil@Aurora.com.br', '', 'financeiro@aurora.com.br', 'contabil@aurora.com.br'] });
    const client = (await ana.get(`/clients/${clientId}`)).body;
    expect(client.extraEmails).toEqual(['contabil@aurora.com.br', 'financeiro@aurora.com.br']);
    const [row] = (await admin().execute(sql`select extra_emails from contacts where id = ${clientId}`)) as unknown as { extra_emails: string }[];
    expect(row!.extra_emails).toMatch(/^v1\./);

    // Wrong address or more than five: refused. The registration PATCH changes the list; absent keeps it.
    expect((await ana.patch(`/clients/${clientId}/registration`, { extraEmails: ['nao-e-email'] })).status).toBe(400);
    const six = Array.from({ length: 6 }, (_, i) => `p${i}@aurora.com.br`);
    expect((await ana.patch(`/clients/${clientId}/registration`, { extraEmails: six })).status).toBe(400);
    expect((await ana.patch(`/clients/${clientId}/registration`, { extraEmails: ['contabil@aurora.com.br', 'dono@aurora.com.br'] })).status).toBe(200);
    expect((await ana.patch(`/clients/${clientId}/registration`, { phone: '(19) 3232-1010' })).status).toBe(200);
    expect((await ana.get(`/clients/${clientId}`)).body.extraEmails).toEqual(['contabil@aurora.com.br', 'dono@aurora.com.br']);

    const { taskId, fileId } = await taskWithFile(ana, clientId);
    const res = await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [fileId], conclude: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.delivery.to).toBe('financeiro@aurora.com.br, contabil@aurora.com.br, dono@aurora.com.br');
    expect(outbox().map((m) => m.to)).toEqual(['financeiro@aurora.com.br', 'contabil@aurora.com.br', 'dono@aurora.com.br']);
    expect(new Set(outbox().map((m) => m.text)).size).toBe(1);

    // Without the company e-mail, the extra ones still receive.
    outbox().length = 0;
    expect((await ana.patch(`/clients/${clientId}/registration`, { email: null })).status).toBe(200);
    expect((await ana.post(`/tasks/${taskId}/deliveries`, { channel: 'email', recipient: 'company', attachmentIds: [fileId], conclude: false })).status).toBe(201);
    expect(outbox().map((m) => m.to)).toEqual(['contabil@aurora.com.br', 'dono@aurora.com.br']);
  });
});
