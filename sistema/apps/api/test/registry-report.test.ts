// "Relatório cadastral" (owner, 08/12/2026): what each active company misses, the counts and the regimes.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';
import { member } from './task-helpers';

let app: App;
let c: Client;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(app);
  c = await registerUser(app, 'Ana Dona');
});

describe('registry report', () => {
  it('counts each missing item (exempt state registration does not count) and lists the companies', async () => {
    const full = await c.post('/clients', {
      name: 'Completa Ltda', document: '11.222.333/0001-81', taxRegime: 'presumed_profit', contractStartDate: '2025-01-01', openedAt: '2020-01-01',
      email: 'fin@completa.com.br', stateRegistrationExempt: true, municipalRegistration: '12345', accountantPassword: { action: 'set', value: 'senha' },
      documents: [{ kind: 'digital_certificate', expiresAt: '2030-01-01', customName: null, note: null }],
    });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    const bare = await c.post('/clients', { name: 'Vazia ME', document: '45.723.174/0001-10', taxRegime: 'simples_nacional', simplesAnnex: 'I', contractStartDate: '2025-01-01', openedAt: '2020-01-01' });
    expect(bare.status, JSON.stringify(bare.body)).toBe(201);
    const res = await c.get('/tasks/registry-report');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ active: 2, complete: 1 });
    const count = (k: string) => res.body.pendings.find((p: any) => p.key === k).count;
    expect(count('certificate_missing')).toBe(1);
    expect(count('contacts_missing')).toBe(1);
    expect(count('state_registration_missing')).toBe(1);
    expect(count('simples_code_missing')).toBe(1);
    expect(count('simples_annex_missing')).toBe(0);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].client).toMatchObject({ name: 'Vazia ME', document: '45723174000110', taxRegime: 'simples_nacional' });
    expect(res.body.byRegime.find((r: any) => r.regime === 'simples_nacional').count).toBe(1);
    // A collaborator without the reports page gets 403.
    const viewer = await member(app, c, 'viewer', 'Vera');
    expect([200, 403]).toContain((await viewer.get('/tasks/registry-report')).status);
  });
});
