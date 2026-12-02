// "Incluir pessoa" (owner, 02/12/2026): name, e-mail, role (Sócio, Administrador or Colaborador) and the
// access to each module, chosen before the invite goes. Only the owner manages members and permissions.

import { useState } from 'react';
import { toast } from 'sonner';
import { PERMISSION_LABELS, isOwnerOnlyPermission, type PermissionKey } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Sheet } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { ROLE_LABELS } from '@/features/auth/roles';
import { useCreateInvite } from '@/features/workspaces/api';
import { toastError } from '@/lib/notify';
import { draftEffective, setDraftKey, setDraftRole, type AdjustableRole, type PermissionDraft } from './member-access';

/** The modules in the order of the office's work. The owner's keys are shown locked. */
export const MODULE_GROUPS: { title: string; keys: PermissionKey[] }[] = [
  { title: 'Gestão', keys: ['page.recurring', 'page.processes', 'page.audit', 'page.reports', 'page.registry', 'registry', 'reopenOthers', 'deleteTasks', 'deleteRegistry'] },
  { title: 'Clientes', keys: ['page.clients', 'clients', 'clientCredentials'] },
  { title: 'Financeiro', keys: ['finance'] },
  { title: 'Escritório', keys: ['office', 'members'] },
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function IncludePersonSheet({ open, onClose, onLink }: { open: boolean; onClose: () => void; onLink: (url: string) => void }) {
  const create = useCreateInvite();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [draft, setDraft] = useState<PermissionDraft>({ role: 'viewer', overrides: {} });
  const [dailyDigest, setDailyDigest] = useState(true);
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const effective = draftEffective(draft);

  function reset() {
    setName('');
    setEmail('');
    setDraft({ role: 'viewer', overrides: {} });
    setDailyDigest(true);
    setErrors({});
  }

  async function submit() {
    const next = {
      name: name.trim() ? undefined : 'Informe o nome',
      email: EMAIL.test(email.trim()) ? undefined : 'E-mail inválido',
    };
    setErrors(next);
    if (next.name || next.email) return;
    try {
      const invite = await create.mutateAsync({ name: name.trim(), email: email.trim(), role: draft.role, overrides: draft.overrides, dailyDigest });
      toast.success(invite.inviteUrl ? 'Convite criado. Copie o link e envie para a pessoa.' : `Convite enviado para ${invite.email}`);
      if (invite.inviteUrl) onLink(invite.inviteUrl);
      reset();
      onClose();
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Incluir pessoa"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void submit()} loading={create.isPending}>
            Enviar convite
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Nome" error={errors.name}>
          <Input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="E-mail" error={errors.email}>
          <Input type="email" autoComplete="off" placeholder="pessoa@email.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-fg">Função</span>
          <SegmentedControl
            ariaLabel="Função"
            fullWidth
            value={draft.role}
            onChange={(role: AdjustableRole) => setDraft(setDraftRole({ role, overrides: {} }, role))}
            options={(['partner', 'editor', 'viewer'] as const).map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
          />
        </div>

        <div className="flex min-h-11 items-center justify-between gap-3">
          <label htmlFor="include-daily-digest" className="text-body-sm text-fg">
            E-mail diário de pendências
          </label>
          <Switch id="include-daily-digest" checked={dailyDigest} onCheckedChange={setDailyDigest} />
        </div>

        <h3 className="mt-2 text-body-sm font-semibold text-fg">Acesso aos módulos</h3>
        {MODULE_GROUPS.map((group) => (
          <section key={group.title}>
            <p className="text-mini font-semibold tracking-wide text-subtle uppercase">{group.title}</p>
            <ul className="mt-1 flex flex-col divide-y divide-border">
              {group.keys.map((key) => {
                const locked = isOwnerOnlyPermission(key);
                const id = `include-${key.replace('.', '-')}`;
                return (
                  <li key={key} className="flex min-h-11 items-center justify-between gap-3 py-2">
                    <label htmlFor={id} className={locked ? 'text-body-sm text-muted' : 'text-body-sm text-fg'}>
                      {PERMISSION_LABELS[key]}
                      {locked ? <span className="ml-1.5 text-caption text-subtle">· só o proprietário</span> : null}
                    </label>
                    <Switch
                      id={id}
                      checked={locked ? false : effective[key]}
                      disabled={locked}
                      onCheckedChange={(v) => setDraft(setDraftKey(draft, key, v))}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Sheet>
  );
}
