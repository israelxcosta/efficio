import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AlarmClock, GitCompareArrows, HandCoins, LayoutDashboard, ListChecks, Tags, TrendingUp, Users, Waves } from 'lucide-react';
import { PageHeader } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { CashflowTab } from '../components/cashflow-tab';
import { CategoriesTab } from '../components/categories-tab';
import { ComparisonTab } from '../components/comparison-tab';
import { ClientTotalsTab } from '../components/client-totals-tab';
import { ContactsTab } from '../components/contacts-tab';
import { DelinquencyTab } from '../components/delinquency-tab';
import { ReportMonthsControl } from '../components/report-months';
import { EvolutionTab } from '../evolution/evolution-tab';
import { OverviewTab } from '../components/overview-tab';
import { ReceiptsTab } from '../receipts/receipts-tab';
import { useActiveMonth } from '@/lib/active-month';
import { PeriodFilter, presetRange, type ReportPeriod } from '../components/period-filter';

type Tab = 'overview' | 'evolucao' | 'categories' | 'contacts' | 'conferencia' | 'comparison' | 'cashflow' | 'recebimentos' | 'inadimplencia';

/**
 * Each report keeps its own period while the app is open. "Mês" follows the active month and
 * moving it moves the active month everywhere; multi-month choices stay local. Reports about a
 * trend (categories, contacts, cash flow) open on the last 12 months: one month is a single bar.
 */
const savedPeriods = new Map<Tab, ReportPeriod>();
const DEFAULT_PERIOD: Partial<Record<Tab, ReportPeriod>> = {
  categories: { preset: 'last-12' },
  contacts: { preset: 'last-12' },
  cashflow: { preset: 'last-12' },
};

/** What each report counts, in the office's words (competência vs caixa). */
const DESCRIPTIONS: Record<Tab, string> = {
  overview: 'Receitas, despesas e resultado do período pelo regime de competência (data de vencimento).',
  evolucao: 'Clientes, honorário mensal e faturamento mês a mês, comparados ao mês anterior.',
  categories: 'Despesas e receitas por categoria, mês a mês, pelo regime de competência.',
  contacts: 'Movimentação por cliente e fornecedor, pelo regime de competência.',
  conferencia: 'Total lançado a receber de cada cliente no período, pelo vencimento: honorários, empregados e demais lançamentos.',
  comparison: 'Dois períodos lado a lado, pelo regime de competência.',
  cashflow: 'Dinheiro que entrou e saiu das contas (regime de caixa), com o previsto adiante.',
  recebimentos: 'Dinheiro que entrou, pela data do recebimento, por forma de recebimento, conta e dia: para conferir com o extrato bancário.',
  inadimplencia: 'Recebimentos em atraso, juros e multas cobrados e o risco de cada cliente.',
};

export default function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('aba') as Tab) || 'overview';
  const [activeMonth, setActiveMonth] = useActiveMonth();
  const [periods, setPeriods] = useState(() => new Map(savedPeriods));
  const period = periods.get(tab) ?? DEFAULT_PERIOD[tab] ?? { preset: 'month' };
  const range = presetRange(period, activeMonth);

  function setPeriod(next: ReportPeriod) {
    savedPeriods.set(tab, next);
    setPeriods(new Map(savedPeriods));
  }

  function update(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Relatórios"
        info={DESCRIPTIONS[tab]}
        actions={
          tab === 'inadimplencia' ? (
            <ReportMonthsControl ariaLabel="Período do relatório de inadimplência" />
          ) : tab === 'evolucao' ? (
            <ReportMonthsControl ariaLabel="Janela da evolução" />
          ) : tab !== 'comparison' ? (
            <PeriodFilter value={period} activeMonth={activeMonth} onChange={setPeriod} onMonthChange={setActiveMonth} />
          ) : null
        }
      />

      <div className="-mx-1 overflow-x-auto px-1 pb-1">
        <SegmentedControl
          ariaLabel="Relatório"
          value={tab}
          onChange={(t) => update({ aba: t === 'overview' ? null : t, meses: null, ref: null })}
          options={[
            { value: 'overview', label: 'Visão geral', icon: <LayoutDashboard /> },
            { value: 'evolucao', label: 'Evolução', icon: <TrendingUp /> },
            { value: 'categories', label: 'Categorias', icon: <Tags /> },
            { value: 'contacts', label: 'Contatos', icon: <Users /> },
            { value: 'conferencia', label: 'Conferência', icon: <ListChecks /> },
            { value: 'comparison', label: 'Comparação', icon: <GitCompareArrows /> },
            { value: 'cashflow', label: 'Fluxo de caixa', icon: <Waves /> },
            { value: 'recebimentos', label: 'Recebimentos', icon: <HandCoins /> },
            { value: 'inadimplencia', label: 'Inadimplência', icon: <AlarmClock /> },
          ]}
        />
      </div>

      {tab === 'overview' ? <OverviewTab from={range.from} to={range.to} /> : null}
      {tab === 'evolucao' ? <EvolutionTab /> : null}
      {tab === 'categories' ? <CategoriesTab from={range.from} to={range.to} /> : null}
      {tab === 'contacts' ? <ContactsTab from={range.from} to={range.to} /> : null}
      {tab === 'conferencia' ? <ClientTotalsTab from={range.from} to={range.to} /> : null}
      {tab === 'comparison' ? <ComparisonTab /> : null}
      {tab === 'cashflow' ? <CashflowTab from={range.from} to={range.to} /> : null}
      {tab === 'recebimentos' ? <ReceiptsTab from={range.from} to={range.to} /> : null}
      {tab === 'inadimplencia' ? <DelinquencyTab /> : null}
    </div>
  );
}
