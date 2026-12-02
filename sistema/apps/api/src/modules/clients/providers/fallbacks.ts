// Other public sources of the Receita Federal registry, used when BrasilAPI refuses the server (403
// to datacenter IPs) or is down: CNPJá Open (open.cnpja.com) and ReceitaWS. No credentials; both
// have small free quotas (a few lookups a minute), enough for registering a client by hand. Every
// field is untrusted text, normalized like BrasilAPI's.

import { isISODate, onlyDigits, type CnpjLookupResult, type CnpjPartner, type TaxRegime } from '@effinance/shared';
import { activity, CNPJ_USER_AGENT, email, phone, street, text, titleCase } from './brasilapi';
import { CnpjProviderError, type CnpjProvider } from './types';

type Fetch = typeof fetch;
type Json = Record<string, unknown>;

async function getJson(doFetch: Fetch, url: string, timeoutMs: number, source: string): Promise<{ status: number; body: Json | null }> {
  let res: Response;
  try {
    res = await doFetch(url, { headers: { accept: 'application/json', 'user-agent': CNPJ_USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new CnpjProviderError(`${source} indisponível`);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body: body && typeof body === 'object' ? (body as Json) : null };
}

const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.slice(0, 30).map(obj) : []);

function result(cnpj: string, r: Omit<CnpjLookupResult, 'document' | 'responsibleName'>): CnpjLookupResult {
  const administrator = r.partners.find((p) => /administrador|diretor|presidente|titular/i.test(p.role ?? '')) ?? r.partners[0];
  return { document: cnpj, ...r, responsibleName: administrator?.name ?? null };
}

/** CNPJá Open: GET https://open.cnpja.com/office/:cnpj */
export class CnpjaOpenProvider implements CnpjProvider {
  readonly name = 'cnpja' as const;
  constructor(private readonly options: { fetch?: Fetch; timeoutMs?: number } = {}) {}

  async lookup(cnpj: string): Promise<CnpjLookupResult | null> {
    const doFetch = this.options.fetch ?? globalThis.fetch.bind(globalThis);
    const { status, body } = await getJson(doFetch, `https://open.cnpja.com/office/${cnpj}`, this.options.timeoutMs ?? 10_000, 'CNPJá');
    if (status === 404) return null;
    if (status !== 200 || !body) throw new CnpjProviderError(`CNPJá respondeu ${status}`);
    const company = obj(body.company);
    const name = text(company.name, 160);
    if (!name) throw new CnpjProviderError('CNPJá: resposta sem razão social');
    const address = obj(body.address);
    const main = obj(body.mainActivity);
    const phones = list(body.phones).map((p) => `${text(p.area, 3) ?? ''}${text(p.number, 12) ?? ''}`);
    const emails = list(body.emails).map((e) => e.address);
    const founded = text(body.founded, 10);
    const uf = text(address.state, 2)?.toUpperCase() ?? null;
    const regime: TaxRegime | null = obj(company.simei).optant === true ? 'mei' : obj(company.simples).optant === true ? 'simples_nacional' : null;
    const partners: CnpjPartner[] = list(company.members)
      .map((m) => ({ name: titleCase(text(obj(m.person).name, 120)), role: text(obj(m.role).text, 80) }))
      .filter((p): p is CnpjPartner => Boolean(p.name));
    return result(cnpj, {
      name,
      tradeName: text(body.alias, 160),
      openedAt: founded && isISODate(founded) ? founded : null,
      mainActivity: activity(main.id, main.text),
      registrationStatus: text(obj(body.status).text, 40)?.toUpperCase() ?? null,
      email: emails.map(email).find(Boolean) ?? null,
      phone: phone(...phones),
      zipCode: (() => {
        const zip = onlyDigits(text(address.zip, 10));
        return zip.length === 8 ? zip : null;
      })(),
      street: street(null, address.street),
      number: text(address.number, 20),
      complement: titleCase(text(address.details, 60)),
      district: titleCase(text(address.district, 80)),
      city: titleCase(text(address.city, 80)),
      state: uf && /^[A-Z]{2}$/.test(uf) ? uf : null,
      taxRegime: regime,
      partners,
    });
  }
}

/** ReceitaWS: GET https://receitaws.com.br/v1/cnpj/:cnpj (dates as dd/mm/yyyy). */
export class ReceitaWsProvider implements CnpjProvider {
  readonly name = 'receitaws' as const;
  constructor(private readonly options: { fetch?: Fetch; timeoutMs?: number } = {}) {}

  async lookup(cnpj: string): Promise<CnpjLookupResult | null> {
    const doFetch = this.options.fetch ?? globalThis.fetch.bind(globalThis);
    const { status, body } = await getJson(doFetch, `https://receitaws.com.br/v1/cnpj/${cnpj}`, this.options.timeoutMs ?? 10_000, 'ReceitaWS');
    if (status === 404) return null;
    if (status !== 200 || !body) throw new CnpjProviderError(`ReceitaWS respondeu ${status}`);
    if (body.status === 'ERROR') {
      if (/inv[aá]lido|n[aã]o encontrad/i.test(String(body.message ?? ''))) return null;
      throw new CnpjProviderError('ReceitaWS recusou a consulta');
    }
    const name = text(body.nome, 160);
    if (!name) throw new CnpjProviderError('ReceitaWS: resposta sem razão social');
    const opened = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text(body.abertura, 10) ?? '');
    const openedAt = opened ? `${opened[3]}-${opened[2]}-${opened[1]}` : null;
    const main = list(body.atividade_principal)[0] ?? {};
    const uf = text(body.uf, 2)?.toUpperCase() ?? null;
    const zip = onlyDigits(text(body.cep, 12));
    const regime: TaxRegime | null = obj(body.simei).optante === true ? 'mei' : obj(body.simples).optante === true ? 'simples_nacional' : null;
    const partners: CnpjPartner[] = list(body.qsa)
      .map((p) => ({ name: titleCase(text(p.nome, 120)), role: text(p.qual, 80) }))
      .filter((p): p is CnpjPartner => Boolean(p.name));
    return result(cnpj, {
      name,
      tradeName: text(body.fantasia, 160),
      openedAt: openedAt && isISODate(openedAt) ? openedAt : null,
      mainActivity: activity(main.code, main.text),
      registrationStatus: text(body.situacao, 40),
      email: email(body.email),
      phone: phone(...String(body.telefone ?? '').split('/')),
      zipCode: zip.length === 8 ? zip : null,
      street: street(null, body.logradouro),
      number: text(body.numero, 20),
      complement: titleCase(text(body.complemento, 60)),
      district: titleCase(text(body.bairro, 80)),
      city: titleCase(text(body.municipio, 80)),
      state: uf && /^[A-Z]{2}$/.test(uf) ? uf : null,
      taxRegime: regime,
      partners,
    });
  }
}

/**
 * Tries each source in turn: the first company found wins. "Not found" does not stop the chain (owner,
 * 02/12/2026): BrasilAPI reads the Receita's monthly open data, so a CNPJ opened in the last weeks is
 * "not found" there while CNPJá and ReceitaWS already have it. Only when no source finds it: "not found"
 * if any said so, else the last error (all unavailable).
 */
export class ChainCnpjProvider implements CnpjProvider {
  readonly name = 'chain' as const;
  constructor(private readonly providers: readonly CnpjProvider[]) {}

  async lookup(cnpj: string): Promise<CnpjLookupResult | null> {
    let last: CnpjProviderError | null = null;
    let notFound = false;
    for (const provider of this.providers) {
      try {
        const found = await provider.lookup(cnpj);
        if (found) return found;
        notFound = true;
      } catch (error) {
        if (!(error instanceof CnpjProviderError)) throw error;
        last = error;
      }
    }
    if (notFound) return null;
    throw last ?? new CnpjProviderError('Nenhuma fonte da Receita respondeu');
  }
}
