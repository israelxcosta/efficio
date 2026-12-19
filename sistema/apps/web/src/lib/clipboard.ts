import { onlyDigits } from '@effinance/shared';

/** Copies text; falls back to a hidden textarea where the Clipboard API is blocked (iframes). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

/**
 * Owner's rule (19/12/2026): a numeric datum of the system (CPF/CNPJ, registrations, phone, CEP, digitable
 * line, our number, branch/account) is copied with its digits only, never dots, slashes or dashes. Links,
 * e-mails and texts keep `copyText`. Nothing to copy (no digit): false.
 */
export async function copyDigits(value: string | null | undefined): Promise<boolean> {
  const digits = onlyDigits(value);
  return digits ? copyText(digits) : false;
}
