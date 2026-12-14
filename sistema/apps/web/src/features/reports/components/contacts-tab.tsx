import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TriangleAlert, Users } from 'lucide-react';
import { Link } from 'react-router';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { formatBRL, type Granularity } from '@effinance/shared';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState, Money } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { axisProps, CHART_COLORS, moneyAxisFormatter, MoneyTooltip } from '@/components/charts/chart-utils';
import { chartMotion } from '@/components/charts/chart-motion';
import { cn, initials } from '@/lib/utils';
import { useContactReport } from '../api';
import { GRANULARITY_OPTIONS } from './categories-tab';

/** Totals and evolution by contact. */
export function ContactsTab({ from, to }: { from: string; to: string }) {
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [status, setStatus] = useState<'all' | 'paid'>('all');
  const [selected, setSelected] = useState<string | null>(null);
  // Contatos escolhidos no filtro (14/12/2026); vazio = todos.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const report = useContactReport({ from, to, granularity, status });
  const r = report.data;

  // Entries without a contact are a registration gap to fix, not a contact: they stay out of the ranking.
  const all = useMemo(() => [...(r?.items ?? [])].sort((a, b) => b.income + b.expense - (a.income + a.expense)), [r]);
  const everyone = useMemo(() => all.filter((i) => i.contactId), [all]);
  const items = useMemo(() => (picked.size ? everyone.filter((i) => picked.has(i.contactId!)) : everyone), [everyone, picked]);
  const incomeRank = useMemo(() => items.filter((i) => i.income > 0).sort((a, b) => b.income - a.income), [items]);
  const expenseRank = useMemo(() => items.filter((i) => i.expense > 0).sort((a, b) => b.expense - a.expense), [items]);
  const unassigned = all.find((i) => !i.contactId);
  const current = items.find((i) => i.contactId === selected) ?? items[0];

  const evolution = r && current ? r.periods.map((p, pi) => ({ label: p.label, receita: current.incomeValues[pi] ?? 0, despesa: current.expenseValues[pi] ?? 0 })) : [];

  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl ariaLabel="Agrupar por" value={granularity} onChange={setGranularity} options={GRANULARITY_OPTIONS} />
          <ContactPicker options={everyone.map((i) => ({ id: i.contactId!, name: i.name }))} picked={picked} onChange={setPicked} />
        </div>
        <SegmentedControl
          ariaLabel="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Realizado + previsto' },
            { value: 'paid', label: 'Somente realizado' },
          ]}
        />
      </Card>

      {report.isPending ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : items.length === 0 ? (
        <Card className="p-5">
          <EmptyState icon={<Users />} title="Nenhum lançamento com contato no período" description="Vincule contatos às contas a pagar e a receber para ver totais e evolução por pessoa ou empresa." />
        </Card>
      ) : (
        <>
          {unassigned ? (
            <p className="flex items-start gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-body-sm text-fg">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span>
                {unassigned.count === 1 ? '1 lançamento' : `${unassigned.count} lançamentos`} sem contato no período ({formatBRL(unassigned.income + unassigned.expense)}) ficaram fora do
                ranking.{' '}
                <Link to="/extrato" className="font-medium text-brand-text hover:underline">
                  Vincule o cliente ou fornecedor
                </Link>
              </span>
            </p>
          ) : null}
          <div className="grid gap-4 lg:grid-cols-2">
            <RankCard title="Receitas por contato" kind="income" rows={incomeRank} current={current?.contactId ?? null} onSelect={setSelected} />
            <RankCard title="Despesas por contato" kind="expense" rows={expenseRank} current={current?.contactId ?? null} onSelect={setSelected} />
          </div>
          <Card className="p-5">
            <CardHeader title={current ? `Evolução de ${current.name}` : 'Evolução'} info="Clique num contato para ver a evolução." />
            <div className="mt-4 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={evolution} margin={{ left: -4, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} stroke="var(--app-chart-grid)" strokeDasharray="4 4" />
                  <XAxis dataKey="label" {...axisProps} />
                  <YAxis {...axisProps} tickFormatter={moneyAxisFormatter} width={56} />
                  <Tooltip content={<MoneyTooltip names={{ receita: 'Receitas', despesa: 'Despesas' }} />} />
                  <Legend formatter={(v) => (v === 'receita' ? 'Receitas' : 'Despesas')} iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                  <Line type="linear" dataKey="receita" stroke={CHART_COLORS.income} strokeWidth={2} dot={false} {...chartMotion()} />
                  <Line type="linear" dataKey="despesa" stroke={CHART_COLORS.expenseStrong} strokeWidth={2} dot={false} {...chartMotion()} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

type Item = { contactId: string | null; name: string; income: number; expense: number };

/** Receitas or despesas by contact (14/12/2026: separate cards): the top 10 in a chart and the full list. */
function RankCard({ title, kind, rows, current, onSelect }: { title: string; kind: 'income' | 'expense'; rows: Item[]; current: string | null; onSelect: (id: string) => void }) {
  const value = (i: Item) => (kind === 'income' ? i.income : i.expense);
  const total = rows.reduce((s, i) => s + value(i), 0);
  const top = rows.slice(0, 10).map((i) => ({ name: i.name.length > 22 ? `${i.name.slice(0, 21)}…` : i.name, valor: value(i) }));
  return (
    <Card className="flex flex-col p-5">
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <p className="mt-4 text-body-sm text-muted">Nenhum lançamento no período</p>
      ) : (
        <>
          <div className="mt-4" style={{ height: Math.max(160, top.length * 32) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={top} layout="vertical" margin={{ left: 8, right: 12 }}>
                <CartesianGrid horizontal={false} stroke="var(--app-chart-grid)" strokeDasharray="4 4" />
                <XAxis type="number" {...axisProps} tickFormatter={moneyAxisFormatter} />
                <YAxis type="category" dataKey="name" {...axisProps} width={140} />
                <Tooltip cursor={{ fill: 'var(--app-bg-subtle)' }} content={<MoneyTooltip names={{ valor: kind === 'income' ? 'Receitas' : 'Despesas' }} hideZero />} />
                <Bar dataKey="valor" name="valor" fill={kind === 'income' ? CHART_COLORS.income : CHART_COLORS.expense} radius={[0, 3, 3, 0]} maxBarSize={14} {...chartMotion()} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="scrollbar-thin mt-4 max-h-72 divide-y divide-border overflow-y-auto border-t border-border">
            {rows.map((i) => (
              <li key={i.contactId}>
                <button
                  type="button"
                  onClick={() => onSelect(i.contactId!)}
                  className={cn('flex w-full items-center gap-3 px-1 py-2 text-left text-body-sm hover:bg-surface-muted', current === i.contactId && 'bg-bg-subtle')}
                >
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{i.name}</span>
                  <span className="tabular text-mini text-muted">{total ? `${Math.round((value(i) / total) * 100)}%` : ''}</span>
                  <span className="tabular w-28 text-right font-semibold text-fg">{formatBRL(value(i))}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 flex justify-between border-t border-border pt-2 text-body-sm font-semibold text-fg">
            <span>Total</span>
            <span className="tabular">{formatBRL(total)}</span>
          </p>
        </>
      )}
    </Card>
  );
}

/** Choose which contacts the report shows (14/12/2026); none chosen = all. */
function ContactPicker({ options, picked, onChange }: { options: { id: string; name: string }[]; picked: Set<string>; onChange: (next: Set<string>) => void }) {
  const [query, setQuery] = useState('');
  const shown = options.filter((o) => o.name.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="outline" size="sm">
          <Users /> {picked.size ? `${picked.size} ${picked.size === 1 ? 'contato' : 'contatos'}` : 'Todos os contatos'}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-80 rounded-lg border border-border bg-surface p-2 shadow-lg">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar contato" autoFocus />
          <ul className="scrollbar-thin mt-2 max-h-72 overflow-y-auto">
            {shown.map((o) => (
              <li key={o.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-body-sm hover:bg-bg-subtle">
                  <Checkbox checked={picked.has(o.id)} onCheckedChange={() => toggle(o.id)} />
                  <span className="truncate">{o.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {picked.size ? (
            <Button variant="ghost" size="sm" className="mt-1 w-full" onClick={() => onChange(new Set())}>
              Limpar seleção
            </Button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
