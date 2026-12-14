import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { TAX_REGIME_LABELS, type ClientGroup, type TaskClientOption } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { ApiRequestError } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { useSaveClientGroup } from '../api';
import { clientGroupPayload } from '../group-logic';

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: ClientGroup | null;
  clients: TaskClientOption[];
  canManage: boolean;
}

/** New or existing group: name and its companies (active clients, searchable). */
export function ClientGroupSheet({ open, onOpenChange, group, clients, canManage }: Props) {
  const [name, setName] = useState('');
  const [clientIds, setClientIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const save = useSaveClientGroup();

  useEffect(() => {
    if (!open) return;
    setName(group?.name ?? '');
    setClientIds(group?.clientIds ?? []);
    setSearch('');
    setNameError(null);
  }, [open, group]);

  const active = clients
    .filter((c) => c.status === 'active' || clientIds.includes(c.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const visible = active.filter((c) => !search || normalize(c.name).includes(normalize(search)) || normalize(c.legalName).includes(normalize(search)));
  const toggle = (id: string, on: boolean) => setClientIds((list) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id)));

  const submit = () => {
    const payload = clientGroupPayload({ name, clientIds });
    if (!payload.name) {
      setNameError('Informe o nome do grupo');
      return;
    }
    save.mutate(
      { id: group?.id, input: payload },
      {
        onSuccess: () => {
          toast.success(group ? 'Grupo salvo' : 'Grupo criado');
          onOpenChange(false);
        },
        onError: (error) => {
          if (error instanceof ApiRequestError && error.status === 409) setNameError(error.message);
          else toastError(error);
        },
      },
    );
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={group ? group.name : 'Novo grupo'}
      footer={
        canManage ? (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button onClick={submit} loading={save.isPending}>
              Salvar
            </Button>
          </>
        ) : null
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Nome" error={nameError ?? undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} disabled={!canManage} autoFocus={!group} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-caption font-medium text-fg">Empresas</span>
            <span className="flex items-center gap-1 text-caption text-muted">
              <span className="tabular">{clientIds.length} selecionadas</span>
              {canManage ? (
                <>
                  <Button variant="ghost" size="xs" onClick={() => setClientIds((list) => [...new Set([...list, ...visible.map((c) => c.id)])])}>
                    Marcar as visíveis
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setClientIds([])}>
                    Limpar
                  </Button>
                </>
              ) : null}
            </span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar empresa" aria-label="Buscar empresa" className="h-9 pl-9 text-caption" />
          </div>
          <ul className="scrollbar-thin max-h-[28rem] overflow-y-auto rounded-lg border border-border p-1">
            {visible.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-9 items-center gap-2.5 rounded-md px-2 text-body-sm hover:bg-surface-muted">
                  <Checkbox disabled={!canManage} checked={clientIds.includes(c.id)} onCheckedChange={(on) => toggle(c.id, on === true)} aria-label={c.name} />
                  <span className="min-w-0 flex-1 truncate text-fg">{c.name}</span>
                  <span className="shrink-0 text-caption text-muted">{c.status === 'active' ? TAX_REGIME_LABELS[c.taxRegime] : 'Inativo'}</span>
                </label>
              </li>
            ))}
            {visible.length === 0 ? <li className="px-2 py-3 text-center text-caption text-muted">Nenhuma empresa encontrada</li> : null}
          </ul>
        </div>
      </div>
    </Sheet>
  );
}
