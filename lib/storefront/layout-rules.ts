/**
 * Trust badge layout by count (never a row of 2 + 1 alone):
 *   1 → one full-width row · 2 or 4 → 2 per row · 3, 5, 6, 7+ → 3 per row
 *   on phones (icon ABOVE the text). Computers (wide): all on one row, max 6.
 */
export function badgeColumns(n: number, wide: boolean): number {
  if (wide) return Math.min(Math.max(n, 1), 6);
  if (n <= 1) return 1;
  if (n === 2 || n === 4) return 2;
  return 3;
}
