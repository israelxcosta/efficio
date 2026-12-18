import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowUpRight, Building2, ChevronDown, Download, MessageCircle, Search, SearchX } from 'lucide-react';
import { displayCompanyName, formatBRL, formatCNPJ, formatDateBR, formatPhone, type DelinquencyClient, type DelinquencyPaymentState } from '@effinance/shared';
import { CHART_COLORS, LegendDot, NegativeMark } from '@/components/charts/chart-utils';
import { saveBlob } from '@/lib/api';
import { csvMoney, toCsv } from '@/lib/csv';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, initials, pluralize } from '@/lib/utils';
import { collectionName } from '../delinquency-message';
import {
  CLIENT_SCOPE_LABELS,
  DELINQUENCY_SORT_LABELS,
  filterClients,
  formatChance,
  formatDays,
  reworkText,
  scopeClients,
  scoreParts,
  sortClients,
  type ClientScope,
  type DelinquencySort,
} from '../delinquency-view';
import { RiskBadge, ScoreBar, ScoreComposition } from './delinquency-gauges';

/** How the score is computed (packages/shared/src/utils/delinquency.ts and rework.ts): fixed copy of spec §5.3. */
export const SCORE_HELP =
  'Score de 0 a 1000 (maior = melhor), sempre sobre os últimos 12 meses. Parte da pontualidade: cada mensalidade atrasada pesa pela gravidade (1 a 5 dias 25%, 6 a 15 dias 50%, 16 a 30 dias 75%, mais de 30 dias 100%), os meses recentes valem mais (6 meses atrás vale metade) e quem tem pouco histórico parte de 20%. Depois desconta 50 pontos por mensalidade vencida em aberto (até 250), 40 por retrabalho nos últimos 90 dias e 10 por retrabalho de até 12 meses (até 200). Faixas: 800+ Baixo risco · 600–799 Atenção · 400–599 Risco alto · abaixo de 400 Crítico.';


export const receivablesHref = (contactId: string) => `/contas-a-receber?status=overdue&modo=year&contato=${encodeURIComponent(contactId)}`;

/** The client's financial report (its score is always of 12 months, like the row's). */
export const clientReportHref = (contactId: string) => `/relatorios/cliente/${encodeURIComponent(contactId)}`;

const SORTS: DelinquencySort[] = ['open', 'score', 'late'];
const SCOPES: ClientScope[] = ['active', 'all'];

interface Props {
  clients: DelinquencyClient[];
  months: number;
  onMessage: (client: DelinquencyClient) => void;
}

/** Companies of the report: late payments, interest/fines, days late, open amount, score and actions. */
/** The companies as listed (search, scope and order applied): open amount, lateness and score. */
function exportDelinquencyCsv(rows: readonly DelinquencyClient[], months: number) {
  const csv = toCsv(
    ['Empresa', 'Nome fantasia', 'CNPJ/CPF', 'Responsável', 'Em aberto', 'Títulos vencidos', 'Atrasos no período', 'Atraso médio (dias)', 'Maior atraso (dias)', 'Score'],
    rows.map((c) => [
      displayCompanyName(c.name),
      c.tradeName ?? '',
      c.document ?? '',
      c.responsibleName ?? '',
      csvMoney(c.openAmount),
      c.openCount,
      `${c.lateCount} de ${c.dueCount}`,
      c.avgDaysLate === null ? '' : Math.round(c.avgDaysLate),
      c.maxDaysLate,
      c.score,
    ]),
  );
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `inadimplencia-${months}-meses.csv`);
}

export function DelinquencyClients({ clients, months, onMessage }: Props) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<DelinquencySort>('open');
  const [scope, setScope] = useState<ClientScope>('active');
  const [expanded, setExpanded] = useState<string | null>(null);
  const scoped = useMemo(() => scopeClients(clients, scope), [clients, scope]);
  const hidden = clients.length - scoped.length;
  const rows = useMemo(() => sortClients(filterClients(scoped, query), sort), [scoped, query, sort]);
  const toggle = (id: string) => setExpanded((current) => (current === id ? null : id));
  const ariaSort = (key: DelinquencySort) => (sort === key ? (key === 'score' ? 'ascending' : 'descending') : undefined);

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="min-w-0">
          <h2 className="text-title-sm font-semibold tracking-tight text-fg">Empresas</h2>
          <p className="mt-0.5 text-caption text-muted">
            {pluralize(scoped.length, scope === 'active' ? 'cliente ativo' : 'cliente', scope === 'active' ? 'clientes ativos' : 'clientes')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar empresa, responsável ou CNPJ"
              className="h-9 pl-9 text-caption"
              aria-label="Buscar empresas"
            />
          </div>
          <SegmentedControl<ClientScope>
            size="sm"
            ariaLabel="Clientes"
            value={scope}
            onChange={setScope}
            options={SCOPES.map((v) => ({ value: v, label: CLIENT_SCOPE_LABELS[v] }))}
          />
          {hidden > 0 ? <span className="text-caption text-muted">{pluralize(hidden, 'inativo em dia oculto', 'inativos em dia ocultos')}</span> : null}
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <span className="text-caption text-muted">Ordenar por</span>
            <SegmentedControl<DelinquencySort>
              size="sm"
              ariaLabel="Ordenar por"
              value={sort}
              onChange={setSort}
              options={SORTS.map((s) => ({ value: s, label: DELINQUENCY_SORT_LABELS[s] }))}
            />
            <Button variant="outline" size="toolbar" onClick={() => exportDelinquencyCsv(rows, months)} disabled={rows.length === 0}>
              <Download /> Exportar CSV
            </Button>
          </div>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          className="m-4"
          icon={<SearchX />}
          title="Nenhuma empresa encontrada"
          description={query.trim() ? `Nada corresponde a "${query.trim()}".` : 'Só clientes inativos em dia no período.'}
          action={
            query.trim() ? (
              <Button variant="outline" size="sm" onClick={() => setQuery('')}>
                Limpar busca
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setScope('all')}>
                Ver todos
              </Button>
            )
          }
        />
      ) : (
        <>
          {/* Mobile and tablet: cards. */}
          <ul className="divide-y divide-border lg:hidden">
            {rows.map((c) => (
              <li key={c.contactId} className="flex flex-col gap-3 p-4">
                <ClientName client={c} expanded={expanded === c.contactId} onToggle={() => toggle(c.contactId)} />
                <PaymentsCell client={c} />
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                  <Stat label="Em aberto">
                    <OpenCell client={c} />
                  </Stat>
                  <Stat label="Média de atraso">
                    <DaysCell client={c} />
                  </Stat>
                  <Stat label="Juros e multa">
                    <FeesCell client={c} />
                  </Stat>
                </dl>
                <div className="flex items-start justify-between gap-3">
                  <ScoreCell client={c} />
                  <ReportLink client={c} />
                </div>
                {expanded === c.contactId ? <OpenItems client={c} onMessage={onMessage} /> : null}
              </li>
            ))}
          </ul>

          {/* Desktop: table. */}
          <div className="hidden lg:block">
            <table className="w-full table-fixed text-body-sm">
              <colgroup>
                <col />
                <col className="w-[176px] xl:w-[196px]" />
                <col className="w-[104px] xl:w-[116px]" />
                <col className="w-[104px] xl:w-[120px]" />
                <col className="w-[116px] xl:w-[128px]" />
                <col className="w-[272px] xl:w-[300px]" />
                <col className="w-[104px]" />
              </colgroup>
              <thead>
                <tr className="border-b border-border text-right text-caption font-medium text-muted">
                  <th className="px-4 py-2.5 text-left font-medium">Cliente</th>
                  <th className="px-3 py-2.5 text-left font-medium" aria-sort={ariaSort('late')}>
                    Mensalidades
                  </th>
                  <th className="px-3 py-2.5 font-medium">Juros e multa</th>
                  <th className="px-3 py-2.5 font-medium">Média de atraso</th>
                  <th className="px-3 py-2.5 font-medium" aria-sort={ariaSort('open')}>
                    Em aberto
                  </th>
                  <th className="py-2.5 pr-3 pl-6 text-left font-medium" aria-sort={ariaSort('score')}>
                    Score
                  </th>
                  <th className="px-4 py-2.5">
                    <span className="sr-only">Relatório</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const open = expanded === c.contactId;
                  return (
                    <Fragment key={c.contactId}>
                      <tr className={cn('border-b border-border last:border-0 hover:bg-surface-muted/60', open && 'border-b-0 bg-surface-muted/60')}>
                        <td className="px-4 py-3">
                          <ClientName client={c} expanded={open} onToggle={() => toggle(c.contactId)} />
                        </td>
                        <td className="px-3 py-3">
                          <PaymentsCell client={c} />
                        </td>
                        <td className="px-3 py-3 text-right">
                          <FeesCell client={c} />
                        </td>
                        <td className="px-3 py-3 text-right">
                          <DaysCell client={c} />
                        </td>
                        <td className="px-3 py-3 text-right">
                          <OpenCell client={c} align="right" />
                        </td>
                        <td className="py-3 pr-3 pl-6">
                          <ScoreCell client={c} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <ReportLink client={c} />
                        </td>
                      </tr>
                      {open ? (
                        <tr className="border-b border-border bg-surface-muted/60 last:border-0">
                          <td colSpan={7} className="px-4 pt-0 pb-4">
                            <OpenItems client={c} onMessage={onMessage} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-3">
            <LegendDot size="sm" color={PAYMENT_COLOR.onTime} label="No prazo" />
            <LegendDot size="sm" color={PAYMENT_COLOR.paidLate} label="Pago com atraso" />
            <LegendDot size="sm" color={PAYMENT_COLOR.openLate} label="Vencido em aberto" striped />
          </div>
        </>
      )}
    </Card>
  );
}

/** Empty report (no client receivables in the period). */
export function DelinquencyClientsEmpty() {
  return (
    <Card className="p-5">
      <EmptyState
        icon={<Building2 />}
        title="Nenhuma mensalidade de cliente no período"
        action={
          <Button asChild variant="outline" size="sm">
            <Link to="/contas-a-receber">Ir para contas a receber</Link>
          </Button>
        }
      />
    </Card>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption font-medium text-subtle">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function ClientName({ client: c, expanded, onToggle }: { client: DelinquencyClient; expanded: boolean; onToggle: () => void }) {
  // Reports name clients by the razão social (owner, 08/12/2026).
  const title = c.name;
  return (
    <button type="button" onClick={onToggle} aria-expanded={expanded} className="group flex w-full min-w-0 flex-1 items-start gap-3 text-left">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-mini font-bold text-primary-soft-fg">{initials(title)}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className="truncate font-semibold text-fg group-hover:underline group-hover:underline-offset-2">{title}</span>
          <ChevronDown className={cn('size-3.5 shrink-0 text-subtle transition-transform', expanded && 'rotate-180')} aria-hidden />
        </span>
        <span className="tabular block text-micro text-subtle">
          {c.document ? formatCNPJ(c.document) : 'Sem CNPJ'}
          {c.status === 'inactive' ? ' · inativo' : ''}
        </span>
      </span>
    </button>
  );
}

/** Colour of each receivable in the ribbon (the chart's: no prazo, pago com atraso, vencido em aberto listrado). */
const PAYMENT_COLOR: Record<DelinquencyPaymentState, string> = {
  onTime: CHART_COLORS.success,
  paidLate: CHART_COLORS.red,
  openLate: CHART_COLORS.redStrong,
};
const PAYMENT_LABEL: Record<DelinquencyPaymentState, string> = { onTime: 'no prazo', paidLate: 'pago com atraso', openLate: 'vencido em aberto' };

/** One square per receivable of the period, oldest first, and "5 de 13 com atraso". */
function PaymentsCell({ client: c }: { client: DelinquencyClient }) {
  if (c.dueCount === 0) return <span className="text-body-sm text-subtle">sem histórico</span>;
  const states = c.payments ?? [];
  return (
    <span className="block min-w-0">
      {states.length ? (
        <span className="flex max-w-full gap-[2px]" role="img" aria-label={states.map((st) => PAYMENT_LABEL[st]).join(', ')}>
          {states.map((st, i) => (
            <span
              key={i}
              className="block h-3.5 w-[9px] min-w-[3px] shrink rounded-[2px]"
              style={
                st === 'openLate'
                  ? { background: `repeating-linear-gradient(45deg, ${PAYMENT_COLOR.openLate} 0 2px, transparent 2px 4px)`, boxShadow: `inset 0 0 0 1px ${PAYMENT_COLOR.openLate}` } // taste-skill-ignore
                  : { backgroundColor: PAYMENT_COLOR[st] }
              }
            />
          ))}
        </span>
      ) : null}
      <span className="tabular mt-1 block text-caption text-muted">{`${c.lateCount} de ${c.dueCount} com atraso`}</span>
    </span>
  );
}

function FeesCell({ client: c }: { client: DelinquencyClient }) {
  const total = c.interestTotal + c.fineTotal;
  const charges = c.interestCount + c.fineCount;
  if (charges === 0) return <span className="text-body-sm text-subtle">—</span>;
  const split = [c.interestTotal ? `Juros: ${formatBRL(c.interestTotal)} (${c.interestCount}×)` : null, c.fineTotal ? `Multa: ${formatBRL(c.fineTotal)} (${c.fineCount}×)` : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <Tooltip content={split}>
      <span className="tabular cursor-default text-body-sm text-fg" tabIndex={0} aria-label={`Juros e multas: ${split}`}>
        {formatBRL(total)}
      </span>
    </Tooltip>
  );
}

function DaysCell({ client: c }: { client: DelinquencyClient }) {
  if (c.avgDaysLate === null) return <span className="text-body-sm text-subtle">no prazo</span>;
  return <span className="tabular text-body-sm text-fg">{formatDays(c.avgDaysLate)}</span>;
}

function OpenCell({ client: c, align = 'left' }: { client: DelinquencyClient; align?: 'left' | 'right' }) {
  if (c.openCount === 0) return <span className={cn('block text-body-sm whitespace-nowrap text-subtle', align === 'right' && 'text-right')}>em dia</span>;
  return (
    <span className={cn('block leading-tight', align === 'right' && 'text-right')}>
      <span className="tabular text-body-sm font-semibold text-fg">{formatBRL(c.openAmount)}</span>
      <span className="block text-caption text-muted">{pluralize(c.openCount, 'mês', 'meses')}</span>
    </span>
  );
}

/** "Relatório ↗": the client's financial report. */
function ReportLink({ client: c }: { client: DelinquencyClient }) {
  return (
    <Link
      to={clientReportHref(c.contactId)}
      aria-label={`Relatório financeiro de ${collectionName(c)}`}
      className="inline-flex items-center gap-1 text-body-sm font-semibold whitespace-nowrap text-brand-text hover:underline"
    >
      Relatório <ArrowUpRight className="size-3.5" aria-hidden />
    </Link>
  );
}

/**
 * Score of a client: the number, the bar in its band's colour and the band's chip, then one line of
 * support at most (the rework, else "pouco histórico"). Hover (or focus) shows the composition; screen
 * readers get it in one line ("Pontualidade 608 · em aberto −100 · retrabalho −90 = 418").
 */
export function ScoreCell({ client: c }: { client: DelinquencyClient; compact?: boolean }) {
  const rework = reworkText(c.rework.last90Days);
  const support = rework ?? (c.lowHistory ? 'pouco histórico' : null);
  const parts = scoreParts(c);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Tooltip
        content={
          <div className="w-[200px]">
            <p className="mb-1">Composição do score</p>
            <ScoreComposition tone="inverse" s={c} />
            <p className="mt-1">{`${formatChance(c.probability)} de chance de atrasar`}</p>
          </div>
        }
      >
        <span tabIndex={0} className="flex w-full min-w-0 cursor-default items-center gap-2.5 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-brand-500/25">
          <span className="tabular w-8 shrink-0 text-body-sm font-semibold text-fg">{c.score}</span>
          <ScoreBar score={c.score} risk={c.risk} className="w-24 min-w-12 shrink" />
          <RiskBadge risk={c.risk} className="shrink-0" />
          <span className="sr-only">{`Composição: ${parts}`}</span>
        </span>
      </Tooltip>
      {support ? <span className="pl-[42px] text-caption leading-tight text-muted">{support}</span> : null}
    </div>
  );
}

/**
 * The speech-balloon icon (same size as the row's other icon actions); "Enviar mensagem" on hover.
 * Only for clients with something overdue: the others have nothing to collect.
 */
function MessageButton({ client: c, onMessage }: { client: DelinquencyClient; onMessage: (c: DelinquencyClient) => void }) {
  if (c.overdue.length === 0) return null;
  return (
    <Button variant="ghost" size="sm" onClick={() => onMessage(c)} aria-label={`Enviar mensagem de cobrança para ${collectionName(c)}`}>
      <MessageCircle /> Enviar mensagem
    </Button>
  );
}

/** Details of a client: open past-due items, payment history in the period and contact. */
function OpenItems({ client: c, onMessage }: { client: DelinquencyClient; onMessage: (c: DelinquencyClient) => void }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <MessageButton client={c} onMessage={onMessage} />
        <Button asChild variant="ghost" size="sm">
          <Link to={receivablesHref(c.contactId)}>
            Contas a receber <ArrowUpRight />
          </Link>
        </Button>
      </div>
      {c.overdue.length > 0 ? (
        <>
          <p className="mb-1.5 text-caption font-medium text-subtle">Vencidos em aberto</p>
          <ul className="divide-y divide-border">
            {c.overdue.map((item) => (
              // Phones: description and amount, then the due date below. Wider: one line.
              <li
                key={item.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 py-1.5 text-body-sm sm:grid-cols-[minmax(0,1fr)_auto_6.5rem_6.5rem]"
              >
                <span className="truncate text-fg" title={item.description}>
                  {item.description}
                </span>
                <span className="tabular row-start-2 text-micro text-muted sm:row-start-auto sm:text-body-sm">
                  Venc. {formatDateBR(item.date)}
                  <span className="sm:hidden"> · há {formatDays(item.daysLate)}</span>
                </span>
                <span className="tabular hidden items-center justify-end gap-1.5 text-right text-fg sm:flex"><NegativeMark label="vencido" />há {formatDays(item.daysLate)}</span>
                <span className="tabular col-start-2 row-start-1 text-right font-semibold text-fg sm:col-start-auto sm:row-start-auto">
                  {formatBRL(item.amount)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-body-sm text-muted">Nenhuma mensalidade vencida em aberto.</p>
      )}
      <p className="mt-2 border-t border-border pt-2 text-caption text-muted">
        No período: {c.onTimeCount} no prazo · {c.lateCount} com atraso
        {c.maxDaysLate > 0 ? ` (máx. ${formatDays(c.maxDaysLate)})` : ''}
        {c.rework.last90Days > 0 || c.rework.last12Months > 0 ? ` · Retrabalho: ${c.rework.last90Days} em 90 dias${c.rework.last12Months > c.rework.last90Days ? `, ${c.rework.last12Months} em 12 meses` : ''}` : ''}
        {c.responsibleName || c.phone ? (
          <>
            {' · '}
            {c.responsibleName ? `Responsável: ${c.responsibleName}` : 'Telefone'}
            {c.phone ? ` · ${formatPhone(c.phone)}` : ''}
          </>
        ) : null}
      </p>
    </div>
  );
}
