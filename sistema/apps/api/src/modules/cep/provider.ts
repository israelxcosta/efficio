// Address by CEP for the address fields of the forms (clients, suppliers, unions, office). Public
// services, no key: ViaCEP first, BrasilAPI when ViaCEP fails. Plain fetch (also runs in the demo).

import type { CepLookupResult } from '@effinance/shared';

export interface CepProvider {
  readonly name: 'public' | 'fake';
  /** `cep`: 8 digits. Null when the CEP does not exist. */
  lookup(cep: string): Promise<CepLookupResult | null>;
}

/** No service could be reached or the answers were unusable. */
export class CepProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CepProviderError';
  }
}

const text = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const uf = (v: unknown) => {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(s) ? s : null;
};

type Fetch = typeof fetch;

export class PublicCepProvider implements CepProvider {
  readonly name = 'public' as const;
  constructor(private readonly options: { fetch?: Fetch; timeoutMs?: number } = {}) {}

  private async get(url: string): Promise<{ status: number; body: unknown }> {
    const doFetch = this.options.fetch ?? globalThis.fetch.bind(globalThis);
    const res = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(this.options.timeoutMs ?? 6_000) });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  }

  async lookup(cep: string): Promise<CepLookupResult | null> {
    try {
      const { status, body } = await this.get(`https://viacep.com.br/ws/${cep}/json/`);
      const b = body as Record<string, unknown> | null;
      if (status === 200 && b && b.erro !== true && b.erro !== 'true') {
        return { zipCode: cep, street: text(b.logradouro), district: text(b.bairro, 80), city: text(b.localidade, 80), state: uf(b.uf) };
      }
      if (status === 200 && b) return null; // { erro: true }: CEP that does not exist
    } catch {
      // ViaCEP unreachable: try BrasilAPI.
    }
    try {
      const { status, body } = await this.get(`https://brasilapi.com.br/api/cep/v2/${cep}`);
      const b = body as Record<string, unknown> | null;
      if (status === 404) return null;
      if (status === 200 && b) {
        return { zipCode: cep, street: text(b.street), district: text(b.neighborhood, 80), city: text(b.city, 80), state: uf(b.state) };
      }
    } catch {
      // Both unreachable.
    }
    throw new CepProviderError('Consulta de CEP indisponível');
  }
}

/** Tests and development without network: a few CEPs. */
export class FakeCepProvider implements CepProvider {
  readonly name = 'fake' as const;
  async lookup(cep: string): Promise<CepLookupResult | null> {
    const known: Record<string, Omit<CepLookupResult, 'zipCode'>> = {
      '13844070': { street: 'Avenida Padre Jaime', district: 'Jardim Centenário', city: 'Mogi Guaçu', state: 'SP' },
      '01310100': { street: 'Avenida Paulista', district: 'Bela Vista', city: 'São Paulo', state: 'SP' },
    };
    const hit = known[cep];
    return hit ? { zipCode: cep, ...hit } : null;
  }
}
