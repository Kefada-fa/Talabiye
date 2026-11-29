import { isLang, type Lang } from "@/lib/i18n/owner-text";

/**
 * The customer's language on one shop: their choice (switcher cookie
 * "sf_lang", scoped to the shop's pages) if the shop offers it, else the
 * shop's main language. Safe for server AND client code.
 *
 * 10.3 uses it for ownerText(…, lang, shop.defaultLanguage) and the page
 * direction (Arabic = rtl); checkout saves it on the order.
 */
export const LANG_COOKIE = "sf_lang";

export function pickShopLanguage(
  shop: { languages: Lang[]; defaultLanguage: Lang },
  wanted: string | null | undefined,
): Lang {
  return isLang(wanted) && shop.languages.includes(wanted) ? wanted : shop.defaultLanguage;
}

export const langDir = (lang: Lang): "ltr" | "rtl" => (lang === "ar" ? "rtl" : "ltr");

/** The switcher shows only when the shop offers more than one language. */
export const showLanguageSwitcher = (shop: { languages: Lang[] }) => shop.languages.length > 1;
