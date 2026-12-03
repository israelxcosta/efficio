import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { MailWarning } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-context';
import { AuthLayout } from '@/features/auth/pages/auth-layout';
import { MFA_ENROLLMENT_PATH } from '@/features/auth/mfa-enrollment';
import { acceptInvite, useInvitePreview } from '../api';
import { WORKSPACE_KIND_ICONS } from '../kind-icon';

const INVALID_INVITE = 'Este link de convite não é válido. Peça um novo ao escritório.';

/** `/convite/:token` — public preview; accepting requires being signed in with the invited e-mail. */
export default function InvitePage() {
  const { token: urlToken } = useParams();
  const location = useLocation();
  const stateToken = (location.state as { inviteToken?: unknown } | null)?.inviteToken;
  const token = urlToken ?? (typeof stateToken === 'string' ? stateToken : '');
  const { user, loading, mfaEnrollmentPending, applySession, logout } = useAuth();
  const navigate = useNavigate();
  // The token moves from the address bar into this history entry's state (`/convite`), so it doesn't
  // linger in the browser history, screenshots or the Referer of later requests.
  useEffect(() => {
    if (urlToken) navigate('/convite', { replace: true, state: { inviteToken: urlToken } });
  }, [urlToken, navigate]);
  const preview = useInvitePreview(token);
  const [accepting, setAccepting] = useState(false);
  const back = { from: `/convite/${encodeURIComponent(token)}` };

  const footer = (
    <Link to="/" className="font-semibold text-brand-text hover:underline">
      Ir para o Efficio
    </Link>
  );

  if (!token) {
    return (
      <AuthLayout title="Convite não encontrado" subtitle="Abra de novo o link do convite que você recebeu." footer={footer}>
        {null}
      </AuthLayout>
    );
  }

  // Signed in without the mandatory two-step verification (also after a 403 on accepting): enroll
  // first, then come back to this invite.
  if (user && mfaEnrollmentPending) return <Navigate to={MFA_ENROLLMENT_PATH} replace state={back} />;

  if (loading || preview.isPending) {
    return (
      <AuthLayout title="Convite" subtitle="Carregando o convite…" footer={footer}>
        <Skeleton className="h-36 rounded-xl" />
      </AuthLayout>
    );
  }

  if (preview.isError || !preview.data) {
    // A short/garbled token is refused by validation (400) and a revoked one is not found (404/410):
    // both mean the link is no good, and trying again cannot help. Only network/server errors retry.
    const status = preview.error instanceof ApiRequestError ? preview.error.status : 0;
    const invalid = status >= 400 && status < 500;
    return (
      <AuthLayout
        title={invalid ? 'Convite inválido' : 'Não foi possível abrir o convite'}
        subtitle={invalid ? INVALID_INVITE : errorMessage(preview.error)}
        footer={footer}
      >
        {invalid ? null : (
          <Button variant="outline" onClick={() => preview.refetch()}>
            Tentar novamente
          </Button>
        )}
      </AuthLayout>
    );
  }

  const invite = preview.data;
  const Icon = WORKSPACE_KIND_ICONS[invite.workspaceKind];
  const sameEmail = user?.email.toLowerCase() === invite.email.toLowerCase();

  async function accept() {
    setAccepting(true);
    try {
      const session = await acceptInvite(token);
      applySession(session);
      toast.success(`Você agora faz parte de ${invite.workspaceName}`);
      navigate('/', { replace: true });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setAccepting(false);
    }
  }

  if (invite.accepted) {
    return (
      <AuthLayout title="Convite aceito" subtitle={`Você já faz parte da equipe ${invite.workspaceName}.`} footer={footer}>
        <Button size="lg" className="w-full" onClick={() => navigate(user ? '/' : '/login', { replace: true })}>
          {user ? 'Ir para o Efficio' : 'Entrar'}
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={invite.expired ? 'Convite expirado' : 'Convite'}
      subtitle={invite.expired ? 'Este convite não é mais válido. Peça um novo a quem convidou você.' : undefined}
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3.5 rounded-xl border border-border bg-surface p-4 shadow-xs">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-primary-soft text-primary-soft-fg">
            <Icon className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">{invite.name ? `Olá, ${invite.name}` : 'Olá!'}</p>
            <p className="text-body-sm text-muted">Você foi convidado(a) para fazer parte da equipe {invite.workspaceName}.</p>
          </div>
        </div>

        {invite.expired ? null : !user && invite.hasAccount ? (
          <>
            <p className="text-body-sm text-muted">
              Entre com <strong className="font-semibold text-fg">{invite.email}</strong> para aceitar.
            </p>
            <Button size="lg" className="w-full" onClick={() => navigate('/login', { state: back })}>
              Entrar
            </Button>
            <Link to="/esqueci-senha" className="self-center text-mini font-semibold text-brand-text hover:underline">
              Esqueci minha senha
            </Link>
          </>
        ) : !user ? (
          <>
            <p className="text-body-sm text-muted">
              Entre ou crie uma conta com <strong className="font-semibold text-fg">{invite.email}</strong> para aceitar.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button size="lg" onClick={() => navigate('/login', { state: back })}>
                Entrar
              </Button>
              <Button size="lg" variant="outline" onClick={() => navigate('/cadastro', { state: { ...back, email: invite.email, name: invite.name ?? undefined } })}>
                Criar conta
              </Button>
            </div>
          </>
        ) : sameEmail ? (
          <Button size="lg" className="w-full" loading={accepting} onClick={accept}>
            Aceitar convite
          </Button>
        ) : (
          <div className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3.5 text-body-sm">
            <p className="inline-flex items-center gap-2 font-semibold text-warning">
              <MailWarning className="size-4" /> Convite para outro e-mail
            </p>
            <p className="text-muted">
              O convite foi enviado para <strong className="font-semibold text-fg">{invite.email}</strong>, mas você está
              conectado como <strong className="font-semibold text-fg">{user.email}</strong>.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={async () => {
                await logout();
                navigate('/login', { state: back });
              }}
            >
              Sair e entrar com {invite.email}
            </Button>
          </div>
        )}
      </div>
    </AuthLayout>
  );
}
