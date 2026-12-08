/**
 * CSV for spreadsheets (Excel / Google Sheets). Every cell is quoted; a cell
 * that starts like a formula (= + - @ tab) gets a ' in front so a sheet never
 * runs it — plain numbers like -3.00 stay as they are. Starts with a BOM so
 * Excel reads Arabic names correctly.
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rows: unknown[][]): string {
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
