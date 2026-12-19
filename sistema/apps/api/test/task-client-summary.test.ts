// GET /tasks/clients/:id/summary: the basic registry data of a client in the audit's balloon over the name
// (CNPJ decrypted, regime, Simples annex, registrations). Every member reads it, a collaborator included;
// only those fields leave; another office's client (or a supplier) is 404.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { createTestApp, registerUser, resetDb, type Client } from './helpers';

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

async function member(owner: Client, role: 'editor' | 'viewer', name: string): Promise<Client> {
  const email = `${role}-${randomUUID()}@teste.com`;
  const invite = await owner.post('/workspaces/current/invites', { email, role });
  expect(invite.status).toBe(201);
  const guest = await registerUser(app, name, email);
  expect((await guest.post(`/invites/${invite.body.inviteUrl.split('/convite/')[1]}/accept`)).status).toBe(200);
  return guest;
}

const CLIENT = {
  name: 'Padaria Pão Dourado Ltda',
  tradeName: 'Pão Dourado',
  document: '11.222.333/0001-81',
  taxRegime: 'simples_nacional',
  simplesAnnex: 'III',
  contractStartDate: '2026-01-10',
  stateRegistration: '110.042.490.114',
  municipalRegistration: '4.567.890-1',
  responsibleDocument: '529.982.247-25',
};

describe('GET /tasks/clients/:id/summary', () => {
  it('a collaborator reads only the basic data, decrypted; another office gets 404', async () => {
    const ana = await registerUser(app, 'Ana Titular');
    const carla = await member(ana, 'viewer', 'Carla Souza');
    const created = await ana.post('/clients', CLIENT);
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const res = await carla.get(`/tasks/clients/${id}/summary`);
    expect(res.status).toBe(200);
    // Exactly these fields: nothing financial, no accesses, no responsible CPF.
    expect(res.body).toEqual({
      id,
      name: 'Padaria Pão Dourado Ltda',
      legalName: 'Padaria Pão Dourado Ltda',
      document: '11222333000181',
      taxRegime: 'simples_nacional',
      simplesAnnex: 'III',
      stateRegistration: '110.042.490.114',
      stateRegistrationExempt: false,
      municipalRegistration: '4.567.890-1',
    });

    // Exempt from the state registration: no number, the flag.
    const exempt = await ana.post('/clients', {
      ...CLIENT,
      name: 'Consultoria Exata Ltda',
      tradeName: null,
      document: '45.723.174/0001-10',
      taxRegime: 'presumed_profit',
      simplesAnnex: null,
      stateRegistration: null,
      stateRegistrationExempt: true,
      municipalRegistration: null,
    });
    expect(exempt.status).toBe(201);
    expect((await carla.get(`/tasks/clients/${exempt.body.id}/summary`)).body).toMatchObject({
      taxRegime: 'presumed_profit',
      simplesAnnex: null,
      stateRegistration: null,
      stateRegistrationExempt: true,
      municipalRegistration: null,
    });

    // Another office: the same id is not found (never 403, never the data).
    const bruno = await registerUser(app, 'Bruno Outro');
    const other = await bruno.get(`/tasks/clients/${id}/summary`);
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).not.toContain('Pão Dourado');
    expect((await bruno.get(`/tasks/clients/${randomUUID()}/summary`)).status).toBe(404);

    // A supplier is not a client.
    const supplier = await ana.post('/contacts', { name: 'Fornecedor Papelaria' });
    expect(supplier.status).toBe(201);
    expect((await ana.get(`/tasks/clients/${supplier.body.id}/summary`)).status).toBe(404);

    // Invalid id: 400; no session: 401.
    expect((await carla.get('/tasks/clients/nao-e-uuid/summary')).status).toBe(400);
    const anonymous = await app.inject({ method: 'GET', url: `/api/tasks/clients/${id}/summary` });
    expect(anonymous.statusCode).toBe(401);
  });
});
