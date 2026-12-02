// The delivery e-mail (owner, 02/12/2026): the same card as the page the client opens — the office's mark,
// the task, the client and competence, the message of the template, each file with a "Baixar" button and
// the validity — plus the full address of the office's link under the card (trust: the client sees where
// it goes). HTML made of tables and inline styles (what e-mail clients render); every value escaped. The
// "Baixar" buttons open the office's page (`?baixar=<id>`), which starts the download: scanners that
// follow links in e-mails never count as a download (they do not run the page).

export interface DeliveryEmailInput {
  officeName: string;
  title: string;
  clientName: string;
  competence: string | null;
  /** The template's text, filled ("Olá, Padaria Aurora…"). */
  message: string;
  /** The template's signature, filled. */
  signature: string;
  pageUrl: string;
  /** "01/01/2027" */
  expires: string;
  files: { id: string; name: string; sizeBytes: number }[];
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** `efficio` from "Efficio Contabilidade": the mark shown on top of the card. */
export function wordmarkOf(officeName: string): string {
  return (officeName.trim().split(/\s+/)[0] ?? officeName).toLowerCase();
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const lines = (text: string) => escapeHtml(text).replace(/\r?\n/g, '<br>');

export function deliveryEmailHtml(e: DeliveryEmailInput): string {
  const sub = [e.clientName, e.competence].filter(Boolean).join(' · ');
  const fileRows = e.files
    .map(
      (f, i) => `
          <tr>
            <td style="padding:13px 16px;${i ? 'border-top:1px solid #e4e7ec;' : ''}">
              <div style="font:600 14px/1.35 ${FONT};color:#14171f;word-break:break-all;">${escapeHtml(f.name)}</div>
              <div style="font:400 12.5px/1.4 ${FONT};color:#5b616b;">${formatSize(f.sizeBytes)}</div>
            </td>
            <td align="right" style="padding:13px 16px;${i ? 'border-top:1px solid #e4e7ec;' : ''}white-space:nowrap;">
              <a href="${escapeHtml(`${e.pageUrl}?baixar=${f.id}`)}" style="display:inline-block;border:1px solid #d0d5dd;border-radius:10px;padding:7px 12px;font:600 13px/1 ${FONT};color:#14171f;text-decoration:none;">&#8615;&nbsp;Baixar</a>
            </td>
          </tr>`,
    )
    .join('');
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(e.title)}</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(`${e.title}${sub ? ` · ${sub}` : ''}`)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f4f7;">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e4e7ec;border-radius:18px;">
        <tr><td style="padding:30px;">
          <div style="font:800 26px/1 ${FONT};color:#152b61;letter-spacing:-0.5px;">${escapeHtml(wordmarkOf(e.officeName))}<sup style="font-size:11px;font-weight:600;">&reg;</sup></div>
          <div style="margin-top:18px;font:700 12px/1.3 ${FONT};letter-spacing:1px;color:#1e3a80;text-transform:uppercase;">${escapeHtml(e.officeName)}</div>
          <div style="margin-top:6px;font:700 22px/1.25 ${FONT};color:#14171f;">${escapeHtml(e.title)}</div>
          ${sub ? `<div style="margin-top:2px;font:400 14px/1.4 ${FONT};color:#5b616b;">${escapeHtml(sub)}</div>` : ''}
          ${e.message.trim() ? `<div style="margin-top:18px;font:400 14.5px/1.6 ${FONT};color:#1d2330;">${lines(e.message.trim())}</div>` : ''}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;border:1px solid #e4e7ec;border-radius:14px;border-collapse:separate;">${fileRows}
          </table>
          <div style="margin-top:18px;font:400 12.5px/1.4 ${FONT};color:#5b616b;">Disponível até ${escapeHtml(e.expires)}</div>
        </td></tr>
      </table>
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
        <tr><td style="padding:18px 8px 0;font:400 12px/1.6 ${FONT};color:#6b7079;">
          Se o botão não funcionar, acesse:<br>
          <a href="${escapeHtml(e.pageUrl)}" style="color:#1e3a80;word-break:break-all;">${escapeHtml(e.pageUrl)}</a>
          ${e.signature.trim() ? `<div style="margin-top:14px;">${lines(e.signature.trim())}</div>` : ''}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** The text alternative: the message, the files, the link with its validity and the signature. */
export function deliveryEmailText(e: DeliveryEmailInput): string {
  const parts = [e.message.trim()];
  if (!e.message.includes(e.pageUrl)) {
    parts.push(`Arquivos:\n${e.files.map((f) => `• ${f.name}`).join('\n')}`);
    parts.push(`Para baixar, acesse (disponível até ${e.expires}):\n${e.pageUrl}`);
  }
  if (e.signature.trim()) parts.push(`--\n${e.signature.trim()}`);
  return parts.filter(Boolean).join('\n\n');
}
