import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { BILLING_ENABLED, registerSchema, SIGNUP_DISABLED_ERROR, SIGNUP_DISABLED_MESSAGE, TRIAL_DAYS } from '@effinance/shared';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { useAuth } from '../auth-context';
import { AuthLayout } from './auth-layout';
import { PasswordInput } from './login';
import { PasswordChecklist } from '../password-checklist';
import { FullPageLoader } from '@/components/layout/app-shell';
import { safeInternalPath } from '@/lib/safe-url';

type RegisterForm = z.input<typeof registerSchema>;

/** Toast after signing up: the trial days only while paid subscriptions are on (`BILLING_ENABLED`). */
export function accountCreatedMessage(): string {
  return BILLING_ENABLED
    ? `Conta criada! Você tem ${TRIAL_DAYS} dias grátis, com o plano de contas da empresa e um caixa prontos.`
    : 'Conta criada! O plano de contas da empresa e um caixa já estão prontos.';
}

/** Token of the invite page the visitor came from (`/convite/<token>`), sent with the sign-up. */
export function inviteTokenFrom(from: string): string | undefined {
  const match = /^\/convite\/([^/?#]+)$/.exec(from);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return undefined;
  }
}

/** The API refused because public sign-up is off (only invites create accounts). */
export function isSignupClosed(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === SIGNUP_DISABLED_ERROR;
}

export default function RegisterPage() {
  const { user, loading, register: signUp } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Coming from an invite: return there afterwards, with the invited e-mail prefilled.
  const state = location.state as { from?: unknown; email?: unknown; name?: unknown } | null;
  const from = safeInternalPath(state?.from);
  // From an invite: the account joins the office's workspace (no company is created).
  const inviteToken = inviteTokenFrom(from);
  const [show, setShow] = useState(false);
  const [closed, setClosed] = useState(false);
  const form = useForm<RegisterForm, unknown, z.output<typeof registerSchema>>({
    resolver: zodResolver(registerSchema),
    defaultValues: { name: typeof state?.name === 'string' ? state.name : '', companyName: '', email: typeof state?.email === 'string' ? state.email : '', password: '', acceptTerms: false as unknown as true },
  });

  if (loading) return <FullPageLoader />;
  if (user) return <Navigate to={from} replace />;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await signUp(inviteToken ? { ...values, companyName: null, inviteToken } : values);
      toast.success(inviteToken ? 'Conta criada! Você já faz parte do espaço do escritório.' : accountCreatedMessage());
      // The invite was accepted with the sign-up: its page would no longer find it.
      navigate(inviteToken ? '/' : from, { replace: true });
    } catch (error) {
      if (isSignupClosed(error)) setClosed(true);
      else if (inviteToken && error instanceof ApiRequestError && error.status === 409) {
        // The invited e-mail already has an account (removed from a team and invited again): sign in.
        toast.error(errorMessage(error));
        navigate('/login', { replace: true, state: { from } });
      } else toast.error(errorMessage(error));
    }
  });

  return (
    <AuthLayout
      title="Crie seu acesso da equipe"
      subtitle="O cadastro é só por convite: use o e-mail em que você recebeu o convite do escritório."
      footer={
        <>
          Já tem acesso?{' '}
          <Link to="/login" state={location.state} className="font-semibold text-brand-text hover:underline">
            Entrar
          </Link>
        </>
      }
    >
      {closed ? (
        <div role="alert" className="mb-4 flex flex-col gap-1 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3.5 text-body-sm">
          <p className="font-semibold text-warning">{SIGNUP_DISABLED_MESSAGE}</p>
          <p className="text-muted">Abra o link do convite que você recebeu por e-mail ou peça um convite ao escritório.</p>
        </div>
      ) : null}
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <Field label="Nome" error={form.formState.errors.name?.message}>
          <Input autoComplete="name" placeholder="Seu nome" autoFocus {...form.register('name')} />
        </Field>
        {inviteToken ? null : (
          <Field label="Nome da empresa" error={form.formState.errors.companyName?.message}>
            <Input autoComplete="organization" placeholder="Ex.: Costa Contabilidade Ltda." {...form.register('companyName')} />
          </Field>
        )}
        <Field label="E-mail" error={form.formState.errors.email?.message}>
          <Input type="email" autoComplete="email" placeholder="voce@email.com" {...form.register('email')} />
        </Field>
        <div className="flex flex-col gap-2">
          <Field label="Senha" hint="Mínimo de 10 caracteres, com letras e números" error={form.formState.errors.password?.message}>
            <PasswordInput show={show} onToggle={() => setShow((s) => !s)} autoComplete="new-password" {...form.register('password')} />
          </Field>
          <PasswordChecklist value={form.watch('password') ?? ''} />
        </div>
        <div className="flex flex-col gap-1">
          <label className="flex cursor-pointer items-start gap-2.5 text-caption leading-snug text-muted">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--app-primary)]" {...form.register('acceptTerms')} />
            <span>
              Li e aceito os{' '}
              <Link to="/termos" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-text hover:underline">
                Termos de uso
              </Link>{' '}
              e a{' '}
              <Link to="/privacidade" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-text hover:underline">
                Política de privacidade
              </Link>
              .
            </span>
          </label>
          {form.formState.errors.acceptTerms ? (
            <p className="text-mini text-danger">{form.formState.errors.acceptTerms.message}</p>
          ) : null}
        </div>
        <Button type="submit" size="lg" className="mt-2 w-full" loading={form.formState.isSubmitting} disabled={closed}>
          Criar conta
        </Button>
      </form>
    </AuthLayout>
  );
}
