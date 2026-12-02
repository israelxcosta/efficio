// Calendar of the date fields: the browser's own picker is square and cannot be styled, so every
// `<Input type="date">` keeps the native field (typing dd/mm/aaaa, form libraries, min/max) and opens
// this rounded calendar from its own button instead (owner, 02/12/2026).

import { forwardRef, useCallback, useMemo, useRef, useState, type InputHTMLAttributes, type Ref } from 'react';
import { Popover } from 'radix-ui';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { todayISO } from '@effinance/shared';
import { cn } from '@/lib/utils';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WEEKDAYS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** The 42 days (6 weeks, Sunday first) shown for a month (`m` 0-based). */
export function monthGrid(y: number, m: number): { date: string; day: number; inMonth: boolean }[] {
  const first = new Date(Date.UTC(y, m, 1));
  const start = new Date(Date.UTC(y, m, 1 - first.getUTCDay()));
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getTime() + i * 86_400_000);
    return { date: iso(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), day: d.getUTCDate(), inMonth: d.getUTCMonth() === m };
  });
}

interface CalendarProps {
  value: string;
  min?: string;
  max?: string;
  onSelect: (date: string) => void;
}

export function Calendar({ value, min, max, onSelect }: CalendarProps) {
  const today = todayISO();
  const start = ISO.test(value) ? value : today;
  const [view, setView] = useState({ y: Number(start.slice(0, 4)), m: Number(start.slice(5, 7)) - 1 });
  const days = useMemo(() => monthGrid(view.y, view.m), [view]);
  const shift = (delta: number) =>
    setView((v) => {
      const t = v.m + delta;
      return { y: v.y + Math.floor(t / 12), m: ((t % 12) + 12) % 12 };
    });
  const outOfRange = (d: string) => (min && ISO.test(min) && d < min) || (max && ISO.test(max) && d > max);

  return (
    <div className="w-[284px] p-3">
      <div className="flex items-center justify-between px-1 pb-2">
        <span className="text-body-sm font-semibold text-fg">
          {MONTHS[view.m]} de {view.y}
        </span>
        <div className="flex items-center gap-0.5">
          <button type="button" aria-label="Mês anterior" onClick={() => shift(-1)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-fg">
            <ChevronLeft className="size-4" />
          </button>
          <button type="button" aria-label="Próximo mês" onClick={() => shift(1)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-fg">
            <ChevronRight className="size-4" />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-mini font-semibold text-subtle">
        {WEEKDAYS.map((w, i) => (
          <span key={i} className="py-1.5">
            {w}
          </span>
        ))}
      </div>
      <div role="grid" className="grid grid-cols-7 gap-0.5">
        {days.map((d) => {
          const selected = d.date === value;
          const isToday = d.date === today;
          const disabled = Boolean(outOfRange(d.date));
          return (
            <button
              key={d.date}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              aria-label={`${d.day} de ${MONTHS[Number(d.date.slice(5, 7)) - 1]} de ${d.date.slice(0, 4)}`}
              onClick={() => onSelect(d.date)}
              className={cn(
                'tabular grid h-9 place-items-center rounded-full text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-30',
                d.inMonth ? 'text-fg' : 'text-subtle/70',
                selected ? 'bg-primary font-semibold text-primary-fg' : 'hover:bg-surface-muted',
                isToday && !selected && 'font-semibold text-brand-text ring-1 ring-brand-500/40 ring-inset',
              )}
            >
              {d.day}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-border px-1 pt-2">
        <button type="button" onClick={() => onSelect('')} className="rounded-md px-2 py-1 text-caption font-semibold text-muted hover:bg-surface-muted hover:text-fg">
          Limpar
        </button>
        <button
          type="button"
          disabled={Boolean(outOfRange(today))}
          onClick={() => onSelect(today)}
          className="rounded-md px-2 py-1 text-caption font-semibold text-brand-text hover:bg-surface-muted disabled:opacity-40"
        >
          Hoje
        </button>
      </div>
    </div>
  );
}

/** Sets the value of a native input as if typed: React's onChange and form libraries see it. */
function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function assignRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T }).current = value;
}

/** Width/layout classes go to the wrapper (the button sits inside it); the rest styles the input. */
const LAYOUT = /^(?:[a-z]+:)*(?:w-|min-w-|max-w-|flex-|shrink|grow|basis-|self-|col-|row-|justify-self-)/;

export const DateInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { inputClassName: string }>(function DateInput(
  { className, inputClassName, disabled, readOnly, min, max, ...props },
  ref,
) {
  const inner = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const setRef = useCallback(
    (el: HTMLInputElement | null) => {
      inner.current = el;
      assignRef(ref, el);
    },
    [ref],
  );
  const classes = (className ?? '').split(/\s+/).filter(Boolean);
  const layout = classes.filter((c) => LAYOUT.test(c));
  const rest = classes.filter((c) => !LAYOUT.test(c));
  const locked = Boolean(disabled || readOnly);

  return (
    <div className={cn('relative', layout.length ? layout : 'w-full')}>
      <input
        ref={setRef}
        type="date"
        disabled={disabled}
        readOnly={readOnly}
        min={min}
        max={max}
        className={cn(inputClassName, 'w-full pr-10 [&::-webkit-calendar-picker-indicator]:hidden', rest)}
        {...props}
      />
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (next) setCurrent(inner.current?.value ?? '');
          setOpen(next);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            disabled={locked}
            aria-label="Abrir calendário"
            className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-md text-subtle transition-colors hover:bg-surface-muted hover:text-fg disabled:pointer-events-none disabled:opacity-50"
          >
            <CalendarDays className="size-4" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={6}
            collisionPadding={12}
            className="z-[70] rounded-xl border border-border bg-surface shadow-lg data-[state=open]:animate-fade-in"
          >
            <Calendar
              value={current}
              min={typeof min === 'string' ? min : undefined}
              max={typeof max === 'string' ? max : undefined}
              onSelect={(date) => {
                if (inner.current) setNativeValue(inner.current, date);
                setOpen(false);
                inner.current?.focus();
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
});
