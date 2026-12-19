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
    // `calm-report`: report text is never coloured (red, amber or green); colour lives on the marks.
    <div className="calm-report flex flex-col gap-5">
      <PageHeader
        title="Relatórios"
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
          onChange={(t) => update({ aba: t === 'overview' ? null : t, meses: null, ref: null, ordem: null })}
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
