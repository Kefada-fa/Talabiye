/**
 * Owner-typed texts in the customer's language — ONE helper for every
 * field, so pages never need to know how a field is stored:
 *
 *  1. Older text columns (shop name, item name, description, policy…):
 *     the column holds the shop's DEFAULT language, and the row's
 *     `translations` column holds the others:
 *        { ar: { name: "…" }, fr: { name: "…" }, _auto: { fr: ["name"] } }
 *     → ownerText({ base: row.name, translations: row.translations, field: "name" }, lang, shopDefault)
 *
 *  2. Newer fields stored directly per language: { en: "…", ar: "…", fr: "…" }
 *     → ownerText(row.about_text, lang, shopDefault)
 *
 * An empty language falls back to the shop's default language, then to any
 * language that has text — never blank when some text exists.
 *
 * Later "auto-translate": `_auto` marks machine-translated fields, so the
 * page can label them ("Translated automatically") and the owner can fix
 * them. Nothing translates automatically yet.
 */
export const LANGUAGES = ["en", "ar", "fr"] as const;
export type Lang = (typeof LANGUAGES)[number];

export type Localized = Partial<Record<Lang, string>>;
export type Translations = Partial<Record<Lang, Record<string, string>>> & { _auto?: Partial<Record<Lang, string[]>> };

/** A column + its translations (shape 1). */
export type ColumnText = { base: string | null | undefined; translations?: Translations | null; field: string };

export type OwnerTextSource = ColumnText | Localized | string | null | undefined;

export const isLang = (x: unknown): x is Lang => typeof x === "string" && (LANGUAGES as readonly string[]).includes(x);

const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function isColumnText(x: OwnerTextSource): x is ColumnText {
  return typeof x === "object" && x !== null && "field" in x && "base" in x;
}

/** Text of a field in `lang`, falling back to `defaultLang` (then any). */
export function ownerText(source: OwnerTextSource, lang: Lang, defaultLang: Lang = "en"): string {
  if (source === null || source === undefined) return "";
  if (typeof source === "string") return source.trim();

  if (isColumnText(source)) {
    const base = clean(source.base);
    if (lang === defaultLang) return base;
    return clean(source.translations?.[lang]?.[source.field]) || base;
  }

  const map = source as Localized;
  return clean(map[lang]) || clean(map[defaultLang]) || LANGUAGES.map((l) => clean(map[l])).find(Boolean) || "";
}

/** Was this field machine-translated (for the future "Translated" label)? */
export function isAutoTranslated(source: OwnerTextSource, lang: Lang): boolean {
  return isColumnText(source) && !!source.translations?._auto?.[lang]?.includes(source.field);
}

/** For forms that edit English only for now: set the English value, keep the others. */
export function withText(source: Localized | null | undefined, lang: Lang, value: string): Localized | null {
  const next: Localized = { ...(source ?? {}) };
  if (value.trim()) next[lang] = value;
  else delete next[lang];
  return Object.keys(next).length > 0 ? next : null;
}
