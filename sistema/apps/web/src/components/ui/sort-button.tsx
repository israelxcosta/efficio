import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';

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
