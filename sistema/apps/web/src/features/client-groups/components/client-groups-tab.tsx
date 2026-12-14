import { useState, type ReactNode } from 'react';
import { Boxes, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { ClientGroup } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/misc';
import { SkeletonRows } from '@/components/ui/skeleton';
import { usePermissions } from '@/features/auth/permissions';
import { useTaskOptions } from '@/features/tasks/api';
import { toastError } from '@/lib/notify';
import { pluralize } from '@/lib/utils';
import { useClientGroups, useDeleteClientGroup } from '../api';
import { groupRowText } from '../group-logic';
import { ClientGroupSheet } from './client-group-sheet';

interface ListProps {
  groups: ClientGroup[];
  canManage: boolean;
  /** `deleteRegistry` (as unions and the other registries). */
  canDelete?: boolean;
  onOpen: (g: ClientGroup) => void;
  onDelete: (g: ClientGroup) => void;
}

export function ClientGroupsList({ groups, canManage, canDelete = false, onOpen, onDelete }: ListProps) {
  return (
    <Card className="@container p-1">
      <ul className="divide-y divide-border">
        {groups.map((g) => (
          <li key={g.id} className="group flex items-center gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-surface-muted @lg:px-4">
            <button type="button" onClick={() => onOpen(g)} className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-bg-subtle text-muted [&_svg]:size-[18px]">
                <Boxes />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm font-semibold text-fg">{g.name}</span>
                <span className="mt-0.5 block truncate text-mini text-muted">{groupRowText(g)}</span>
              </span>
            </button>
            {canManage ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted opacity-70 transition-[background-color,color,opacity] hover:bg-bg-subtle hover:text-fg group-hover:opacity-100 pointer-coarse:opacity-100"
                    aria-label={`Ações de ${g.name}`}
                  >
                    <Ellipsis className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem icon={<Pencil />} onSelect={() => onOpen(g)}>
                    Editar
                  </DropdownMenuItem>
                  {canDelete ? (
                    <DropdownMenuItem icon={<Trash2 />} tone="danger" onSelect={() => onDelete(g)}>
                      Excluir
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

type SheetState = { open: boolean; group: ClientGroup | null };

/** Header of the Cadastros page on this tab: count and "Novo grupo". */
export function useClientGroupsHeader(enabled: boolean, onNew: () => void): { description: ReactNode; action: ReactNode } {
  const groups = useClientGroups({ enabled });
  const { canManage } = usePermissions();
  return {
    description: groups.data ? pluralize(groups.data.data.length, 'grupo', 'grupos') : undefined,
    action: canManage ? (
      <Button onClick={onNew}>
        <Plus /> Novo grupo
      </Button>
    ) : null,
  };
}

/** Cadastros › Grupos de empresas (owner, 14/12/2026). */
export function ClientGroupsTab({ sheet, setSheet }: { sheet: SheetState; setSheet: (s: SheetState) => void }) {
  const groups = useClientGroups();
  const options = useTaskOptions();
  const { canManage, can } = usePermissions();
  const canDelete = canManage && can('deleteRegistry');
  const remove = useDeleteClientGroup();
  const [deleting, setDeleting] = useState<ClientGroup | null>(null);

  let body: ReactNode;
  if (groups.isError) body = <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />;
  else if (!groups.data) body = <SkeletonRows rows={4} />;
  else if (groups.data.data.length === 0)
    body = (
      <EmptyState
        icon={<Boxes />}
        title="Nenhum grupo"
        action={
          canManage ? (
            <Button onClick={() => setSheet({ open: true, group: null })}>
              <Plus /> Novo grupo
            </Button>
          ) : undefined
        }
      />
    );
  else body = <ClientGroupsList groups={groups.data.data} canManage={canManage} canDelete={canDelete} onOpen={(g) => setSheet({ open: true, group: g })} onDelete={setDeleting} />;

  return (
    <>
      {body}
      <ClientGroupSheet
        open={sheet.open}
        onOpenChange={(open) => setSheet({ ...sheet, open })}
        group={sheet.group}
        clients={options.data?.clients ?? []}
        canManage={canManage}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Excluir o grupo ${deleting?.name ?? ''}?`}
        confirmLabel="Excluir"
        loading={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => {
              toast.success('Grupo excluído');
              setDeleting(null);
            },
            onError: (error) => {
              toastError(error);
              setDeleting(null);
            },
          })
        }
      />
    </>
  );
}
