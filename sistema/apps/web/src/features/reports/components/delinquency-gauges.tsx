import { DELINQUENCY_RISK_LABELS, formatBRL, type DelinquencyClient, type DelinquencyRisk, type ISODate, type ReworkCounts } from '@effinance/shared';
import { StackBar } from '@/components/charts/stack-bar';
import { Card, CardHeader } from '@/components/ui/card';
import { cn, pluralize } from '@/lib/utils';
import { bandNames, formatChance, reworkSummary, riskBands } from '../delinquency-view';

/**
 * Colours of each risk band (tokens only, spec §5.3), the same ladder as the overdue age: low risk is
 * neutral, Atenção light blue (R5), Risco alto pastel red, Crítico the strong pastel red. Badges keep
 * AA text (warning / danger on their soft fills).
 */
export const RISK_TONE: Record<DelinquencyRisk, { text: string; bg: string; soft: string; color: string }> = {
  baixo: { text: 'text-fg', bg: 'bg-[var(--app-chart-neutral)]', soft: 'bg-bg-subtle text-muted', color: 'var(--app-chart-neutral)' },
  moderado: { text: 'text-warning', bg: 'bg-chart-blue-5', soft: 'bg-warning-soft text-warning', color: 'var(--app-chart-blue-5)' },
  alto: { text: 'text-danger', bg: 'bg-chart-red', soft: 'bg-danger-soft text-danger', color: 'var(--app-chart-red)' },
  critico: { text: 'text-danger', bg: 'bg-chart-red-strong', soft: 'bg-danger-soft text-danger ring-1 ring-inset ring-danger/50', color: 'var(--app-chart-red-strong)' },
};

/** Worst first: the order of the bar and of the bands of "Carteira por risco". */
const WORST_FIRST: DelinquencyRisk[] = ['critico', 'alto', 'moderado', 'baixo'];

/** Status chip of a risk band: the colour on the square, the text in ink. */
export function RiskBadge({ risk, className }: { risk: DelinquencyRisk; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 items-center gap-1.5 rounded-full border border-border bg-surface px-2 text-mini font-semibold whitespace-nowrap text-fg', className)}>
      <span className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: RISK_TONE[risk].color }} aria-hidden />
      {DELINQUENCY_RISK_LABELS[risk]}
    </span>
  );
}

/**
 * Carteira por risco (spec §5.3), in place of the thermometer: how many clients are at high or
 * critical risk, the bar of the bands (worst first), each band with its clients and open amount,
 * the average chance of paying late and the rework of the last 90 days.
 */
export function PortfolioRiskCardView({
  clients,
  probability,
  className,
}: {
  clients: readonly DelinquencyClient[];
  probability: number;
  /** Period of the report (kept for callers; not shown). */
  from?: ISODate;
  to?: ISODate;
  className?: string;
}) {
  const bands = riskBands(clients);
  const atRisk = bands.critico.count + bands.alto.count;
  const rework = reworkSummary(clients);
  return (
    <Card className={cn('flex min-w-0 flex-col p-4 sm:p-5', className)}>
      <CardHeader title="Carteira por risco" />
      <div className="mt-4 flex flex-1 flex-col">
        <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className="tabular text-display leading-none font-semibold tracking-tight whitespace-nowrap text-fg">{`${atRisk} de ${clients.length}`}</span>
          <span className="text-caption text-muted">clientes em risco alto ou crítico</span>
        </p>
        <StackBar className="mt-4" size="lg" segments={WORST_FIRST.map((risk) => ({ value: bands[risk].count, color: RISK_TONE[risk].color, label: DELINQUENCY_RISK_LABELS[risk] }))} />
        <ul className="mt-2 flex flex-col divide-y divide-border" aria-label="Clientes por faixa de risco">
          {WORST_FIRST.map((risk) => {
            const band = bands[risk];
            return (
              <li key={risk} className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-center gap-x-3 py-2.5">
                <RiskBadge risk={risk} className="w-fit" />
                <span className="min-w-0">
                  <span className={cn('block text-body-sm font-medium', band.count === 0 ? 'text-muted' : 'text-fg')}>{pluralize(band.count, 'cliente', 'clientes')}</span>
                  {band.count > 0 ? <span className="block truncate text-caption text-muted">{bandNames([...clients], risk)}</span> : null}
                </span>
                <span className={cn('tabular text-right text-body-sm whitespace-nowrap', band.openAmount > 0 ? 'font-semibold text-fg' : 'text-subtle')}>
                  {band.openAmount > 0 ? formatBRL(band.openAmount) : band.count === 0 ? '—' : 'em dia'}
                </span>
              </li>
            );
          })}
        </ul>
        <dl className="mt-auto grid grid-cols-2 gap-4 border-t border-border pt-3">
          <div>
            <dt className="text-caption text-muted">Chance média de atraso</dt>
            <dd className="tabular mt-0.5 text-title-sm font-semibold text-fg">{formatChance(probability)}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted">Clientes com retrabalho</dt>
            <dd className="mt-0.5 flex items-baseline gap-1.5">
              <span className="tabular text-title-sm font-semibold text-fg">{rework.clients}</span>
              {rework.clients > 0 ? <span className="text-caption text-muted">{`${pluralize(rework.tasks, 'tarefa', 'tarefas')} em 90 dias`}</span> : null}
            </dd>
          </div>
        </dl>
      </div>
    </Card>
  );
}

/** Small horizontal gauge of a client's score (0..1000): navy for low risk, else the colour of its band. */
export function ScoreBar({ score, risk, className }: { score: number; risk: DelinquencyRisk; className?: string }) {
  const pct = Math.max(0, Math.min(1000, score)) / 10;
  return (
    <span className={cn('block h-1.5 w-full overflow-hidden rounded-[2px] bg-bg-subtle', className)} aria-hidden>
      <span className="block h-full min-w-1 rounded-[2px]" style={{ width: `${pct}%`, backgroundColor: risk === 'baixo' ? 'var(--app-chart-income)' : RISK_TONE[risk].color }} />
    </span>
  );
}

export interface ScoreCompositionInput {
  punctuality: number;
  openPenalty: number;
  /** Open past-due receivables behind `openPenalty`. */
  openCount: number;
  reworkPenalty: number;
  rework: ReworkCounts;
  score: number;
}

/** "(2 + 1 antiga)" / "(2)" / "(1 antiga)": the rework behind the penalty. */
export function reworkPartsLabel(rework: ReworkCounts): string {
  const older = Math.max(0, rework.last12Months - rework.last90Days);
  const olderText = `${older} ${older === 1 ? 'antiga' : 'antigas'}`;
  if (rework.last90Days > 0 && older > 0) return `${rework.last90Days} + ${olderText}`;
  return rework.last90Days > 0 ? String(rework.last90Days) : olderText;
}

/**
 * The parts of the score, one per line with the value on the right (spec §5.4): punctuality, the open
 * penalty and the rework penalty (each only when it takes something), then "= score". `tone="inverse"`
 * for the dark tooltip.
 */
export function ScoreComposition({
  s,
  tone = 'default',
  full = false,
  className,
}: {
  s: ScoreCompositionInput;
  tone?: 'default' | 'inverse';
  /** Client report: every part (also the zero ones) with the longer labels. */
  full?: boolean;
  className?: string;
}) {
  const inverse = tone === 'inverse';
  const older = Math.max(0, s.rework.last12Months - s.rework.last90Days);
  const rows: { label: string; value: string; danger?: boolean }[] = [{ label: 'Pontualidade', value: String(s.punctuality) }];
  if (full || s.openPenalty > 0) {
    rows.push({
      label: full ? `Em aberto (${s.openCount} ${s.openCount === 1 ? 'vencida' : 'vencidas'})` : `Em aberto (${s.openCount})`,
      value: s.openPenalty > 0 ? `−${s.openPenalty}` : '0',
      danger: s.openPenalty > 0,
    });
  }
  if (full || s.reworkPenalty > 0) {
    rows.push({
      label: full ? `Retrabalho (${s.rework.last90Days} em 90 dias${older > 0 ? ` + ${older}` : ''})` : `Retrabalho (${reworkPartsLabel(s.rework)})`,
      value: s.reworkPenalty > 0 ? `−${s.reworkPenalty}` : '0',
      danger: s.reworkPenalty > 0,
    });
  }
  return (
    <dl className={cn('tabular flex flex-col gap-0.5', className)}>
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-4">
          <dt className={inverse ? undefined : 'text-muted'}>{r.label}</dt>
          <dd className={cn('font-semibold whitespace-nowrap', !inverse && (r.danger ? 'text-danger' : 'text-fg'))}>{r.value}</dd>
        </div>
      ))}
      <div className={cn('mt-0.5 flex items-baseline justify-between gap-4 border-t pt-1 font-semibold', inverse ? 'border-bg/30' : 'border-border text-fg')}>
        <dt>Score</dt>
        <dd className="whitespace-nowrap">{`= ${s.score}`}</dd>
      </div>
    </dl>
  );
}
