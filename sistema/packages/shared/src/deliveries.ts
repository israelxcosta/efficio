// Documents delivered to the client (owner, 02/12/2026): the files of a task go by e-mail or WhatsApp as a
// link of the office that is valid for 30 days; every opening and download is recorded (the protocol of
// the delivery). The messages come from the office's templates (Configurações → Envios), with keys that
// the task fills ({cliente}, {tarefa}, {link}…).

import { z } from 'zod';
import { idSchema } from './schemas';

export const DELIVERY_CHANNELS = ['email', 'whatsapp'] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];
export const DELIVERY_CHANNEL_LABELS: Record<DeliveryChannel, string> = { email: 'E-mail', whatsapp: 'WhatsApp' };

/** Who receives: the company's or the responsible's contact of the registry, or the client's WhatsApp group. */
export const DELIVERY_RECIPIENTS = ['company', 'responsible', 'group'] as const;
export type DeliveryRecipient = (typeof DELIVERY_RECIPIENTS)[number];
export const DELIVERY_RECIPIENT_LABELS: Record<DeliveryRecipient, string> = { company: 'Empresa', responsible: 'Responsável', group: 'Grupo do WhatsApp' };

/** Days a delivery link stays valid. */
export const DELIVERY_LINK_DAYS = 30;
export const MAX_DELIVERY_FILES = 50;

/** Keys of the templates, filled by the task at the moment of the delivery. */
export const DELIVERY_PLACEHOLDERS = {
  '{cliente}': 'Nome do cliente',
  '{tarefa}': 'Título da tarefa',
  '{competencia}': 'Competência',
  '{departamento}': 'Departamento',
  '{arquivos}': 'Lista dos arquivos',
  '{link}': 'Link para baixar',
  '{validade}': 'Validade do link',
  '{responsavel}': 'Quem enviou',
  '{escritorio}': 'Nome do escritório',
} as const;
export type DeliveryPlaceholder = keyof typeof DELIVERY_PLACEHOLDERS;

export interface DeliveryTemplates {
  emailSubject: string;
  emailBody: string;
  whatsappText: string;
  /** Added under the e-mail body. */
  signature: string;
}

export const DEFAULT_DELIVERY_TEMPLATES: DeliveryTemplates = {
  emailSubject: '{tarefa} · {competencia}',
  // The e-mail shows the files with their "Baixar" buttons, the validity and the full link on its own: the
  // text is only the message (02/12/2026).
  emailBody: 'Olá, {cliente}.\n\nSeguem os documentos de {tarefa}. Qualquer dúvida, estamos à disposição.',
  whatsappText: 'Olá, {cliente}! Seguem os documentos de *{tarefa}* ({competencia}):\n{link}\n\nO link fica disponível até {validade}.\n{escritorio}',
  signature: '{responsavel}\n{escritorio}',
};

const templateText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .min(1, { message })
    .max(max, { message: `Use no máximo ${max} caracteres` })
    .refine((v) => !v.includes('\u0000'), { message: 'Texto inválido' });

/** PUT /deliveries/templates (`office`). The WhatsApp text must carry the link (the e-mail adds it on its own). */
export const deliveryTemplatesInputSchema = z.object({
  emailSubject: templateText(200, 'Informe o assunto').refine((v) => !/[\r\n]/.test(v), { message: 'O assunto tem uma linha só' }),
  emailBody: templateText(5000, 'Informe o texto do e-mail'),
  whatsappText: templateText(2000, 'Informe a mensagem do WhatsApp').refine((v) => v.includes('{link}'), { message: 'A mensagem precisa ter a chave {link}' }),
  signature: z
    .string()
    .trim()
    .max(1000, { message: 'Use no máximo 1000 caracteres' })
    .refine((v) => !v.includes('\u0000'), { message: 'Texto inválido' }),
});
export type DeliveryTemplatesInput = z.input<typeof deliveryTemplatesInputSchema>;

export interface DeliveryTemplatesResponse extends DeliveryTemplates {
  /** False while the office kept the factory texts. */
  saved: boolean;
}

/** POST /tasks/:id/deliveries. */
export const deliveryInputSchema = z
  .object({
    channel: z.enum(DELIVERY_CHANNELS),
    recipient: z.enum(DELIVERY_RECIPIENTS),
    attachmentIds: z.array(idSchema).min(1, { message: 'Escolha ao menos um arquivo' }).max(MAX_DELIVERY_FILES),
    /** Concludes the task in the same operation ("Concluir com envio…"). */
    conclude: z.boolean().default(false),
  })
  .refine((v) => v.recipient !== 'group' || v.channel === 'whatsapp', { message: 'O grupo só recebe pelo WhatsApp', path: ['recipient'] });
export type DeliveryInput = z.input<typeof deliveryInputSchema>;

/** The delivery link token (32 random bytes, base64url). */
export const deliveryTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, { message: 'Link inválido' });

export type DeliveryStatus = 'active' | 'expired' | 'revoked';

export interface DeliveryEventView {
  kind: 'opened' | 'downloaded';
  /** The file downloaded (null for an opening, or when the file was removed since). */
  fileName: string | null;
  /** The file downloaded (null for an opening). Lets the history count how many files were downloaded. */
  fileId: string | null;
  at: string;
  device: 'mobile' | 'tablet' | 'desktop' | 'unknown';
  browser: string | null;
  os: string | null;
  /** Truncated (/24 or /48). */
  ip: string | null;
}

export interface DeliveryView {
  id: string;
  channel: DeliveryChannel;
  recipient: DeliveryRecipient;
  recipientName: string | null;
  /** E-mail, phone or group link (masked for WhatsApp numbers is not needed: the team already sees the registry). */
  to: string;
  files: { id: string; name: string | null }[];
  sentAt: string;
  sentByName: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedByName: string | null;
  status: DeliveryStatus;
  events: DeliveryEventView[];
}

/** POST /tasks/:id/deliveries → the delivery, the link and, for WhatsApp, where to open it with the message. */
export interface DeliveryCreated {
  delivery: DeliveryView;
  url: string;
  /** The text filled from the template (WhatsApp: to paste; e-mail: what was sent). */
  message: string;
  /** WhatsApp: `https://wa.me/<number>?text=…` or the group's invite link (the message goes to the clipboard). */
  openUrl: string | null;
}

/** GET /public/deliveries/:token — the page the client opens. */
export interface PublicDelivery {
  officeName: string;
  clientName: string;
  title: string;
  competence: string | null;
  expiresAt: string;
  files: { id: string; name: string; sizeBytes: number; contentType: string }[];
}

export const DELIVERY_AUDIT_ACTIONS = {
  created: 'delivery.created',
  revoked: 'delivery.revoked',
  templatesUpdated: 'delivery.templates_updated',
} as const;

/** Fills the keys of a template (unknown keys stay as written). */
export function fillDeliveryTemplate(template: string, values: Partial<Record<DeliveryPlaceholder, string>>): string {
  return template.replace(/\{[a-z]+\}/g, (key) => values[key as DeliveryPlaceholder] ?? key);
}
