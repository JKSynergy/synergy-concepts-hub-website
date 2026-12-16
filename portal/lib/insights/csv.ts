// CSV for the Insights exports (Client Acquisition, Phase 7, plan §10). Pure and unit-tested.
//
// Spreadsheet formula injection: a cell that starts with =, +, -, @, a tab or a carriage
// return can be run as a formula when the file is opened in Excel or Sheets. Such cells are
// prefixed with an apostrophe, which spreadsheets show as text. Numbers are written as
// numbers (a negative number is not text, so it is not prefixed).

const DANGEROUS_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let s = String(value);
  if (DANGEROUS_START.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** A complete CSV document with a byte-order mark (so Excel reads UTF-8) and CRLF line ends. */
export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return "﻿" + lines.join("\r\n") + "\r\n";
}
