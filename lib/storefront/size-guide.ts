/**
 * Size guide (optional), per item OR per collection — the item's own wins.
 * A small text table (first row = headings) or a photo, plus a short note.
 * Shown as "<Option> guide" (e.g. "Size guide", "Ring size guide") next to
 * the option it belongs to on the item page. Same rules as the database
 * (private.size_guide_ok): plain text, limits, own folder for photos.
 */
import { t, fill } from "../i18n";
import { hasHtmlTag } from "./safety";

export const GUIDE_LIMITS = { rows: 12, cols: 6, cell: 30, note: 200, option: 50 } as const;

export type SizeGuide =
  | { kind: "table"; option: string | null; rows: string[][]; note: string | null }
  | { kind: "photo"; option: string | null; photo: string; note: string | null };

const s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const opt = (x: unknown, max: number) => (s(x) ? s(x).slice(0, max) : null);

/** Whatever is saved → a clean guide, or null (none / broken). */
export function readSizeGuide(raw: unknown): SizeGuide | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const option = opt(o.option, GUIDE_LIMITS.option);
  const note = opt(o.note, GUIDE_LIMITS.note);
  if (o.kind === "photo") {
    const photo = s(o.photo);
    return photo ? { kind: "photo", option, photo, note } : null;
  }
  if (o.kind === "table" && Array.isArray(o.rows)) {
    const rows = o.rows
      .filter(Array.isArray)
      .slice(0, GUIDE_LIMITS.rows)
      .map((r) => (r as unknown[]).slice(0, GUIDE_LIMITS.cols).map((c) => s(c).slice(0, GUIDE_LIMITS.cell)));
    return rows.length ? { kind: "table", option, rows, note } : null;
  }
  return null;
}

/** For saving: empty rows / columns at the end are dropped; null when nothing is left. */
export function cleanSizeGuide(g: SizeGuide | null): SizeGuide | null {
  if (!g) return null;
  if (g.kind === "photo") return g.photo ? { ...g, option: g.option?.trim() || null, note: g.note?.trim() || null } : null;
  let rows = g.rows.map((r) => r.map((c) => c.trim()));
  rows = rows.filter((r) => r.some(Boolean));
  const width = Math.max(0, ...rows.map((r) => r.reduce((w, c, i) => (c ? i + 1 : w), 0)));
  rows = rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  return rows.length && width ? { kind: "table", option: g.option?.trim() || null, rows, note: g.note?.trim() || null } : null;
}

/** Problems (empty = fine). `folder` = where its photo must be ("<shop>/<item>" or "<shop>"). */
export function sizeGuideProblems(g: SizeGuide | null, folder: string): string[] {
  const e = t.backoffice.sizeGuide.errors;
  const out: string[] = [];
  if (!g) return out;
  const text = (x: string | null, max: number) => {
    if (!x) return;
    if (x.length > max) out.push(fill(e.tooLong, { max }));
    if (hasHtmlTag(x)) out.push(e.html);
  };
  text(g.option, GUIDE_LIMITS.option);
  text(g.note, GUIDE_LIMITS.note);
  if (g.kind === "table") {
    if (g.rows.length > GUIDE_LIMITS.rows || g.rows.some((r) => r.length > GUIDE_LIMITS.cols)) out.push(fill(e.tooBig, { rows: GUIDE_LIMITS.rows, cols: GUIDE_LIMITS.cols }));
    g.rows.flat().forEach((c) => text(c, GUIDE_LIMITS.cell));
  } else if (!new RegExp(`^${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/sizeguide-[A-Za-z0-9-]{1,64}\\.(webp|jpg|png)$`).test(g.photo)) {
    out.push(e.photo);
  }
  return [...new Set(out)];
}

/** The guide an item shows: its own, else its collection's. */
export function guideFor(own: SizeGuide | null, collection: string | null, byCollection: Map<string, SizeGuide>): SizeGuide | null {
  return own ?? (collection ? (byCollection.get(collection.toLowerCase()) ?? null) : null);
}

/** Which option heading gets the "… guide" link: the guide's option (any
 *  letter case), else the item's first option; null = no options. */
export function guideOption(g: SizeGuide, optionNames: string[]): string | null {
  const want = g.option?.toLowerCase();
  return optionNames.find((n) => n.toLowerCase() === want) ?? optionNames[0] ?? null;
}

/** "Size guide", "Ring size guide" — uses the option's own name. */
export const guideTitle = (option: string | null) => (option ? fill(t.product.sizeGuide, { option }) : t.product.sizeGuideDefault);
