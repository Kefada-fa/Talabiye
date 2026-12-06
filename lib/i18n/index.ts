import { en, type Dictionary } from "./en";

/**
 * The active dictionary. English only for now.
 * Later: choose by locale (e.g. from the URL or a cookie) and return
 * ar / fr dictionaries with the same shape.
 */
export function getDictionary(): Dictionary {
  return en;
}

/** Shortcut used by components. */
export const t: Dictionary = en;

/** Replaces {placeholders} in a text: fill("Hi {name}", { name: "Rania" }). */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * Plural forms: a dictionary entry { one: "{n} round", other: "{n} rounds" }.
 * The language's own rules pick the form (Arabic will add zero / two / few /
 * many; French treats 0 and 1 as "one"). {n} and any other values are filled.
 */
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
const rules = new Map<string, Intl.PluralRules>();
export function plural(n: number, forms: Plural, values: Record<string, string | number> = {}, locale = "en"): string {
  let r = rules.get(locale);
  if (!r) rules.set(locale, (r = new Intl.PluralRules(locale)));
  return fill(forms[r.select(n)] ?? forms.other, { n, ...values });
}

export type { Dictionary };
