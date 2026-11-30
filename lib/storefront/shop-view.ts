import "server-only";
import { cache } from "react";
import { getShopBySlug } from "./data";
import type { ResolvedPalette } from "./palette";
import { getShopLanguage } from "./shop-language-server";
import { getShopCurrency } from "./currency-server";
import type { Currency } from "./currency";
import { langDir } from "./shop-language";
import { currentThemePreview, type ThemePreview } from "./theme-preview";
import { resolveShopPalette, type ThemeSettings } from "./theme-settings";
import type { ThemeId } from "./themes";
import type { StoreShop } from "./types";
import type { Reader } from "./view";

export type ShopView = {
  shop: StoreShop;
  theme: ThemeId; // the saved theme, or the owner's private preview
  settings: ThemeSettings;
  palette: ResolvedPalette;
  preview: ThemePreview | null;
  reader: Reader; // customer's language + the shop's main language
  dir: "ltr" | "rtl";
  currency: Currency; // price display: usd (default) or lbp (≈, display only)
};

/**
 * Everything about HOW a shop page looks, for this request: one call shared
 * by the layout and the page (cache()).
 */
export const getShopView = cache(async (slug: string): Promise<ShopView | null> => {
  const shop = await getShopBySlug(slug);
  if (!shop) return null;
  const [preview, lang, currency] = await Promise.all([currentThemePreview(shop.id), getShopLanguage(shop), getShopCurrency(shop.lbpRate)]);
  const theme = preview?.theme ?? shop.theme;
  const settings = preview?.settings ?? shop.themeSettings;
  return {
    shop,
    theme,
    settings,
    palette: resolveShopPalette(theme, settings).palette,
    preview,
    reader: { lang, def: shop.defaultLanguage },
    dir: langDir(lang),
    currency,
  };
});
