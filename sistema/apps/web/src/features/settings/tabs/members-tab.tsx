import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Copy, DoorOpen, Link2, MailPlus, SlidersHorizontal, Trash2, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  BILLING_ENABLED,
  inviteInputSchema,
  PLANS,
  WORKSPACE_KIND_LABELS,
  type Invite,
  type Member,
  type MemberHandoverCounts,
  type Plan,
  type WorkspaceKind,
} from '@effinance/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { SkeletonRows } from '@/components/ui/skeleton';
import { copyText } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/datetime';
import { ApiRequestError } from '@/lib/api';
import { toastError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { MemberAvatar } from '@/components/ui/member-avatar';
import { adjustmentSummary, keysBlockingRemoval, memberAccessLine } from '../member-access';
import { MemberAccessSheet, useMemberAccessParam } from '../member-access-sheet';
import { handoverCountsOf, MemberHandoverDialog } from '../member-handover';
import { useAuth } from '@/features/auth/auth-context';
import { ROLE_HINTS, ROLE_LABELS } from '@/features/auth/roles';
import { usePermissions } from '@/features/auth/permissions';
import { useSubscription } from '@/features/billing/api';
import { useSwitchWorkspace } from '@/features/workspaces/workspace-switcher';
import {
  useCreateInvite,
  useInvites,
  useMembers,
  useRemoveMember,
  useRenameWorkspace,
  useRevokeInvite,
  useUpdateMemberRole,
} from '@/features/workspaces/api';
import { WORKSPACE_KIND_ICONS } from '@/features/workspaces/kind-icon';
import { Cell, TabGrid } from './layout';

/** Subtitle of Membros: the count against the limit ("no plano atual" only with paid subscriptions on). */
export function membersCountLine(count: number | undefined, max: number | undefined): string {
  if (!max) return 'Pessoas com acesso a este espaço';
  const line = `${count ?? '–'} de ${max} ${max === 1 ? 'membro' : 'membros'}`;
  return BILLING_ENABLED ? `${line} no plano atual` : line;
}

/**
 * The notice when the members limit is reached. The plan (and the way up to a larger one) only while
 * paid subscriptions are on (`BILLING_ENABLED`, a future rollout).
 */
export function memberLimitCopy({ kind, max, upgrade }: { kind: WorkspaceKind | undefined; max: number; upgrade: Pick<Plan, 'name' | 'maxMembers'> | undefined }): {
  title: string;
  detail: string;
} {
  return {
    title: BILLING_ENABLED ? `Limite de membros do plano atingido (${max})` : `Limite de membros atingido (${max})`,
    detail:
      kind === 'personal'
        ? 'Este espaço é individual. Crie uma empresa para compartilhar com a equipe.'
        : BILLING_ENABLED && upgrade
          ? `Mude para o plano ${upgrade.name} para convidar até ${upgrade.maxMembers} membros.`
          : 'Remova um membro ou um convite pendente para convidar outra pessoa.',
  };
}

export function MembersTab() {
  // Invites, roles, removals and permissions: the `members` key (by default, the owner).
  const canManageMembers = usePermissions().can('members');
  const access = useMemberAccessParam();
  return (
    <TabGrid>
      <Cell wide>
        <WorkspaceCard />
      </Cell>
      <Cell wide={!canManageMembers}>
        <MembersCard onPermissions={access.open} />
      </Cell>
      {canManageMembers ? (
        <Cell>
          <InvitesCard />
        </Cell>
      ) : null}
      <MemberAccessSheet userId={access.userId} onClose={access.close} />
    </TabGrid>
  );
}

function WorkspaceCard() {
  const { workspace } = useAuth();
  const { isOwner } = usePermissions();
  const rename = useRenameWorkspace();
  const [name, setName] = useState(workspace?.name ?? '');
  useEffect(() => setName(workspace?.name ?? ''), [workspace?.name]);
  if (!workspace) return null;
  const Icon = WORKSPACE_KIND_ICONS[workspace.kind];
  const trimmed = name.trim();

  return (
    <Card className="p-6">
      <CardHeader title="Espaço" />
      <div className="mt-5 flex items-start gap-4">
        <span className={cn('flex size-11 shrink-0 items-center justify-center rounded-[14px] bg-primary-soft text-primary-soft-fg', isOwner && 'sm:mt-[26px]')}>
          <Icon className="size-5" />
        </span>
        {isOwner ? (
          <form
            className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!trimmed || trimmed === workspace.name) return;
              try {
                await rename.mutateAsync(trimmed);
                toast.success('Nome do espaço atualizado');
              } catch (error) {
                toastError(error);
              }
            }}
          >
            <Field label={`Nome do espaço (${WORKSPACE_KIND_LABELS[workspace.kind]})`} className="min-w-0 flex-1">
              <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Button type="submit" variant="outline" className="self-start sm:self-auto" loading={rename.isPending} disabled={!trimmed || trimmed === workspace.name}>
              Salvar
            </Button>
          </form>
        ) : (
          <div className="min-w-0">
            <p className="truncate font-semibold">{workspace.name}</p>
            <p className="text-mini text-muted">
              {WORKSPACE_KIND_LABELS[workspace.kind]} · você é {ROLE_LABELS[workspace.role].toLowerCase()}
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}

function MembersCard({ onPermissions }: { onPermissions: (userId: string) => void }) {
  const { user, workspace, workspaces } = useAuth();
  const { isOwner, can } = usePermissions();
  const canManageMembers = can('members');
  const members = useMembers();
  const subscription = useSubscription();
  const updateRole = useUpdateMemberRole();
  const remove = useRemoveMember();
  const { switchTo } = useSwitchWorkspace();
  const navigate = useNavigate();
  const [toRemove, setToRemove] = useState<Member | null>(null);
  const [leaving, setLeaving] = useState(false);
  // 409 of a removal with open work: who leaves and what they still answer for ("Quem assume?").
  const [handover, setHandover] = useState<{ person: Member; counts: MemberHandoverCounts } | null>(null);
  const max = subscription.data?.maxMembers;
  const count = subscription.data?.memberCount ?? members.data?.length;

  async function changeRole(m: Member, role: 'editor' | 'viewer') {
    try {
      await updateRole.mutateAsync({ userId: m.userId, role });
      toast.success(`${m.name} agora é ${ROLE_LABELS[role].toLowerCase()}`);
    } catch (error) {
      toastError(error);
    }
  }

  async function confirmRemove(person: Member | null = toRemove, replacementId?: string) {
    if (!person) return;
    try {
      await remove.mutateAsync({ userId: person.userId, replacementId });
      const to = replacementId ? members.data?.find((m) => m.userId === replacementId) : undefined;
      toast.success(`${person.name} foi removido do espaço${to ? `. O trabalho em aberto passou para ${to.isYou ? 'você' : to.name}` : ''}`);
      setToRemove(null);
      setHandover(null);
    } catch (error) {
      const counts = handoverCountsOf(error);
      if (counts && !replacementId) {
        setToRemove(null);
        setHandover({ person, counts });
      } else if (error instanceof ApiRequestError && error.status === 403) {
        // E.g. the person holds a key the manager does not ("Você não pode remover quem tem…"): the
        // API's own message, deduplicated with the global access toast.
        setToRemove(null);
        setHandover(null);
        toast.error(error.message, { id: 'forbidden' });
      } else toastError(error);
    }
  }

  async function leave(replacementId?: string) {
    if (!user) return;
    try {
      await remove.mutateAsync({ userId: user.id, replacementId });
      setLeaving(false);
      setHandover(null);
      // The session still points at the workspace just left: move to another one.
      const next = workspaces.find((w) => w.id !== workspace?.id && w.kind === 'personal') ?? workspaces.find((w) => w.id !== workspace?.id);
      toast.success(`Você saiu de ${workspace?.name}`);
      if (next) await switchTo(next, { silent: true });
      else navigate('/', { replace: true });
    } catch (error) {
      const counts = handoverCountsOf(error);
      const me = members.data?.find((m) => m.isYou);
      if (counts && !replacementId && me) {
        setLeaving(false);
        setHandover({ person: me, counts });
      } else toastError(error);
    }
  }

  return (
    <Card className="p-6">
      <CardHeader
        title="Membros"
        subtitle={membersCountLine(count, max)}
        icon={<Users />}
      />
      <div className="mt-4">
        {members.isPending ? (
          <SkeletonRows rows={2} />
        ) : members.isError ? (
          <ErrorState error={members.error} onRetry={() => members.refetch()} />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {members.data.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center gap-3 py-3">
                <MemberAvatar size="lg" name={m.name} userId={m.userId} photoVersion={m.photoUpdatedAt} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-body-sm font-semibold">
                    <span className="truncate">{m.name}</span>
                    {m.isYou ? <Badge tone="brand">Você</Badge> : null}
                  </p>
                  <p className="truncate text-mini text-muted">{m.email}</p>
                  {canManageMembers && m.role !== 'owner' ? (
                    <p className="text-caption text-muted" title={adjustmentSummary(m) ?? undefined}>
                      {memberAccessLine(m)}
                    </p>
                  ) : null}
                </div>
                {canManageMembers && m.role !== 'owner' && !m.isYou ? (
                  <div className="flex items-center gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => onPermissions(m.userId)} aria-label={`Permissões de ${m.name}`}>
                      <SlidersHorizontal /> Permissões
                    </Button>
                    <Select
                      size_="sm"
                      wrapperClassName="w-36"
                      aria-label={`Permissão de ${m.name}`}
                      value={m.role}
                      disabled={updateRole.isPending}
                      onChange={(e) => void changeRole(m, e.target.value as 'editor' | 'viewer')}
                    >
                      <option value="editor">{ROLE_LABELS.editor}</option>
                      <option value="viewer">{ROLE_LABELS.viewer}</option>
                    </Select>
                    {/* Only who holds every key of the person removes them (the API refuses otherwise). */}
                    {keysBlockingRemoval(m, can).length === 0 ? (
                      <Button variant="ghost" size="icon-sm" aria-label={`Remover ${m.name}`} title="Remover do espaço" onClick={() => setToRemove(m)}>
                        <Trash2 />
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <Badge tone={m.role === 'owner' ? 'solid' : 'neutral'} size="md" title={ROLE_HINTS[m.role]}>
                    {ROLE_LABELS[m.role]}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-4 grid gap-2 rounded-lg bg-surface-muted px-4 py-3 text-mini text-muted sm:grid-cols-3">
        {(['owner', 'editor', 'viewer'] as const).map((r) => (
          <p key={r}>
            <span className="font-semibold text-fg">{ROLE_LABELS[r]}:</span> {ROLE_HINTS[r]}
          </p>
        ))}
      </div>
      {!isOwner && workspace?.kind !== 'personal' ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="text-caption text-muted">Você perderá o acesso aos dados deste espaço.</p>
          <Button variant="danger-soft" onClick={() => setLeaving(true)}>
            <DoorOpen /> Sair do espaço
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={toRemove !== null}
        onOpenChange={(o) => !o && setToRemove(null)}
        title={`Remover ${toRemove?.name ?? ''}?`}
        description="A pessoa perde o acesso imediatamente. Os lançamentos que ela criou continuam no espaço."
        confirmLabel="Remover"
        loading={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={`Sair de ${workspace?.name ?? 'este espaço'}?`}
        description="Para voltar, será preciso um novo convite do proprietário."
        confirmLabel="Sair do espaço"
        loading={remove.isPending}
        onConfirm={() => void leave()}
      />
      <MemberHandoverDialog
        open={handover !== null}
        onOpenChange={(o) => !o && setHandover(null)}
        person={handover?.person ?? null}
        counts={handover?.counts ?? null}
        members={members.data ?? []}
        busy={remove.isPending}
        onConfirm={(replacementId) => {
          if (!handover) return;
          if (handover.person.isYou) void leave(replacementId);
          else void confirmRemove(handover.person, replacementId);
        }}
      />
    </Card>
  );
}

type InviteForm = z.input<typeof inviteInputSchema>;

function InvitesCard() {
  const { workspace } = useAuth();
  const invites = useInvites(true);
  const members = useMembers();
  const subscription = useSubscription();
  const create = useCreateInvite();
  const revoke = useRevokeInvite();
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const form = useForm<InviteForm, unknown, z.output<typeof inviteInputSchema>>({
    // The name is required here (the invite greets the person by it); the API keeps it optional.
    resolver: zodResolver(
      inviteInputSchema.superRefine((v, ctx) => {
        if (!v.name) ctx.addIssue({ code: 'custom', path: ['name'], message: 'Informe o nome' });
      }),
    ),
    defaultValues: { name: '', email: '', role: 'editor' },
  });

  const max = subscription.data?.maxMembers ?? null;
  const used = (subscription.data?.memberCount ?? members.data?.length ?? 0) + (invites.data?.length ?? 0);
  const full = max !== null && used >= max;
  const upgrade = workspace ? PLANS.find((p) => p.workspaceKinds.includes(workspace.kind) && p.maxMembers > (max ?? 0)) : undefined;
  const limit = full && max !== null ? memberLimitCopy({ kind: workspace?.kind, max, upgrade }) : null;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const invite = await create.mutateAsync(values);
      form.reset({ name: '', email: '', role: values.role });
      setLastUrl(invite.inviteUrl ?? null);
      toast.success(invite.inviteUrl ? 'Convite criado. Copie o link e envie para a pessoa.' : `Convite enviado para ${invite.email}`);
    } catch (error) {
      toastError(error);
    }
  });

  return (
    <Card className="p-6">
      <CardHeader title="Convidar pessoas" info="O convite vale por 7 dias e precisa ser aceito com o mesmo e-mail." icon={<MailPlus />} />
      {limit ? (
        <div className="mt-4 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-caption">
          <p className="font-semibold text-fg">{limit.title}</p>
          <p className="mt-0.5 text-muted">{limit.detail}</p>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="mt-5 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px_auto] sm:items-start" noValidate>
          <Field label="Nome" error={form.formState.errors.name?.message}>
            <Input autoComplete="off" placeholder="Nome da pessoa" {...form.register('name')} />
          </Field>
          <Field label="E-mail" error={form.formState.errors.email?.message}>
            <Input type="email" autoComplete="off" placeholder="pessoa@email.com" {...form.register('email')} />
          </Field>
          <Field label="Permissão">
            <Select {...form.register('role')}>
              <option value="editor">{ROLE_LABELS.editor}</option>
              <option value="viewer">{ROLE_LABELS.viewer}</option>
            </Select>
          </Field>
          <Button type="submit" className="sm:mt-[26px]" loading={form.formState.isSubmitting}>
            Convidar
          </Button>
        </form>
      )}
      {lastUrl ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand-500/25 bg-primary-soft/50 px-3 py-2.5">
          <Link2 className="size-4 shrink-0 text-brand-text" aria-hidden />
          <code className="min-w-0 flex-1 truncate text-mini text-fg">{lastUrl}</code>
          <CopyLinkButton url={lastUrl} />
          <Button variant="ghost" size="icon-sm" aria-label="Fechar" onClick={() => setLastUrl(null)}>
            <X />
          </Button>
        </div>
      ) : null}

      <h3 className="mt-6 text-body-sm font-semibold">Convites pendentes</h3>
      <div className="mt-2">
        {invites.isPending ? (
          <SkeletonRows rows={1} />
        ) : invites.isError ? (
          <ErrorState error={invites.error} onRetry={() => invites.refetch()} />
        ) : invites.data.length === 0 ? (
          <EmptyState compact title="Nenhum convite pendente" description="Os convites enviados aparecem aqui até serem aceitos." />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {invites.data.map((inv) => (
              <InviteRow key={inv.id} invite={inv} revoking={revoke.isPending} onRevoke={async () => {
                try {
                  await revoke.mutateAsync(inv.id);
                  toast.success('Convite revogado');
                } catch (error) {
                  toastError(error);
                }
              }} />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function InviteRow({ invite, onRevoke, revoking }: { invite: Invite; onRevoke: () => void; revoking: boolean }) {
  const expired = new Date(invite.expiresAt).getTime() < Date.now();
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-body-sm font-semibold">{invite.name ?? invite.email}</p>
        <p className="text-mini text-muted">
          {invite.name ? `${invite.email} · ` : ''}
          {ROLE_LABELS[invite.role]} · {expired ? 'expirou em' : 'expira em'} {formatDateTime(invite.expiresAt)}
        </p>
      </div>
      {expired ? <Badge tone="warning">Expirado</Badge> : null}
      {invite.inviteUrl ? <CopyLinkButton url={invite.inviteUrl} /> : null}
      <Button variant="ghost" size="sm" disabled={revoking} onClick={onRevoke}>
        Revogar
      </Button>
    </li>
  );
}

function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        if (await copyText(url)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } else toast.error('Não foi possível copiar o link.');
      }}
    >
      {copied ? <Check /> : <Copy />} {copied ? 'Copiado' : 'Copiar link'}
    </Button>
  );
}
