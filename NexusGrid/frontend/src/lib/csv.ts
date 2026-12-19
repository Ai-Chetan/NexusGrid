// Shared CSV/export helpers used by Reports and Admin Oversight pages.

export function csvEscape(value: unknown): string {
  let raw = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  // Neutralise spreadsheet formula injection: a leading =,+,-,@,tab or CR
  // would execute as a formula when opened in Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(raw)) {
    raw = `'${raw}`;
  }
  if (raw.includes(',') || raw.includes('"')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

export function buildCsvSection(title: string, headers: string[], rows: unknown[][]): string {
  const lines = [title, headers.map(csvEscape).join(',')];
  rows.forEach((row) => lines.push(row.map(csvEscape).join(',')));
  lines.push('');
  return lines.join('\n');
}

export function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked a moment later: some browsers start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadCsv(sections: string[], fileName: string): void {
  // The byte-order mark makes Excel read the file as UTF-8 (₹, —, °, names in other scripts).
  triggerDownload(new Blob(['\uFEFF', sections.join('\n')], { type: 'text/csv;charset=utf-8;' }), fileName);
}
