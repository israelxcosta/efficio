import type { ComponentProps, ReactNode } from 'react';
import { ContextMenu as CM } from 'radix-ui';
import { cn } from '@/lib/utils';
import { menuMotion } from '@/lib/motion';

/** Right-click menu with the same look as the dropdown menus. */
export const ContextMenu = CM.Root;
export const ContextMenuTrigger = CM.Trigger;

export function ContextMenuContent({ className, ...props }: ComponentProps<typeof CM.Content>) {
  return (
    <CM.Portal>
      <CM.Content className={cn('z-50 min-w-[200px] overflow-hidden rounded-lg border border-border bg-surface p-1.5 shadow-lg', menuMotion, className)} {...props} />
    </CM.Portal>
  );
}

export function ContextMenuItem({ className, icon, children, ...props }: ComponentProps<typeof CM.Item> & { icon?: ReactNode }) {
  return (
    <CM.Item
      className={cn(
        'flex cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 py-2 text-body-sm font-medium text-fg outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-bg-subtle [&_svg]:size-4',
        className,
      )}
      {...props}
    >
      {icon}
      {children}
    </CM.Item>
  );
}
