"use server";

import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { getShopLanguage } from "@/lib/storefront/shop-language-server";
import { accountToken, ip } from "@/lib/account/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeLebanesePhone } from "@/lib/phone";

const E = t.backInStock.errors;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WaitResult = { ok: true; already: boolean } | { ok: false; error: string };

/**
 * Step 14.4 "Tell me when it's back" (public). Spam trap first, then the SERVER-ONLY stock_wait_add (admin client):
 * it checks the shop's setting, that the item / option is really sold out, the phone (+961 mobile) and the limits
 * (60 / hour per connection, 10 / day per phone). A device signed in to My account adds its email account.
 */
export async function askBackInStockAction(slug: string, productId: string, variantId: string | null, phone: string, website: string): Promise<WaitResult> {
  if (website) return { ok: true, already: false }; // a bot: say yes, save nothing
  if (typeof slug !== "string" || !UUID.test(productId) || (variantId !== null && !UUID.test(variantId))) return { ok: false, error: E.generic };
  if (!normalizeLebanesePhone(typeof phone === "string" ? phone : "")) return { ok: false, error: E.phone };
  const shop = await getShopBySlug(slug);
  const admin = createAdminClient();
  if (!shop || !admin) return { ok: false, error: E.generic };
  const { data, error } = await admin.rpc("stock_wait_add", {
    p_shop: shop.id, p_product: productId, p_variant: variantId, p_phone: phone,
    p_account_token: await accountToken(), p_lang: await getShopLanguage(shop), p_ip: await ip(),
  });
  if (error) {
    const m = error.message;
    if (m.includes("stock_wait_phone")) return { ok: false, error: E.phone };
    if (m.includes("stock_wait_in_stock")) return { ok: false, error: E.in_stock };
    if (m.includes("stock_wait_off")) return { ok: false, error: E.off };
    if (m.includes("rate_limited")) return { ok: false, error: E.busy };
    if (!m.includes("stock_wait_item")) console.error("[back in stock]", m);
    return { ok: false, error: E.generic };
  }
  return { ok: true, already: (data as { already?: boolean })?.already === true };
}
