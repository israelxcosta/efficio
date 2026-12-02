// The official CNAE table (IBGE, CONCLA) for the "Atividade principal" field: typing the 7-digit code of a
// subclass fills its description (owner, 02/12/2026). Read from IBGE's public API at the moment of the
// lookup (always the current version of the table); plain fetch, no key.

import { formatCnae, type CnaeLookupResult } from '@effinance/shared';

export interface CnaeProvider {
  readonly name: 'ibge' | 'fake';
  /** `code`: 7 digits. Null when the subclass does not exist. */
  lookup(code: string): Promise<CnaeLookupResult | null>;
}

export class CnaeProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CnaeProviderError';
  }
}

/** IBGE writes the descriptions in capitals: "COMÉRCIO VAREJISTA…" → "Comércio varejista…". */
export function sentenceCase(value: string): string {
  const lower = value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
  return lower.charAt(0).toLocaleUpperCase('pt-BR') + lower.slice(1);
}

export function cnaeResult(code: string, description: string): CnaeLookupResult {
  const text = sentenceCase(description).slice(0, 180);
  return { code: formatCnae(code), description: text, label: `${formatCnae(code)} — ${text}` };
}

type Fetch = typeof fetch;

export class IbgeCnaeProvider implements CnaeProvider {
  readonly name = 'ibge' as const;
  constructor(private readonly options: { fetch?: Fetch; timeoutMs?: number } = {}) {}

  async lookup(code: string): Promise<CnaeLookupResult | null> {
    const doFetch = this.options.fetch ?? globalThis.fetch.bind(globalThis);
    let res: Response;
    try {
      res = await doFetch(`https://servicodados.ibge.gov.br/api/v2/cnae/subclasses/${code}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 8_000),
      });
    } catch {
      throw new CnaeProviderError('IBGE indisponível');
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new CnaeProviderError(`IBGE respondeu ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new CnaeProviderError('IBGE: resposta inválida');
    }
    // The API answers an object, or a list with it (empty list = unknown code).
    const item = (Array.isArray(body) ? body[0] : body) as { id?: unknown; descricao?: unknown } | undefined;
    if (!item || typeof item.descricao !== 'string' || !item.descricao.trim()) return null;
    if (String(item.id ?? code).replace(/\D/g, '') !== code) return null;
    return cnaeResult(code, item.descricao);
  }
}

/** Tests and development without network: a few real subclasses. */
export class FakeCnaeProvider implements CnaeProvider {
  readonly name = 'fake' as const;
  private static readonly TABLE: Record<string, string> = {
    '4752100': 'COMÉRCIO VAREJISTA ESPECIALIZADO DE EQUIPAMENTOS DE TELEFONIA E COMUNICAÇÃO',
    '6920601': 'ATIVIDADES DE CONTABILIDADE',
    '5611201': 'RESTAURANTES E SIMILARES',
  };
  async lookup(code: string): Promise<CnaeLookupResult | null> {
    const d = FakeCnaeProvider.TABLE[code];
    return d ? cnaeResult(code, d) : null;
  }
}
