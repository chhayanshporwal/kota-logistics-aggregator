const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTING_RE = /[,"\n\r]/;

/**
 * Escapes a single CSV cell per RFC-4180 and neutralizes spreadsheet formula
 * injection (`=`, `+`, `-`, `@`, `\t`, `\r`) by prefixing with `'`.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let text = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }

  if (NEEDS_QUOTING_RE.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

/**
 * Serializes headers and rows into an RFC-4180 CSV string (`\r\n` line endings)
 * with formula-injection protection applied to every cell.
 */
export function serializeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  const lines: string[] = [headers.map(sanitizeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(sanitizeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
