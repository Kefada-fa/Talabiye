/**
 * Search that matches how people type, in Arabic and Latin letters:
 *  - lower case, accents removed (é → e, ç → c)
 *  - Arabic: vowel marks (tashkeel) and tatweel removed; أ إ آ ٱ → ا;
 *    ة → ه; ى → ي; ؤ → و; ئ → ي; Arabic-Indic digits → 0-9
 * Customer-typed texts are always SAVED as typed — this is only for
 * comparing.
 */
export function normalizeSearch(input: string): string {
  return (input ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // Latin accents
    .replace(/[ً-ٰٟۖ-ۭ]/g, "") // Arabic vowel marks
    .replace(/ـ/g, "") // tatweel
    .replace(/[آأإٱ]/g, "ا") // أ إ آ ٱ → ا
    .replace(/ة/g, "ه") // ة → ه
    .replace(/ى/g, "ي") // ى → ي
    .replace(/ؤ/g, "و") // ؤ → و
    .replace(/ئ/g, "ي") // ئ → ي
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // ٠-٩
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)) // ۰-۹
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Does any of the texts contain the query (after normalizing both)? */
export function matchesSearch(query: string, ...texts: (string | null | undefined)[]): boolean {
  const q = normalizeSearch(query);
  if (!q) return true;
  return texts.some((t) => !!t && normalizeSearch(t).includes(q));
}
