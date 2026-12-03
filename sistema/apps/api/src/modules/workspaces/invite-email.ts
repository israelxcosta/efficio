// The invite e-mail (owner, 03/12/2026): the same card as the delivery and daily e-mails — the office's
// mark, who invited, the role, an "Aceitar convite" button and the validity — with the full link under the
// card (trust: the person sees where it goes). Tables and inline styles; every value escaped.

import { escapeHtml, wordmarkOf } from '../deliveries/email';

export interface InviteEmailInput {
  officeName: string;
  /** Name given by whoever invited (null: no greeting by name). */
  name: string | null;
  invitedBy: string;
  roleLabel: string;
  url: string;
  validDays: number;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function inviteEmailText(e: InviteEmailInput): string {
  return `${e.name ? `Olá, ${e.name}.\n\n` : ''}${e.invitedBy} convidou você para fazer parte da equipe ${e.officeName} como ${e.roleLabel}.\n\nPara aceitar, acesse (válido por ${e.validDays} dias):\n${e.url}`;
}

export function inviteEmailHtml(e: InviteEmailInput): string {
  const office = escapeHtml(e.officeName);
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Convite para a equipe ${office}</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f4f7;">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e4e7ec;border-radius:18px;">
        <tr><td style="padding:30px;">
          <div style="font:800 26px/1 ${FONT};color:#152b61;letter-spacing:-0.5px;">${escapeHtml(wordmarkOf(e.officeName))}<sup style="font-size:11px;font-weight:600;">&reg;</sup></div>
          <div style="margin-top:18px;font:700 12px/1.3 ${FONT};letter-spacing:1px;color:#1e3a80;text-transform:uppercase;">${office}</div>
          <div style="margin-top:6px;font:700 22px/1.25 ${FONT};color:#14171f;">${e.name ? `Olá, ${escapeHtml(e.name)}` : 'Olá!'}</div>
          <div style="margin-top:14px;font:400 14.5px/1.6 ${FONT};color:#1d2330;">
            <strong>${escapeHtml(e.invitedBy)}</strong> convidou você para fazer parte da equipe <strong>${office}</strong> no sistema do escritório.
          </div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;border:1px solid #e4e7ec;border-radius:14px;border-collapse:separate;">
            <tr>
              <td style="padding:13px 16px;font:400 12.5px/1.4 ${FONT};color:#5b616b;">Acesso</td>
              <td align="right" style="padding:13px 16px;font:600 14px/1.35 ${FONT};color:#14171f;">${escapeHtml(e.roleLabel)}</td>
            </tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;">
            <tr><td style="border-radius:12px;background:#1e3a80;">
              <a href="${escapeHtml(e.url)}" style="display:inline-block;padding:13px 22px;font:600 15px/1 ${FONT};color:#ffffff;text-decoration:none;border-radius:12px;">Aceitar convite</a>
            </td></tr>
          </table>
          <div style="margin-top:18px;font:italic 400 12px/1.4 ${FONT};color:#5b616b;">Válido por ${e.validDays} dias</div>
        </td></tr>
      </table>
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
        <tr><td style="padding:18px 8px 0;font:400 12px/1.6 ${FONT};color:#6b7079;">
          Se o botão não funcionar, acesse:<br>
          <a href="${escapeHtml(e.url)}" style="color:#1e3a80;word-break:break-all;">${escapeHtml(e.url)}</a>
          <div style="margin-top:14px;">Não esperava este convite? Ignore este e-mail.</div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
