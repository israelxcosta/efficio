import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { Select } from './select';

/**
 * Column header with ↑/↓ (Contas a receber, 14/12/2026; Conferência, 19/12/2026): click sorts by the column;
 * again, the other way. `dir` is the direction while this column is the active one (null = not active).
 */
export function SortButton({
  label,
  dir,
  onClick,
  className,
}: {
  label: string;
  dir: 'asc' | 'desc' | null;
  onClick: () => void;
  className?: string;
}) {
  const Icon = !dir ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('inline-flex items-center gap-1 rounded hover:text-fg', dir && 'text-fg', className)}
      aria-label={`Ordenar por ${label.toLowerCase()}`}
    >
      {label}
      <Icon className={cn('size-3 shrink-0', !dir && 'opacity-50')} aria-hidden />
    </button>
  );
}

/**
 * Phones and narrow lists (no column heads): "Ordenar por …" and the direction (the lists of
 * lançamentos, 19/12/2026, like the Conferência). Picking a column starts ascending.
 */
export function SortSelect<F extends string>({
  fields,
  labels,
  field,
  dir,
  onChange,
  className,
}: {
  fields: readonly F[];
  labels: Record<F, string>;
  field: F;
  dir: 'asc' | 'desc';
  onChange: (next: { field: F; dir: 'asc' | 'desc' }) => void;
  className?: string;
}) {
  const asc = dir === 'asc';
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Select size_="sm" aria-label="Ordenar por" value={field} onChange={(e) => onChange({ field: e.target.value as F, dir: 'asc' })} wrapperClassName="min-w-0 flex-1">
        {fields.map((f) => (
          <option key={f} value={f}>
            {`Ordenar por ${labels[f].toLowerCase()}`}
          </option>
        ))}
      </Select>
      <Button
        variant="outline"
        size="toolbar"
        onClick={() => onChange({ field, dir: asc ? 'desc' : 'asc' })}
        aria-label={asc ? 'Crescente; inverter a ordem' : 'Decrescente; inverter a ordem'}
      >
        {asc ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
        {asc ? 'Crescente' : 'Decrescente'}
      </Button>
    </div>
  );
}
