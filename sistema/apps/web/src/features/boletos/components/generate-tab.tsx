import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Barcode, ChevronDown, Eye, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatBRL, formatDateBR, todayISO, type BoletoPreview } from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/misc';
import { SearchSelect } from '@/components/ui/search-select';
import { SkeletonRows } from '@/components/ui/skeleton';
import { WriteGate } from '@/features/auth/permissions';
import { toastError } from '@/lib/notify';
import { cn, pluralize } from '@/lib/utils';
import { fetchClientOptions, useBoletoPreview, useGenerateRemessa, type PreviewParams } from '../api';
import { isSelectable, nextMonthPeriod, PROBLEM_LABELS, selectionTotals } from '../logic';

interface PreviewTableProps {
  items: BoletoPreview[];
  selected: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onToggleAll: () => void;
  onExpand: (key: string) => void;
}

/** The groups (client + due date) of the preview. A group with a problem is shown, but cannot be marked. */
export function PreviewTable({ items, selected, expanded, onToggle, onToggleAll, onExpand }: PreviewTableProps) {
  const selectable = items.filter(isSelectable);
  const marked = selectable.filter((i) => selected.has(i.key)).length;
  const all: boolean | 'indeterminate' = marked === 0 ? false : marked === selectable.length ? true : 'indeterminate';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-border text-left text-mini font-semibold text-muted">
            <th className="w-10 py-2.5 pl-4">
              <Checkbox checked={all} onCheckedChange={onToggleAll} disabled={selectable.length === 0} aria-label="Marcar todos" />
            </th>
            <th className="px-3 py-2.5">Cliente</th>
            <th className="px-3 py-2.5">Vencimento</th>
            <th className="px-3 py-2.5">Itens</th>
            <th className="px-3 py-2.5 text-right">Desconto</th>
            <th className="py-2.5 pr-4 pl-3 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const open = expanded.has(item.key);
            return (
              <PreviewRow key={item.key} item={item} checked={selected.has(item.key)} open={open} onToggle={onToggle} onExpand={onExpand} />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PreviewRow({ item, checked, open, onToggle, onExpand }: { item: BoletoPreview; checked: boolean; open: boolean; onToggle: (key: string) => void; onExpand: (key: string) => void }) {
  const blocked = !isSelectable(item);
  return (
    <>
      <tr className={cn('border-b border-border/60 align-top', blocked && 'bg-bg-subtle/50')}>
        <td className="py-3 pl-4">
          {blocked ? null : <Checkbox checked={checked} onCheckedChange={() => onToggle(item.key)} aria-label={`Marcar ${item.client.name} (${formatDateBR(item.dueDate)})`} />}
        </td>
        <td className="px-3 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('font-medium', blocked ? 'text-muted' : 'text-fg')}>{item.client.name}</span>
            {item.problems.map((p) => (
              <Badge key={p} tone="danger">
                {PROBLEM_LABELS[p]}
              </Badge>
            ))}
          </div>
        </td>
        <td className="tabular px-3 py-3 whitespace-nowrap">{formatDateBR(item.dueDate)}</td>
        <td className="px-3 py-3">
          <button
            type="button"
            onClick={() => onExpand(item.key)}
            aria-expanded={open}
            aria-label={`Itens de ${item.client.name}`}
            className="inline-flex items-center gap-1 rounded-md text-brand-text outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-brand-500/25"
          >
            {pluralize(item.lines.length, 'item', 'itens')}
            <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
          </button>
        </td>
        <td className="tabular px-3 py-3 text-right">{item.discount > 0 ? formatBRL(item.discount) : '—'}</td>
        <td className="tabular py-3 pr-4 pl-3 text-right font-semibold text-fg">{formatBRL(item.amount)}</td>
      </tr>
      {open ? (
        <tr className="border-b border-border/60 bg-bg-subtle/40">
          <td />
          <td colSpan={5} className="px-3 py-2.5">
            <ul className="flex flex-col gap-1">
              {item.lines.map((l) => (
                <li key={l.transactionId} className="flex items-center justify-between gap-4 text-caption text-muted">
                  <span>{l.description}</span>
                  <span className="tabular">{formatBRL(l.amount)}</span>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Companies picker: several, with search while typing; "none" means every client. */
function ClientsPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(t);
  }, [term]);
  const found = useQuery({ queryKey: ['boletos', 'clients', debounced], queryFn: () => fetchClientOptions(debounced), placeholderData: keepPreviousData });
  // The chips keep the names of what was picked, whatever the search shows next.
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const options = useMemo(
    () => (found.data ?? []).filter((c) => !value.includes(c.id)).map((c) => ({ value: c.id, label: c.name, hint: c.tradeName || undefined })),
    [found.data, value],
  );
  function pick(id: string) {
    if (!id) return;
    const c = found.data?.find((x) => x.id === id);
    if (c) setNames((m) => new Map(m).set(id, c.name)); // razão social, as in every internal use
    onChange([...value, id]);
  }
  return (
    <div className="flex flex-col gap-2">
      <SearchSelect value="" onChange={pick} onSearchChange={setTerm} options={options} placeholder="Todas as empresas" searchPlaceholder="Buscar empresa" emptyText="Nenhuma empresa" aria-label="Empresas" />
      {value.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <li key={id}>
              <Badge tone="brand" size="md" className="gap-1.5 pr-1">
                {names.get(id) ?? 'Empresa'}
                <button type="button" onClick={() => onChange(value.filter((v) => v !== id))} aria-label={`Remover ${names.get(id) ?? 'empresa'}`} className="rounded-full p-0.5 outline-none hover:bg-brand-200/70 focus-visible:ring-2 focus-visible:ring-brand-500/40">
                  <X aria-hidden />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Boletos › Gerar: the period and companies, the preview and the remessa of what is marked. */
export function GenerateTab() {
  const initial = useMemo(() => nextMonthPeriod(todayISO()), []);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [clientIds, setClientIds] = useState<string[]>([]);
  const [params, setParams] = useState<PreviewParams | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const preview = useBoletoPreview(params);
  const generate = useGenerateRemessa();
  const items = preview.data?.items ?? [];
  const totals = selectionTotals(items, selected);

  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  function show() {
    setParams({ from, to, clientIds });
    setSelected(new Set());
    setExpanded(new Set());
  }

  function toggleAll() {
    const selectable = items.filter(isSelectable);
    setSelected(selectable.every((i) => selected.has(i.key)) ? new Set() : new Set(selectable.map((i) => i.key)));
  }

  async function onGenerate() {
    if (!params) return;
    try {
      const result = await generate.mutateAsync({ ...params, keys: [...selected] });
      toast.success(`${result.name}: ${pluralize(result.boletos, 'boleto', 'boletos')}, ${formatBRL(result.total)}`);
      setSelected(new Set());
      await preview.refetch();
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-[10rem_10rem_1fr_auto] md:items-end">
          <Field label="De">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Até">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Empresas">
            <ClientsPicker value={clientIds} onChange={setClientIds} />
          </Field>
          <Button onClick={show} disabled={!from || !to} loading={preview.isFetching} className="md:mb-0">
            <Eye /> Ver prévia
          </Button>
        </div>
      </Card>

      {params === null ? null : preview.isPending ? (
        <Card>
          <SkeletonRows rows={5} className="p-4" />
        </Card>
      ) : preview.isError ? (
        <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
      ) : items.length === 0 ? (
        <>
          <EmptyState icon={<Barcode />} title="Nenhum recebimento em aberto" />
          {/* A remessa with no new boleto still carries the pending baixas: the API answers 422 when there is nothing at all. */}
          <div className="flex justify-end">
            <WriteGate scope="finance">
              <Button onClick={onGenerate} loading={generate.isPending}>
                <Barcode /> Gerar remessa
              </Button>
            </WriteGate>
          </div>
        </>
      ) : (
        <Card className="overflow-hidden">
          <PreviewTable
            items={items}
            selected={selected}
            expanded={expanded}
            onToggle={(key) => setSelected((s) => flip(s, key))}
            onToggleAll={toggleAll}
            onExpand={(key) => setExpanded((s) => flip(s, key))}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4">
            <p className="text-body-sm text-muted">
              <span className="tabular font-semibold text-fg">{totals.count}</span> {totals.count === 1 ? 'marcado' : 'marcados'} ·{' '}
              <span className="tabular font-semibold text-fg">{formatBRL(totals.total)}</span>
            </p>
            <WriteGate scope="finance">
              <Button onClick={onGenerate} loading={generate.isPending}>
                <Barcode /> Gerar remessa
              </Button>
            </WriteGate>
          </div>
        </Card>
      )}
    </div>
  );
}
