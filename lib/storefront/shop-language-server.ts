import "server-only";
import { cookies } from "next/headers";
import type { Lang } from "@/lib/i18n/owner-text";
import { LANG_COOKIE, pickShopLanguage } from "./shop-language";

/** The language this customer reads the shop in (server side). */
export async function getShopLanguage(shop: { languages: Lang[]; defaultLanguage: Lang }): Promise<Lang> {
  return pickShopLanguage(shop, (await cookies()).get(LANG_COOKIE)?.value);
}
