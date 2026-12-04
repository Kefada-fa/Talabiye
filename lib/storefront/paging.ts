/**
 * "Load more" for item lists (pure, unit-tested): show `perLoad` items,
 * one more batch per press. Search, filters and sort always run on ALL
 * items first; only the drawing is cut. A new search / filter / sort
 * starts again at one batch.
 */
export function pageSlice<T>(list: T[], perLoad: number, loads: number): { items: T[]; shown: number; total: number; more: number } {
  const per = Math.max(1, Math.floor(perLoad));
  const shown = Math.min(list.length, per * Math.max(1, Math.floor(loads)));
  return { items: list.slice(0, shown), shown, total: list.length, more: Math.min(per, list.length - shown) };
}
