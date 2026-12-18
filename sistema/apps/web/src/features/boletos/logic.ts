import { addMonths, formatBRL, formatDateBR, type BoletoFile, type BoletoPreview, type BoletoProblem, type ISODate } from '@effinance/shared';

export const PROBLEM_LABELS: Record<BoletoProblem, string> = {
  no_document: 'Sem CNPJ/CPF',
  no_zip: 'Sem CEP',
  no_address: 'Sem endereço',
  past_due: 'Vencido',
  amount_too_high: 'Valor acima do limite do boleto',
};

/** A group with a problem stays out of the remessa: no checkbox. */
export const isSelectable = (item: BoletoPreview) => item.problems.length === 0;

/** The next month, whole: from its first to its last day (default of "De / Até"). */
export function nextMonthPeriod(today: ISODate): { from: ISODate; to: ISODate } {
  const first = `${addMonths(`${today.slice(0, 7)}-01`, 1).slice(0, 7)}-01`;
  const last = addMonths(first, 1);
  const lastDay = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)) - 1, 0)).getUTCDate();
  return { from: first, to: `${first.slice(0, 7)}-${String(lastDay).padStart(2, '0')}` };
}

export function selectionTotals(items: BoletoPreview[], selected: ReadonlySet<string>): { count: number; total: number } {
  let count = 0;
  let total = 0;
  for (const item of items) {
    if (!selected.has(item.key) || !isSelectable(item)) continue;
    count += 1;
    total += item.amount;
  }
  return { count, total };
}

/** "37,5" / "2.5" -> basis points (3750); empty = 0; null when it is not a percentage with up to 2 decimals. */
export function parseBps(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim().replace(',', '.');
  if (t === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

export function bpsToText(bps: number): string {
  return bps === 0 ? '' : (bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** The counts the file carried, as a line ("2 boletos · R$ 1.500,00"). */
export function fileSummaryText(file: Pick<BoletoFile, 'kind' | 'summary'>): string {
  const s = file.summary ?? {};
  const parts: string[] = [];
  if (file.kind === 'remessa') {
    parts.push(`${num(s.boletos)} ${num(s.boletos) === 1 ? 'boleto' : 'boletos'}`);
    if (typeof s.total === 'number') parts.push(formatBRL(s.total));
    if (num(s.cancelled) > 0) parts.push(`${num(s.cancelled)} ${num(s.cancelled) === 1 ? 'baixa' : 'baixas'}`);
    if (typeof s.from === 'string' && typeof s.to === 'string') parts.push(`${formatDateBR(s.from)} a ${formatDateBR(s.to)}`);
  } else {
    const add = (n: unknown, one: string, many: string) => num(n) > 0 && parts.push(`${num(n)} ${num(n) === 1 ? one : many}`);
    add(s.registered, 'registrado', 'registrados');
    add(s.paid, 'pago', 'pagos');
    add(s.divergent, 'com diferença', 'com diferença');
    add(s.rejected, 'rejeitado', 'rejeitados');
    add(s.canceled, 'baixado', 'baixados');
    add(s.cancelRejected, 'baixa recusada', 'baixas recusadas');
    add(s.unknown, 'desconhecido', 'desconhecidos');
  }
  return parts.join(' · ');
}
