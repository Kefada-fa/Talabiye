"use server";

import { refresh } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { shopOrderTypes, validateLoyalty, type LoyaltyForm } from "@/lib/loyalty/rules";
import type { SaveResult } from "@/lib/settings/types";
import { readCustomers, readHistory, type LoyaltyCustomers, type LoyaltyHistory } from "@/lib/loyalty/customers";
import { validateGame, type GameForm } from "@/lib/loyalty/game";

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

/** Settings → Loyalty → Game (owners; loyalty_save_game checks everything again, all or nothing). */
export async function saveGameAction(form: GameForm): Promise<SaveResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return { ok: false, error: s.errors.notOwner };
  const shopId = ctx.current.id;
  const supabase = await createClient();
  const [{ data: products }, { data: rest }, { data: loy }] = await Promise.all([
    supabase.from("products").select("id, kind").eq("shop_id", shopId),
    supabase.from("shop_restaurant_settings").select("restaurant_on, dine_in_on").eq("shop_id", shopId).maybeSingle(),
    supabase.from("shop_loyalty_settings").select("kind").eq("shop_id", shopId).maybeSingle(),
  ]);
  const checked = validateGame(form, {
    productIds: new Set(((products ?? []) as { id: string; kind: string }[]).filter((p) => p.kind !== "deal").map((p) => p.id)),
    types: shopOrderTypes(!!(rest?.restaurant_on && rest?.dine_in_on)),
    loyaltyOn: !!loy && loy.kind !== "off",
  });
  if (!checked.value) {
    const first = Object.values(checked.errors)[0];
    return { ok: false, error: first ?? s.errors.fixFields, fieldErrors: checked.errors };
  }
  const { error } = await supabase.rpc("loyalty_save_game", { p_shop_id: shopId, p_game: checked.value.game, p_prizes: checked.value.prizes });
  if (error) {
    console.error("[loyalty game]", error.code, error.message);
    if (error.code === "42501") return { ok: false, error: s.errors.notOwner };
    return { ok: false, error: error.code === "22023" ? error.message : s.errors.generic };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------
// Part 3: Customers with rewards (members read; OWNERS adjust). The shop always comes from the
// dashboard context; the database checks membership / ownership again.
// ---------------------------------------------------------------------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const C = t.backoffice.loyalty.customers;

export async function loyaltyCustomersAction(readyOnly: boolean, search: string): Promise<{ ok: true; data: LoyaltyCustomers } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: C.error };
  const q = typeof search === "string" ? search.trim().slice(0, 100) : "";
  const { data, error } = await (await createClient()).rpc("loyalty_customers", {
    p_shop_id: ctx.current.id, p_ready_only: readyOnly === true, p_search: q || null,
  });
  if (error) {
    console.error("[loyalty customers]", error.code, error.message);
    return { ok: false, error: C.error };
  }
  return { ok: true, data: readCustomers(data) };
}

export async function loyaltyHistoryAction(accountId: string): Promise<{ ok: true; data: LoyaltyHistory } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(accountId)) return { ok: false, error: C.error };
  const { data, error } = await (await createClient()).rpc("loyalty_customer_history", { p_shop_id: ctx.current.id, p_account: accountId });
  if (error) {
    console.error("[loyalty history]", error.code, error.message);
    return { ok: false, error: C.error };
  }
  return { ok: true, data: readHistory(data) };
}

/** Owners: + / − stamps or points with a reason (the database refuses below 0, staff, other shops). */
export async function loyaltyAdjustAction(accountId: string, qty: number, reason: string): Promise<SaveResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return { ok: false, error: s.errors.notOwner };
  const r = typeof reason === "string" ? reason.trim() : "";
  if (!UUID.test(accountId) || !Number.isInteger(qty) || qty === 0 || Math.abs(qty) > 10000) return { ok: false, error: s.errors.fixFields };
  if (r.length < 3 || r.length > 200) return { ok: false, error: t.backoffice.loyalty.customers.adjustReasonHint };
  const { error } = await (await createClient()).rpc("loyalty_adjust", { p_shop_id: ctx.current.id, p_account: accountId, p_qty: qty, p_reason: r });
  if (error) {
    console.error("[loyalty adjust]", error.code, error.message);
    if (error.code === "42501") return { ok: false, error: s.errors.notOwner };
    return { ok: false, error: error.code === "22023" ? error.message : s.errors.generic };
  }
  refresh(); // the customer page's rewards card shows the new number at once (S14-1)
  return { ok: true };
}
