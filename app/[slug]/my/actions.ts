"use server";

import { cookies } from "next/headers";
import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug } from "@/lib/storefront/data";
import { hasHtmlTag } from "@/lib/storefront/safety";
import { MY_COOKIE, myCookieOptions, myDevice } from "@/lib/storefront/my-orders";

/*
 * My orders actions (Step 11 C3): the shop comes from the address, the
 * customer ONLY from this phone's remembered device (server-only functions
 * check it again). Nothing here trusts an id the browser sends except the
 * saved address's own id, which must belong to that customer.
 */
const M = t.my;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type MyActionResult = { ok: true } | { ok: false; error: string };

async function setup(slug: string) {
  const shop = typeof slug === "string" ? await getShopBySlug(slug) : null;
  const device = await myDevice();
  const admin = createAdminClient();
  return shop && device && admin ? { shop, device, admin } : null;
}

/** "Forget this phone": the device row goes, the cookie goes. */
export async function forgetPhoneAction(slug: string): Promise<MyActionResult> {
  const s = await setup(slug);
  if (s) {
    const { error } = await s.admin.rpc("my_forget", { p_shop_id: s.shop.id, p_device: s.device });
    if (error) {
      console.error("[my] forget:", error.message);
      return { ok: false, error: M.error };
    }
    (await cookies()).set(MY_COOKIE, "", myCookieOptions(s.shop.base, 0));
  }
  return { ok: true };
}

export type AddressInput = { label: string; street: string; building: string; floor: string; apartment: string; details: string; landmark: string };
const LIMITS: Record<keyof AddressInput, number> = { label: 40, street: 200, building: 60, floor: 30, apartment: 30, details: 500, landmark: 120 };

export async function saveAddressAction(slug: string, id: string, input: AddressInput): Promise<MyActionResult> {
  if (!UUID.test(id) || typeof input !== "object" || input === null) return { ok: false, error: M.error };
  const data: Record<string, string> = {};
  for (const k of Object.keys(LIMITS) as (keyof AddressInput)[]) {
    const v = typeof input[k] === "string" ? input[k].trim() : "";
    if (v.length > LIMITS[k] || hasHtmlTag(v)) return { ok: false, error: M.addressBad };
    data[k] = v;
  }
  const s = await setup(slug);
  if (!s) return { ok: false, error: M.gone };
  const { error } = await s.admin.rpc("my_save_address", { p_shop_id: s.shop.id, p_device: s.device, p_address_id: id, p_data: data });
  if (error) return { ok: false, error: /my_gone/.test(error.message) ? M.gone : M.error };
  return { ok: true };
}

export async function deleteAddressAction(slug: string, id: string): Promise<MyActionResult> {
  if (!UUID.test(id)) return { ok: false, error: M.error };
  const s = await setup(slug);
  if (!s) return { ok: false, error: M.gone };
  const { error } = await s.admin.rpc("my_delete_address", { p_shop_id: s.shop.id, p_device: s.device, p_address_id: id });
  if (error) return { ok: false, error: /my_gone/.test(error.message) ? M.gone : M.error };
  return { ok: true };
}
