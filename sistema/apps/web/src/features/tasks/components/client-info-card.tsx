import { useEffect, useRef, useState, type ReactElement, type SyntheticEvent } from 'react';
import { HoverCard } from 'radix-ui';
import { Check, Copy } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { copyDigits, copyText } from '@/lib/clipboard';
import { hoverCardMotion } from '@/lib/motion';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useTaskClientSummary } from '../api';
import { clientInfoLines, type ClientInfoSeed } from '../client-info';

// Balloon over the client name in the monthly audit: the razão social and the basic registry data, each
// copied with a click. Opens after a short pause over the name (or keyboard focus on its row), stays while
// the pointer moves into it and closes when the pointer leaves both. The summary loads on the first open
// (one request per client, cached).

const OPEN_DELAY = 300;
const CLOSE_DELAY = 150;
const COPIED_MS = 1400;

/** The balloon lives inside a row that toggles or opens a task on click: its events stay in it. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/** Whether the element got focus from the keyboard (jsdom does not know `:focus-visible`). */
export function isKeyboardFocus(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

export interface ClientInfoCardProps {
  client: ClientInfoSeed & { id: string };
  /** The name (or the button with it): the hover target. */
  children: ReactElement;
  /** The row with the name has keyboard focus: opens after the same pause. */
  focusOpen?: boolean;
}

export function ClientInfoCard({ client, children, focusOpen = false }: ClientInfoCardProps) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focusOpen) {
      setFocused(false);
      return;
    }
    const t = window.setTimeout(() => setFocused(true), OPEN_DELAY);
    return () => window.clearTimeout(t);
  }, [focusOpen]);
  const open = hover || focused;

  return (
    <HoverCard.Root open={open} onOpenChange={setHover} openDelay={OPEN_DELAY} closeDelay={CLOSE_DELAY}>
      <HoverCard.Trigger asChild>{children}</HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onClick={stop}
          onPointerDown={stop}
          onMouseDown={stop}
          onKeyDown={stop}
          className={cn('z-50 w-[260px] rounded-lg border border-border bg-surface p-1 shadow-lg', hoverCardMotion)}
        >
          <ClientInfoBody client={client} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/** Content of the balloon (mounted only while open: the summary request starts here). */
export function ClientInfoBody({ client }: { client: ClientInfoSeed & { id: string } }) {
  const summary = useTaskClientSummary(client.id, true);
  const lines = clientInfoLines(client, summary.data ?? null);
  const [copied, setCopied] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(key: string, label: string, value: string, numeric = false) {
    if (!(await (numeric ? copyDigits(value) : copyText(value)))) {
      toastError('Não foi possível copiar.');
      return;
    }
    setCopied(key);
    setAnnounce(`${label} copiado`);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
  }

  const legalName = summary.data?.legalName ?? client.legalName;
  return (
    <div className="text-left">
      <CopyLine
        label="Razão social"
        value={legalName}
        copied={copied === 'name'}
        onCopy={() => void copy('name', 'Razão social', legalName)}
        className="pb-1.5"
        valueClassName="line-clamp-2 text-caption font-semibold text-fg"
        hideLabel
      />
      <div className="mx-2 mb-1 border-t border-border" />
      <ul aria-busy={summary.isPending}>
        {lines.map((line) => (
          <li key={line.key}>
            <CopyLine
              label={line.label}
              value={line.value}
              copied={copied === line.key}
              onCopy={line.copy ? () => void copy(line.key, line.label, line.copy!, line.numeric) : undefined}
            />
          </li>
        ))}
        {summary.isPending
          ? [0, 1, 2].map((i) => (
              <li key={i} className="flex h-7 items-center justify-between gap-3 px-2">
                <Skeleton className="h-2.5 w-20" />
                <Skeleton className="h-2.5 w-16" />
              </li>
            ))
          : null}
      </ul>
      {summary.isError ? <p className="px-2 py-1 text-mini text-danger">Não foi possível carregar os dados.</p> : null}
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}

interface CopyLineProps {
  label: string;
  value: string;
  copied: boolean;
  /** Absent: nothing to copy (an empty field). */
  onCopy?: () => void;
  hideLabel?: boolean;
  className?: string;
  valueClassName?: string;
}

function CopyLine({ label, value, copied, onCopy, hideLabel, className, valueClassName }: CopyLineProps) {
  const content = (
    <>
      {hideLabel ? null : <span className="min-w-0 truncate text-mini text-muted">{label}</span>}
      <span
        className={cn(
          'text-mini text-fg tabular',
          hideLabel ? 'min-w-0 flex-1 text-left' : 'ml-auto shrink-0 text-right whitespace-nowrap',
          valueClassName,
          !onCopy && 'text-subtle',
        )}
      >
        {value}
      </span>
      {onCopy ? (
        <span className="flex w-3.5 shrink-0 justify-end self-center" aria-hidden>
          {copied ? (
            <Check className="size-3.5 text-success" />
          ) : (
            <Copy className="size-3.5 text-subtle opacity-0 transition-opacity group-hover/line:opacity-100 group-focus-visible/line:opacity-100" />
          )}
        </span>
      ) : (
        <span className="w-3.5 shrink-0" aria-hidden />
      )}
    </>
  );
  const base = cn('flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1', className);
  if (!onCopy) return <div className={base}>{content}</div>;
  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={copied ? `${label} copiado` : `Copiar ${label}: ${value}`}
      className={cn(base, 'group/line text-left hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
    >
      {content}
    </button>
  );
}
