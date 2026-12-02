// WhatsApp group invite links of the client's registry (owner, 02/12/2026).

/** A WhatsApp group invite link (`https://chat.whatsapp.com/<code>`), normalized; null when it is not one. */
export function whatsappGroupLink(value: string | null | undefined): string | null {
  const m = value?.trim().match(/^(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40})\/?$/);
  return m ? `https://chat.whatsapp.com/${m[1]}` : null;
}
