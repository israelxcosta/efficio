import { useState } from 'react';
import { toast } from 'sonner';
import type { z } from 'zod';
import { BOLETO_ISSUERS, billingSettingsInputSchema, type BillingSettings, type BoletoIssuer } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/misc';
import { PercentInput } from '@/components/ui/percent-input';
import { Select } from '@/components/ui/select';
import { SkeletonRows } from '@/components/ui/skeleton';
import { useAccounts } from '@/features/accounts/api';
import { WriteGate } from '@/features/auth/permissions';
import { bpsToText, parseBps } from '@/features/boletos/logic';
import { downloadTestFile, downloadTestPdf, useBillingSettings, useSaveBillingSettings } from '@/features/boletos/api';
import { ApiRequestError } from '@/lib/api';
import { toastError } from '@/lib/notify';

const ISSUER_LABELS: Record<BoletoIssuer, string> = { company: 'Empresa (Net Empresa)', bank: 'Banco' };

interface Draft {
  agency: string;
  agencyDv: string;
  account: string;
  accountDv: string;
  carteira: string;
  companyCode: string;
  issuer: BoletoIssuer;
  accountId: string;
  nextNossoNumero: string;
  fine: string;
  interest: string;
}

const strip = (code: string | null) => (code ?? '').replace(/^0+(?=\d)/, '');

function draftOf(s: BillingSettings): Draft {
  return {
    agency: s.agency ?? '',
    agencyDv: s.agencyDv ?? '',
    account: s.account ?? '',
    accountDv: s.accountDv ?? '',
    carteira: s.carteira,
    companyCode: strip(s.companyCode),
    issuer: s.issuer,
    accountId: s.accountId ?? '',
    nextNossoNumero: String(s.nextNossoNumero),
    fine: bpsToText(s.fineBps),
    interest: bpsToText(s.interestMonthlyBps),
  };
}

/** Configurações › Cobrança (`office`): the office's Bradesco collection agreement (CNAB 400). */
export function BillingTab() {
  const settings = useBillingSettings();
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  if (!settings.data)
    return (
      <Card className="p-6">
        <SkeletonRows rows={6} />
      </Card>
    );
  return <BillingForm settings={settings.data} />;
}

function BillingForm({ settings }: { settings: BillingSettings }) {
  const save = useSaveBillingSettings();
  const accounts = useAccounts();
  // Starts from the first load only: a refetch (same data, new identity) must not overwrite what is being typed.
  const [draft, setDraft] = useState<Draft>(() => draftOf(settings));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const [testing, setTesting] = useState<'file' | 'pdf' | null>(null);
  async function onTest(kind: 'file' | 'pdf') {
    setTesting(kind);
    try {
      await (kind === 'file' ? downloadTestFile() : downloadTestPdf());
    } catch (err) {
      toastError(err);
    } finally {
      setTesting(null);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const fineBps = parseBps(draft.fine);
    const interestMonthlyBps = parseBps(draft.interest);
    const next: Record<string, string> = {};
    if (fineBps === null) next.fineBps = 'Multa inválida';
    if (interestMonthlyBps === null) next.interestMonthlyBps = 'Juros inválidos';
    const parsed = billingSettingsInputSchema.safeParse({
      agency: draft.agency,
      agencyDv: draft.agencyDv || null,
      account: draft.account,
      accountDv: draft.accountDv,
      carteira: draft.carteira,
      companyCode: draft.companyCode,
      issuer: draft.issuer,
      accountId: draft.accountId,
      nextNossoNumero: Number(draft.nextNossoNumero),
      fineBps: fineBps ?? 0,
      interestMonthlyBps: interestMonthlyBps ?? 0,
    });
    if (!parsed.success) for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
    setErrors(next);
    if (!parsed.success || Object.keys(next).length) return;
    try {
      const saved = await save.mutateAsync(parsed.data);
      setDraft(draftOf(saved));
      toast.success('Cobrança salva.');
    } catch (error) {
      if (error instanceof ApiRequestError && Object.keys(error.fieldErrors()).length) setErrors(error.fieldErrors());
      else toastError(error);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={onSubmit} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" noValidate>
        <Field label="Agência" error={errors.agency}>
          <Input inputMode="numeric" maxLength={4} value={draft.agency} onChange={(e) => set('agency', e.target.value)} />
        </Field>
        <Field label="Dígito da agência" error={errors.agencyDv}>
          <Input maxLength={1} value={draft.agencyDv} onChange={(e) => set('agencyDv', e.target.value.toUpperCase())} />
        </Field>
        <Field label="Conta" error={errors.account}>
          <Input inputMode="numeric" maxLength={7} value={draft.account} onChange={(e) => set('account', e.target.value)} />
        </Field>
        <Field label="Dígito da conta" error={errors.accountDv}>
          <Input maxLength={1} value={draft.accountDv} onChange={(e) => set('accountDv', e.target.value.toUpperCase())} />
        </Field>
        <Field label="Carteira" error={errors.carteira}>
          <Input inputMode="numeric" maxLength={2} value={draft.carteira} onChange={(e) => set('carteira', e.target.value)} />
        </Field>
        <Field label="Código da empresa" error={errors.companyCode}>
          <Input inputMode="numeric" maxLength={20} value={draft.companyCode} onChange={(e) => set('companyCode', e.target.value)} />
        </Field>
        <Field label="Emissão" error={errors.issuer}>
          <Select value={draft.issuer} onChange={(e) => set('issuer', e.target.value as BoletoIssuer)}>
            {BOLETO_ISSUERS.map((i) => (
              <option key={i} value={i}>
                {ISSUER_LABELS[i]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Conta de recebimento" error={errors.accountId}>
          <Select value={draft.accountId} onChange={(e) => set('accountId', e.target.value)}>
            <option value="">Selecione</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Próximo nosso número" error={errors.nextNossoNumero}>
          <Input inputMode="numeric" value={draft.nextNossoNumero} onChange={(e) => set('nextNossoNumero', e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Multa %" error={errors.fineBps}>
          <PercentInput value={draft.fine} onChange={(e) => set('fine', e.target.value)} />
        </Field>
        <Field label="Juros ao mês %" error={errors.interestMonthlyBps}>
          <PercentInput value={draft.interest} onChange={(e) => set('interest', e.target.value)} />
        </Field>
        <div className="flex items-end justify-end md:col-span-2 xl:col-span-4">
          <WriteGate scope="finance" permission="office">
            <Button type="button" variant="outline" className="mr-2" loading={testing === 'file'} disabled={testing !== null} onClick={() => void onTest('file')}>
              Arquivo de teste
            </Button>
          </WriteGate>
          <WriteGate scope="finance" permission="office">
            <Button type="button" variant="outline" className="mr-2" loading={testing === 'pdf'} disabled={testing !== null} onClick={() => void onTest('pdf')}>
              PDF de teste
            </Button>
          </WriteGate>
          <WriteGate scope="finance" permission="office">
            <Button type="submit" loading={save.isPending}>
              Salvar
            </Button>
          </WriteGate>
        </div>
      </form>
    </Card>
  );
}
