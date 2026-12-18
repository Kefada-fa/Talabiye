/*
 * Step 14.5: the Settings search (pure, runs in the browser, unit-tested).
 * Looks in the place's title, its section, its card and its keywords (EN + AR), the same way as normalizeSearch
 * (Arabic letter variants, accents, Arabic digits). Every word typed must match a word: exactly, as the start of a
 * word, or with a small typo (1 letter for 4–6 letters, 2 from 7). Staff never see owner-only places; restaurant
 * places only show in Restaurant mode (and "shop" ones only outside it).
 */
import { t } from "@/lib/i18n";
import { normalizeSearch } from "@/lib/i18n/search";
import { SEARCH_ENTRIES, type SearchEntry } from "./search-registry";
import { SETTINGS_BASE, SETTINGS_SECTIONS, type SettingsSectionSlug } from "./sections";

export type SearchContext = { role: "owner" | "staff"; restaurantOn: boolean };
export type SearchResult = {
  kind: "section" | "card" | "field";
  entry: SearchEntry;
  title: string;
  /** "Settings › Delivery" style: the section's name. */
  where: string;
  href: string;
  score: number;
};

/** "backoffice.settings.ordering.minOrder" → its text in en.ts (null when the path is wrong). */
export function entryTitle(e: Pick<SearchEntry, "title">): string | null {
  let cur: unknown = t;
  for (const part of e.title.split(".")) {
    if (!cur || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === "string" ? cur : null;
}

const sectionLabel = (slug: SettingsSectionSlug) => SETTINGS_SECTIONS.find((s) => s.slug === slug)?.label ?? "";
/** Search words: "&" counts as "and" (S14-1); "/", "-", "·" and other punctuation only separate words. Same for query + titles. */
const words = (s: string) => normalizeSearch(s.replace(/&/g, " and ")).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Damerau-Levenshtein distance, stopping early above `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

/** How well one typed word matches a list of words: 3 exact / inside, 2 start of a word, 1 small typo, 0 none. */
function wordScore(q: string, hay: string[], joined: string): number {
  if (hay.includes(q)) return 3;
  if (q.length >= 3 && joined.includes(q)) return 3;
  if (hay.some((w) => w.startsWith(q))) return 2;
  if (q.length < 4) return 0;
  const max = q.length >= 7 ? 2 : 1;
  return hay.some((w) => distance(q, w.slice(0, q.length + max), max) <= max || distance(q, w, max) <= max) ? 1 : 0;
}

function allowed(e: SearchEntry, ctx: SearchContext): boolean {
  if (e.owner && ctx.role !== "owner") return false;
  if (e.only === "restaurant" && !ctx.restaurantOn) return false;
  if (e.only === "shop" && ctx.restaurantOn) return false;
  return true;
}

let cache: { entries: { entry: SearchEntry; kind: SearchResult["kind"]; title: string; where: string; titleWords: string[]; hay: string[]; joined: string }[] } | null = null;
function index() {
  if (cache) return cache;
  const sections = SETTINGS_SECTIONS.map((s) => ({
    entry: { id: `section:${s.slug}`, section: s.slug, title: "" } as SearchEntry,
    kind: "section" as const, title: s.label, where: t.backoffice.settings.title, extra: s.intro,
  }));
  const places = SEARCH_ENTRIES.map((e) => {
    const card = e.card ? SEARCH_ENTRIES.find((x) => x.id === e.card) : null;
    return {
      entry: e, kind: (e.card ? "field" : "card") as SearchResult["kind"], title: entryTitle(e) ?? e.id, where: sectionLabel(e.section),
      extra: `${card ? entryTitle(card) ?? "" : ""} ${e.kw ?? ""}`,
    };
  });
  cache = {
    entries: [...sections, ...places].map((x) => {
      const hay = words(`${x.title} ${x.where} ${x.extra}`);
      return { entry: x.entry, kind: x.kind, title: x.title, where: x.where, titleWords: words(x.title), hay, joined: hay.join(" ") };
    }),
  };
  return cache;
}

export function hrefOf(e: SearchEntry): string {
  return e.id.startsWith("section:") ? `${SETTINGS_BASE}/${e.section}` : `${SETTINGS_BASE}/${e.section}?find=${encodeURIComponent(e.id)}`;
}

export function searchSettings(query: string, ctx: SearchContext, limit = 8): SearchResult[] {
  const qs = words(query.slice(0, 80));
  if (qs.length === 0) return [];
  const out: SearchResult[] = [];
  for (const x of index().entries) {
    if (!allowed(x.entry, ctx)) continue;
    let score = 0;
    let ok = true;
    for (const q of qs) {
      const s = wordScore(q, x.hay, x.joined);
      if (s === 0) { ok = false; break; }
      score += s + (wordScore(q, x.titleWords, x.titleWords.join(" ")) > 0 ? 2 : 0);
    }
    if (!ok) continue;
    // A whole-title match first; sections and cards before their fields when the score is the same.
    if (words(x.title).join(" ") === qs.join(" ")) score += 5;
    score += x.kind === "field" ? 0 : 0.5;
    out.push({ kind: x.kind, entry: x.entry, title: x.title, where: x.where, href: hrefOf(x.entry), score });
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}

/** "Recently opened" (ids from localStorage) → results, dropping places this person can't see or that are gone. */
export function recentResults(ids: string[], ctx: SearchContext): SearchResult[] {
  const out: SearchResult[] = [];
  for (const id of ids) {
    const x = index().entries.find((e) => e.entry.id === id);
    if (!x || !allowed(x.entry, ctx)) continue;
    out.push({ kind: x.kind, entry: x.entry, title: x.title, where: x.where, href: hrefOf(x.entry), score: 0 });
  }
  return out;
}

/** One character as normalizeSearch would make it (without trimming), so matches can be marked in the ORIGINAL text. */
const charNorm = (c: string) => normalizeSearch(` ${c} `.replace(/\s/g, "\u0001")).replace(/\u0001/g, " ").slice(1, -1);

/** The title split into plain / matching parts (each typed word of 2+ letters marked where it appears). */
export function highlight(title: string, query: string): { text: string; hit: boolean }[] {
  const chars = [...title];
  const map: number[] = [];
  let norm = "";
  chars.forEach((c, i) => {
    const n = charNorm(c);
    for (let k = 0; k < n.length; k++) map.push(i);
    norm += n;
  });
  const hit = new Array(chars.length).fill(false);
  for (const q of words(query)) {
    if (q.length < 2) continue;
    let from = 0;
    for (;;) {
      const at = norm.indexOf(q, from);
      if (at < 0) break;
      for (let k = at; k < at + q.length; k++) hit[map[k]] = true;
      from = at + q.length;
    }
  }
  const out: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const last = out[out.length - 1];
    if (last && last.hit === hit[i]) last.text += c;
    else out.push({ text: c, hit: hit[i] });
  });
  return out;
}
