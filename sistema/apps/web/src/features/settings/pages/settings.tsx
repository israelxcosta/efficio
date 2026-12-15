import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { Barcode, CreditCard, Mail, Plug, Presentation, Send, ShieldCheck, ShieldEllipsis, Stamp, UserRound, Users } from 'lucide-react';
import { BILLING_ENABLED, WORKSPACE_KIND_LABELS } from '@effinance/shared';
import { PageHeader } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useAuth } from '@/features/auth/auth-context';
import { usePermissions } from '@/features/auth/permissions';
import { ProfileTab } from '../tabs/profile-tab';
import { SecurityTab } from '../tabs/security-tab';
import { MembersTab } from '../tabs/members-tab';
import { SubscriptionTab } from '../tabs/subscription-tab';
import { PrivacyTab } from '../tabs/privacy-tab';
import { IntegrationsTab } from '../tabs/integrations-tab';
import { EmailsTab } from '../tabs/emails-tab';
import { OfficeTab } from '@/features/office/components/office-tab';
import { OnboardingSettingsTab } from '@/features/onboarding/components/onboarding-settings-tab';
import { BillingTab } from '../tabs/billing-tab';
import { DeliveryTemplatesTab } from '@/features/deliveries/components/delivery-templates-tab';

const TABS = ['perfil', 'seguranca', 'membros', 'escritorio', 'onboarding', 'envios', 'cobranca', 'emails', 'assinatura', 'integracoes', 'privacidade'] as const;
type Tab = (typeof TABS)[number];
/** Collaborators (no finance access) see Perfil, Segurança, Membros and Privacidade (spec §2.6). */
const ADMIN_TABS: readonly Tab[] = ['assinatura', 'integracoes'];

/**
 * Escritório (phase 3) and Onboarding (the client onboarding template) only for whoever has `office`; Assinatura and Integrações with the finances.
 * Assinatura only while paid subscriptions are on (`BILLING_ENABLED`, a future rollout).
 */
export function settingsTabsFor(canAccessFinance: boolean, canOffice = false, canMembers = false): readonly Tab[] {
  return TABS.filter((t) => {
    if (t === 'assinatura' && !BILLING_ENABLED) return false;
    // E-mails sent by the system (owner, 03/12/2026): the owner alone.
    if (t === 'emails') return canMembers;
    return t === 'escritorio' || t === 'onboarding' || t === 'envios' || t === 'cobranca' ? canOffice : canAccessFinance || !ADMIN_TABS.includes(t);
  });
}

/**
 * The tab of `?aba=`: one the person sees, else Perfil. A tab that does not exist for the person (the
 * Assinatura with billing off, a finance tab for a collaborator, a typo) also cleans the address.
 */
export function resolveSettingsTab(raw: string | null, tabs: readonly Tab[]): { tab: Tab; redirect: boolean } {
  if ((tabs as readonly string[]).includes(raw ?? '')) return { tab: raw as Tab, redirect: false };
  return { tab: 'perfil', redirect: Boolean(raw) };
}

export default function SettingsPage() {
  const { workspace } = useAuth();
  const { canAccessFinance, can } = usePermissions();
  const tabs = settingsTabsFor(canAccessFinance, can('office'), can('members'));
  const [params, setParams] = useSearchParams();
  const { tab, redirect } = resolveSettingsTab(params.get('aba'), tabs);
  useEffect(() => {
    if (redirect) setParams({}, { replace: true });
  }, [redirect, setParams]);

  // Narrow screens scroll the tab bar: keep the active tab (e.g. from a link) in view.
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = tabsRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    const bar = tabsRef.current;
    if (!active || !bar || bar.scrollWidth <= bar.clientWidth) return;
    const a = active.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    bar.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
  }, [tab]);

  function select(next: Tab) {
    // Tab-specific params (e.g. ?simular= from the fake checkout) don't carry over.
    setParams(next === 'perfil' ? {} : { aba: next }, { replace: true });
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Configurações"
        description={
          workspace ? (
            <>
              Espaço <span className="font-semibold text-fg">{workspace.name}</span> ({WORKSPACE_KIND_LABELS[workspace.kind]})
            </>
          ) : undefined
        }
      />
      <div ref={tabsRef} className="-mx-1 overflow-x-auto px-1 pb-1">
        <SegmentedControl
          variant="solid"
          ariaLabel="Seções das configurações"
          value={tab}
          onChange={select}
          options={[
            { value: 'perfil' as const, label: 'Perfil', icon: <UserRound /> },
            { value: 'seguranca' as const, label: 'Segurança', icon: <ShieldCheck /> },
            { value: 'membros' as const, label: 'Membros', icon: <Users /> },
            { value: 'escritorio' as const, label: 'Escritório', icon: <Stamp /> },
            { value: 'onboarding' as const, label: 'Onboarding', icon: <Presentation /> },
            { value: 'envios' as const, label: 'Envios', icon: <Send /> },
            { value: 'cobranca' as const, label: 'Cobrança', icon: <Barcode /> },
            { value: 'emails' as const, label: 'E-mails', icon: <Mail /> },
            { value: 'assinatura' as const, label: 'Assinatura', icon: <CreditCard /> },
            { value: 'integracoes' as const, label: 'Integrações', icon: <Plug /> },
            { value: 'privacidade' as const, label: 'Privacidade', icon: <ShieldEllipsis /> },
          ].filter((o) => tabs.includes(o.value))}
        />
      </div>
      {tab === 'perfil' ? <ProfileTab /> : null}
      {tab === 'seguranca' ? <SecurityTab /> : null}
      {tab === 'membros' ? <MembersTab /> : null}
      {tab === 'escritorio' ? <OfficeTab /> : null}
      {tab === 'onboarding' ? <OnboardingSettingsTab /> : null}
      {tab === 'envios' ? <DeliveryTemplatesTab /> : null}
      {tab === 'cobranca' ? <BillingTab /> : null}
      {tab === 'emails' ? <EmailsTab /> : null}
      {tab === 'assinatura' ? <SubscriptionTab /> : null}
      {tab === 'integracoes' ? <IntegrationsTab /> : null}
      {tab === 'privacidade' ? <PrivacyTab /> : null}
    </div>
  );
}
