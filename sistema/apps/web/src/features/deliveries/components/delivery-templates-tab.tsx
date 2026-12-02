// Configurações → Envios (owner, 02/12/2026): the e-mail and WhatsApp messages of the deliveries to clients,
// with keys filled by the task ({cliente}, {tarefa}, {link}…). Saving needs `office`.

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Mail, MessageCircle } from 'lucide-react';
import { DELIVERY_PLACEHOLDERS, deliveryTemplatesInputSchema, type DeliveryTemplates } from '@effinance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/features/auth/permissions';
import { toastError } from '@/lib/notify';
import { useDeliveryTemplates, useSaveDeliveryTemplates } from '../api';

type Key = keyof DeliveryTemplates;

/** Inserts `text` at the caret of a field (or at the end), returning the new value and caret. */
export function insertAt(value: string, text: string, start: number | null, end: number | null): { value: string; caret: number } {
  const a = start ?? value.length;
  const b = end ?? a;
  return { value: value.slice(0, a) + text + value.slice(b), caret: a + text.length };
}

export function DeliveryTemplatesTab() {
  const { can } = usePermissions();
  const readOnly = !can('office');
  const query = useDeliveryTemplates();
  const save = useSaveDeliveryTemplates();
  const [values, setValues] = useState<DeliveryTemplates | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const focused = useRef<{ key: Key; el: HTMLInputElement | HTMLTextAreaElement } | null>(null);

  useEffect(() => {
    if (query.data && !values) {
      const { saved: _saved, ...rest } = query.data;
      setValues(rest);
    }
  }, [query.data, values]);

  if (!values) {
    return (
      <Card className="p-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-4 h-40 w-full" />
      </Card>
    );
  }

  const set = (key: Key, value: string) => setValues((v) => (v ? { ...v, [key]: value } : v));
  const bind = (key: Key) => ({
    value: values[key],
    disabled: readOnly,
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      focused.current = { key, el: e.currentTarget };
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(key, e.target.value),
  });

  function insert(placeholder: string) {
    const target = focused.current;
    if (!target || readOnly) return;
    const next = insertAt(values![target.key], placeholder, target.el.selectionStart, target.el.selectionEnd);
    set(target.key, next.value);
    requestAnimationFrame(() => {
      target.el.focus();
      target.el.setSelectionRange(next.caret, next.caret);
    });
  }

  async function submit() {
    const parsed = deliveryTemplatesInputSchema.safeParse(values);
    if (!parsed.success) {
      const next: Partial<Record<Key, string>> = {};
      for (const issue of parsed.error.issues) next[issue.path[0] as Key] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    try {
      await save.mutateAsync(parsed.data);
      toast.success('Modelos salvos');
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="flex flex-col gap-5">
        <Card className="p-6">
          <CardHeader title="E-mail" icon={<Mail />} />
          <div className="mt-5 flex flex-col gap-4">
            <Field label="Assunto" error={errors.emailSubject}>
              <Input maxLength={200} {...bind('emailSubject')} />
            </Field>
            <Field label="Mensagem" error={errors.emailBody}>
              <Textarea rows={5} maxLength={5000} className="field-sizing-content min-h-28" {...bind('emailBody')} />
            </Field>
            <Field label="Assinatura" error={errors.signature}>
              <Textarea rows={3} maxLength={1000} className="field-sizing-content min-h-20" {...bind('signature')} />
            </Field>
          </div>
        </Card>
        <Card className="p-6">
          <CardHeader title="WhatsApp" icon={<MessageCircle />} />
          <div className="mt-5">
            <Field label="Mensagem" error={errors.whatsappText}>
              <Textarea rows={6} maxLength={2000} className="field-sizing-content min-h-32" {...bind('whatsappText')} />
            </Field>
          </div>
        </Card>
        {readOnly ? null : (
          <div>
            <Button onClick={() => void submit()} loading={save.isPending}>
              Salvar modelos
            </Button>
          </div>
        )}
      </div>
      <Card className="h-fit p-5 lg:sticky lg:top-4">
        <CardHeader title="Chaves" />
        <ul className="mt-3 flex flex-col gap-1.5">
          {Object.entries(DELIVERY_PLACEHOLDERS).map(([key, label]) => (
            <li key={key}>
              <button
                type="button"
                disabled={readOnly}
                // Keeps the caret in the field being edited.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(key)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-muted disabled:cursor-default disabled:hover:bg-transparent"
              >
                <code className="text-caption font-semibold text-brand-text">{key}</code>
                <span className="truncate text-caption text-muted">{label}</span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
