// CEP lookup for the address fields and the fallback sources of the CNPJ lookup (BrasilAPI refuses
// datacenter IPs with 403: CNPJá and ReceitaWS answer instead).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { BrasilApiCnpjProvider } from '../src/modules/clients/providers/brasilapi';
import { ChainCnpjProvider, CnpjaOpenProvider, ReceitaWsProvider } from '../src/modules/clients/providers/fallbacks';
import { CnpjProviderError } from '../src/modules/clients/providers/types';
import { PublicCepProvider } from '../src/modules/cep/provider';
import { createTestApp, registerUser, resetDb } from './helpers';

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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchBy = (routes: Record<string, () => Response>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = String(input);
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    if (!hit) throw new TypeError('network down');
    return hit[1]();
  }) as typeof fetch;

describe('GET /cep/:cep', () => {
  it('returns the address of a CEP, 404 for an unknown one and 400 for a malformed one', async () => {
    const ana = await registerUser(app, 'Ana');
    const ok = await ana.get('/cep/13844-070');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ zipCode: '13844070', street: 'Avenida Padre Jaime', district: 'Jardim Centenário', city: 'Mogi Guaçu', state: 'SP' });
    expect((await ana.get('/cep/99999999')).status).toBe(404);
    expect((await ana.get('/cep/123')).status).toBe(400);
  });

  it('public provider: ViaCEP, then BrasilAPI when ViaCEP is down; "erro" means not found', async () => {
    const via = new PublicCepProvider({
      fetch: fetchBy({ 'viacep.com.br/ws/13844070': () => json(200, { logradouro: 'Avenida Padre Jaime', bairro: 'Jardim Centenário', localidade: 'Mogi Guaçu', uf: 'sp' }) }),
    });
    expect(await via.lookup('13844070')).toMatchObject({ street: 'Avenida Padre Jaime', state: 'SP' });
    const missing = new PublicCepProvider({ fetch: fetchBy({ viacep: () => json(200, { erro: true }) }) });
    expect(await missing.lookup('99999999')).toBeNull();
    const fallback = new PublicCepProvider({
      fetch: fetchBy({ 'brasilapi.com.br/api/cep/v2': () => json(200, { street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' }) }),
    });
    expect(await fallback.lookup('01310100')).toMatchObject({ street: 'Avenida Paulista', city: 'São Paulo' });
  });
});

describe('CNPJ sources', () => {
  const CNPJ = '60020568000104';
  const cnpjaBody = {
    alias: 'Efficio',
    founded: '2025-03-10',
    status: { text: 'Ativa' },
    mainActivity: { id: 6920601, text: 'Atividades de contabilidade' },
    address: { street: 'Avenida Padre Jaime', number: '1865', details: 'SALA 12', district: 'JARDIM CENTENARIO', city: 'MOGI GUACU', state: 'SP', zip: '13844070' },
    phones: [{ area: '19', number: '996859637' }],
    emails: [{ address: 'CONTATO@EFFICIO.COM.BR' }],
    company: { name: 'EFFICIO CONTABILIDADE LTDA', simples: { optant: true }, simei: { optant: false }, members: [{ person: { name: 'ISRAEL COSTA' }, role: { text: 'Sócio-Administrador' } }] },
  };

  it('BrasilAPI 403 → CNPJá answers, normalized like BrasilAPI', async () => {
    const f = fetchBy({ 'brasilapi.com.br/api/cnpj': () => json(403, { message: 'forbidden' }), 'open.cnpja.com/office': () => json(200, cnpjaBody) });
    const chain = new ChainCnpjProvider([new BrasilApiCnpjProvider({ fetch: f }), new CnpjaOpenProvider({ fetch: f }), new ReceitaWsProvider({ fetch: f })]);
    expect(await chain.lookup(CNPJ)).toEqual({
      document: CNPJ,
      name: 'EFFICIO CONTABILIDADE LTDA',
      tradeName: 'Efficio',
      openedAt: '2025-03-10',
      mainActivity: '6920-6/01 — Atividades de contabilidade',
      registrationStatus: 'ATIVA',
      email: 'contato@efficio.com.br',
      phone: '19996859637',
      zipCode: '13844070',
      street: 'Avenida Padre Jaime',
      number: '1865',
      complement: 'Sala 12',
      district: 'Jardim Centenario',
      city: 'Mogi Guacu',
      state: 'SP',
      taxRegime: 'simples_nacional',
      partners: [{ name: 'Israel Costa', role: 'Sócio-Administrador' }],
      responsibleName: 'Israel Costa',
    });
  });

  it('BrasilAPI and CNPJá down → ReceitaWS (dd/mm/yyyy dates); all down → error; "not found" stops the chain', async () => {
    const receita = {
      status: 'OK', nome: 'EFFICIO CONTABILIDADE LTDA', fantasia: '', abertura: '10/03/2025', situacao: 'ATIVA',
      atividade_principal: [{ code: '69.20-6-01', text: 'Atividades de contabilidade' }], logradouro: 'AV PADRE JAIME', numero: '1865',
      complemento: 'SALA 12', bairro: 'JARDIM CENTENARIO', municipio: 'MOGI GUACU', uf: 'SP', cep: '13.844-070',
      email: 'contato@efficio.com.br', telefone: '(19) 9968-5963', qsa: [{ nome: 'ISRAEL COSTA', qual: '49-Sócio-Administrador' }], simples: { optante: true },
    };
    const f = fetchBy({ 'receitaws.com.br/v1/cnpj': () => json(200, receita) });
    const chain = new ChainCnpjProvider([new BrasilApiCnpjProvider({ fetch: f }), new CnpjaOpenProvider({ fetch: f }), new ReceitaWsProvider({ fetch: f })]);
    expect(await chain.lookup(CNPJ)).toMatchObject({ openedAt: '2025-03-10', zipCode: '13844070', mainActivity: '6920-6/01 — Atividades de contabilidade', taxRegime: 'simples_nacional' });

    const down = fetchBy({});
    await expect(new ChainCnpjProvider([new BrasilApiCnpjProvider({ fetch: down }), new CnpjaOpenProvider({ fetch: down })]).lookup(CNPJ)).rejects.toBeInstanceOf(CnpjProviderError);

    // A CNPJ opened in the last weeks (owner, 02/12/2026): not in BrasilAPI's monthly data yet, found by
    // CNPJá; "not found" only when no source has it.
    const recent = fetchBy({ 'brasilapi.com.br': () => json(404, {}), 'open.cnpja.com': () => json(200, cnpjaBody) });
    expect(await new ChainCnpjProvider([new BrasilApiCnpjProvider({ fetch: recent }), new CnpjaOpenProvider({ fetch: recent })]).lookup(CNPJ)).not.toBeNull();
    const nowhere = fetchBy({ 'brasilapi.com.br': () => json(404, {}), 'open.cnpja.com': () => json(404, {}), 'receitaws.com.br': () => json(503, {}) });
    expect(
      await new ChainCnpjProvider([new BrasilApiCnpjProvider({ fetch: nowhere }), new CnpjaOpenProvider({ fetch: nowhere }), new ReceitaWsProvider({ fetch: nowhere })]).lookup(CNPJ),
    ).toBeNull();
  });
});
