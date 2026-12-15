// LGPD portability: the owner's export carries the client onboarding too — the office's template, each
// client's adjustment, the links sent (never the token or its hash), their accesses (truncated IP,
// device) and the reading confirmation (name and CPF decrypted, like the other personal data of the
// export). Another workspace's onboarding never shows up.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ONBOARDING_DEFAULT_PARAMS } from '@effinance/shared';
import type { App } from '../src/app';
import { sql } from 'drizzle-orm';
import { admin, createAccount, createTestApp, registerUser, resetDb, saveOnboardingParams } from './helpers';
import { createClient } from './task-helpers';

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

const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';

describe('LGPD export: client onboarding', () => {
  it('exports template, adjustments, links without token, accesses and the confirmation', async () => {
    const owner = await registerUser(app, 'Dona');
    const other = await registerUser(app, 'Outro Dono');
    const clientId = await createClient(owner, { name: 'Pão Quente Ltda' });
    const otherClient = await createClient(other, { name: 'Cliente Alheio Ltda' });
    await saveOnboardingParams(other);

    const saved = await owner.put('/onboarding/template', {
      params: { ...ONBOARDING_DEFAULT_PARAMS, contact: { whatsapp: '(19) 99999-0000', hours: 'Seg. a sex.', crc: 'SP-1/O' } },
      texts: { 'summary.title': 'Sumário do escritório' },
      hidden: [],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const overrides = await owner.put(`/clients/${clientId}/onboarding/overrides`, { texts: {}, hidden: [], employees: 7 });
    expect(overrides.status, JSON.stringify(overrides.body)).toBe(200);

    const link = await owner.post(`/clients/${clientId}/onboarding/links`, { channel: 'email', to: 'dono@paoquente.com.br' });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    const token = (link.body.path as string).split('/o/')[1]!;
    const opened = await app.inject({ method: 'GET', url: `/api/public/onboarding/${token}`, headers: { 'user-agent': UA_PHONE }, remoteAddress: '189.6.12.34' });
    expect(opened.statusCode).toBe(200);
    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/public/onboarding/${token}/confirm`,
      payload: { name: 'João da Silva', cpf: '529.982.247-25' },
      headers: { 'user-agent': UA_PHONE },
      remoteAddress: '189.6.12.34',
    });
    expect(confirmed.statusCode).toBe(200);
    // The other workspace has a link of its own.
    expect((await other.post(`/clients/${otherClient}/onboarding/links`, { channel: 'email', to: 'alheio@x.com' })).status).toBe(201);

    const exported = await owner.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    const body = exported.body;
    expect(body.onboardingClientOverrides).toEqual([expect.objectContaining({ clientId, content: expect.objectContaining({ employees: 7 }) })]);
    expect(body.onboardingTemplate).toMatchObject({ content: expect.objectContaining({ texts: { 'summary.title': 'Sumário do escritório' } }) });
    expect(body.onboardingLinks).toHaveLength(1);
    const [row] = body.onboardingLinks;
    expect(row).toMatchObject({
      id: link.body.id,
      clientId,
      channel: 'email',
      recipientTo: 'dono@paoquente.com.br',
      confirmedName: 'João da Silva',
      confirmedCpf: '52998224725',
    });
    expect(row.tokenHash).toBeUndefined();
    expect(body.onboardingAccesses).toEqual([expect.objectContaining({ linkId: link.body.id, device: 'mobile' })]);
    expect(body.onboardingAccesses[0].ip).not.toBe('189.6.12.34');
    const text = JSON.stringify(body);
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/token_?hash/i);
    expect(text).not.toContain('alheio@x.com');
  });
});

describe('LGPD export: boletos', () => {
  it('exports billing_settings, boletos, boleto_items and boleto_files, never the CNAB content', async () => {
    const owner = await registerUser(app, 'Dona Boletos');
    const accountId = await createAccount(owner);
    const clientId = await createClient(owner, { name: 'Padaria Export Ltda' });
    expect(
      (
        await owner.put('/boletos/settings', {
          agency: '1234', agencyDv: '5', account: '123456', accountDv: '7', carteira: '09', companyCode: '6112620',
          issuer: 'company', accountId, nextNossoNumero: 1, fineBps: 200, interestMonthlyBps: 100,
        })
      ).status,
    ).toBe(200);
    const ws = (await owner.get('/auth/me')).body.workspace.id as string;
    const SECRET = 'CONTEUDO-CNAB-SECRETO-XYZ';
    const [file] = [...(await admin().execute(
      sql`insert into boleto_files (workspace_id, kind, name, content, sha256) values (${ws}, 'remessa', 'CB151201.REM', ${SECRET}, 'h1') returning id`,
    ))] as { id: string }[];
    const [boleto] = [...(await admin().execute(
      sql`insert into boletos (workspace_id, client_id, nosso_numero, due_date, amount, status, remessa_id)
          values (${ws}, ${clientId}, 7, '2026-12-20', 10000, 'sent', ${file!.id}) returning id`,
    ))] as { id: string }[];
    await admin().execute(
      sql`insert into boleto_items (workspace_id, boleto_id, amount, description) values (${ws}, ${boleto!.id}, 10000, 'Honorário')`,
    );

    const exported = await owner.get('/workspaces/current/export');
    expect(exported.status).toBe(200);
    const body = exported.body;
    expect(body.billingSettings).toHaveLength(1);
    expect(body.boletos).toEqual([expect.objectContaining({ id: boleto!.id, nossoNumero: 7 })]);
    expect(body.boletoItems).toEqual([expect.objectContaining({ boletoId: boleto!.id, description: 'Honorário' })]);
    expect(body.boletoFiles).toEqual([expect.objectContaining({ id: file!.id, name: 'CB151201.REM' })]);
    expect(body.boletoFiles[0].content).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });
});
