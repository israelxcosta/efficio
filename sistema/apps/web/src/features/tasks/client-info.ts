import { formatDocument, onlyDigits, TAX_REGIME_LABELS, type TaskClientSummary, type TaxRegime } from '@effinance/shared';

// Lines of the audit's balloon over the client name (client-info-card.tsx): label, what is shown and what a
// click copies. Numbers (CNPJ/CPF and the registrations) copy only their digits (owner's rule, 19/12/2026:
// `copyDigits`); the regime and the annex copy as text; an empty field shows "—" and copies nothing.

export interface ClientInfoLine {
  key: 'document' | 'regime' | 'annex' | 'state' | 'municipal';
  label: string;
  value: string;
  /** Text a click copies; null when there is nothing to copy. */
  copy: string | null;
  /** A number: copied with `copyDigits` (`copy` already holds only the digits). */
  numeric: boolean;
}

export const EMPTY_VALUE = '—';

/** What the audit already knows before the summary arrives. */
export type ClientInfoSeed = Pick<TaskClientSummary, 'legalName' | 'document' | 'taxRegime'>;

const ANNEX_ACTIVITY: Record<NonNullable<TaskClientSummary['simplesAnnex']>, string> = {
  I: 'Comércio',
  II: 'Indústria',
  III: 'Serviços',
  IV: 'Serviços',
  V: 'Serviços',
};

function text(value: string | null | undefined): Pick<ClientInfoLine, 'value' | 'copy' | 'numeric'> {
  const v = value?.trim();
  return v ? { value: v, copy: v, numeric: false } : { value: EMPTY_VALUE, copy: null, numeric: false };
}

/** A registration: shown as typed, copied with the digits only (nothing to copy without a digit). */
function registration(value: string | null | undefined): Pick<ClientInfoLine, 'value' | 'copy' | 'numeric'> {
  const v = value?.trim();
  return v ? { value: v, copy: onlyDigits(v) || null, numeric: true } : { value: EMPTY_VALUE, copy: null, numeric: true };
}

/** "CNPJ" (14 digits) or "CPF" (11). */
export function documentLabel(document: string): 'CNPJ' | 'CPF' {
  return onlyDigits(document).length === 11 ? 'CPF' : 'CNPJ';
}

/**
 * The balloon's lines. `summary` null (still loading): the document and the regime come from the audit
 * and the rest is absent (the card shows placeholders). The annex line only under the Simples Nacional.
 */
export function clientInfoLines(seed: ClientInfoSeed, summary: TaskClientSummary | null): ClientInfoLine[] {
  const source = summary ?? seed;
  const digits = onlyDigits(source.document);
  const lines: ClientInfoLine[] = [
    {
      key: 'document',
      label: documentLabel(digits),
      value: digits ? formatDocument(digits) : EMPTY_VALUE,
      copy: digits || null,
      numeric: true,
    },
    { key: 'regime', label: 'Regime', ...text(TAX_REGIME_LABELS[source.taxRegime as TaxRegime]) },
  ];
  if (!summary) return lines;
  if (summary.taxRegime === 'simples_nacional') {
    const annex = summary.simplesAnnex;
    lines.push({
      key: 'annex',
      label: 'Anexo',
      value: annex ? `${annex} (${ANNEX_ACTIVITY[annex]})` : EMPTY_VALUE,
      copy: annex ? `Anexo ${annex}` : null,
      numeric: false,
    });
  }
  lines.push(
    summary.stateRegistrationExempt
      ? { key: 'state', label: 'Inscrição estadual', value: 'Isenta', copy: null, numeric: false }
      : { key: 'state', label: 'Inscrição estadual', ...registration(summary.stateRegistration) },
    { key: 'municipal', label: 'Inscrição municipal', ...registration(summary.municipalRegistration) },
  );
  return lines;
}
