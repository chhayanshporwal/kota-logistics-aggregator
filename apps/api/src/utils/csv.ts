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

export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses a CSV string (stripping UTF-8 BOM and blank lines) into trimmed
 * header-keyed records using 1-based file row numbers.
 */
export function parseCsvRecords(csvContent: string): {
  headers: string[];
  records: Array<{ rowNumber: number; data: Record<string, string> }>;
} {
  const lines = csvContent
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { headers: [], records: [] };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  const records: Array<{ rowNumber: number; data: Record<string, string> }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const data: Record<string, string> = {};
    headers.forEach((h, idx) => {
      data[h] = cells[idx] ?? '';
    });
    records.push({ rowNumber: i + 1, data });
  }

  return { headers, records };
}
