// CSV cells of the task report export (spec §14.2): `;` separator, quotes when needed and no formula
// injection — a value starting with = + - @, a tab or CR gets a leading ' (like Effy). Pure.

/** A CSV cell: quoted when needed; a leading = + - @ tab or CR (after any spaces) gets a ' (no formula injection). */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Leading spaces too: spreadsheets trim them and still evaluate ` =HYPERLINK(…)`.
  if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  // A formula start after a comma or semicolon inside the cell gets a ' too: opened with the other
  // separator, that piece becomes a cell of its own (audit 13/12/2026, W13-1).
  text = text.replace(/([,;]\s*)(?=[=+@\t\r]|-\S)/g, "$1'");
  return /[;,"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
