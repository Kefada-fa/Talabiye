"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { shopOrderTypes, validateLoyalty, type LoyaltyForm } from "@/lib/loyalty/rules";
import type { SaveResult } from "@/lib/settings/types";

const s = t.backoffice.settings;

/** Settings → Loyalty, ONE "Save changes" (owners; the database checks everything again). */
export async function saveLoyaltyAction(form: LoyaltyForm): Promise<SaveResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return { ok: false, error: s.errors.notOwner };
  const shopId = ctx.current.id;
  const supabase = await createClient();
  const [{ data: products }, { data: rest }] = await Promise.all([
    supabase.from("products").select("id").eq("shop_id", shopId),
    supabase.from("shop_restaurant_settings").select("restaurant_on, dine_in_on").eq("shop_id", shopId).maybeSingle(),
  ]);
  const checked = validateLoyalty(form, {
    productIds: new Set(((products ?? []) as { id: string }[]).map((p) => p.id)),
    types: shopOrderTypes(!!(rest?.restaurant_on && rest?.dine_in_on)),
  });
  if (!checked.value) {
    const first = Object.values(checked.errors)[0];
    return { ok: false, error: first ?? s.errors.fixFields, fieldErrors: checked.errors as Record<string, string> };
  }
  const { error } = await supabase.rpc("loyalty_save_settings", {
    p_shop_id: shopId, p_settings: checked.value.settings, p_rewards: checked.value.rewards,
  });
  if (error) {
    console.error("[loyalty]", error.code, error.message);
    if (error.code === "42501") return { ok: false, error: s.errors.notOwner };
    return { ok: false, error: error.code === "22023" ? error.message : s.errors.generic };
  }
  return { ok: true };
}
