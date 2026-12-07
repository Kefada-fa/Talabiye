"use server";

import { refresh } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import type { Localized } from "@/lib/i18n/owner-text";
import {
  CALORIES_MAX, DISH_BADGES, GOES_WITH_MAX, ITEM_ADDON_GROUPS_MAX, LEAVE_OUT_LEN, LEAVE_OUT_MAX, SERVES_MAX, SPICY_MAX,
  addonGroupPayload, addonGroupProblems, dealProblems, isDishBadge, type AddonGroupForm, type DealStepForm,
} from "@/lib/restaurant/menu";
import { ORDER_TYPES } from "@/lib/restaurant/order-type";
import { hasOpenHours } from "@/lib/restaurant/book-table";
import { getRestaurantSettings } from "@/lib/restaurant/data";
import { BUSY_MINUTES, readRestaurantSettings, restaurantProblems, restaurantRow, SLOT_MINUTES, type RestaurantForm } from "@/lib/restaurant/settings";

/*
 * Restaurant mode actions. Every action finds the CURRENT shop on the
 * server (never trusts a shop id from the browser), checks the role
 * (owners: settings, deleting groups, costs; members: the rest), checks
 * the input with the same rules as the form, and saves with the user's
 * own session — the database (RLS, functions, checks) blocks the rest a
 * second time.
 */
const r = t.backoffice.restaurant;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (x: unknown): x is string => typeof x === "string" && UUID.test(x);

export type RestaurantResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string = r.errors.generic): { ok: false; error: string } => ({ ok: false, error });

type Member = { supabase: Awaited<ReturnType<typeof createClient>>; shopId: string; isOwner: boolean };
async function member(): Promise<Member | null> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  return { supabase: await createClient(), shopId: ctx.current.id, isOwner: ctx.current.role === "owner" };
}

/** Friendly text for a database error (our own function messages are written for people). */
function dbError(error: { code?: string; message: string }) {
  console.error("[restaurant]", error.code, error.message);
  if (error.code === "42501") return fail(t.backoffice.settings.errors.notOwner);
  if (!/violates|duplicate key|syntax|invalid input|permission/i.test(error.message)) return fail(error.message);
  return fail();
}

async function ownProduct(m: Member, id: unknown): Promise<boolean> {
  if (!isUuid(id)) return false;
  const { data } = await m.supabase.from("products").select("id").eq("id", id).eq("shop_id", m.shopId).maybeSingle();
  return !!data;
}

// ------------------------------------------------------------- settings
const bool = (x: unknown) => x === true;
const intOrNull = (x: unknown): number | null | "bad" => {
  if (x === null || x === undefined || x === "") return null;
  const v = typeof x === "number" ? x : Number(x);
  return Number.isInteger(v) ? v : "bad";
};

/** Settings → Restaurant (owners). */
export async function saveRestaurantSettingsAction(input: unknown): Promise<RestaurantResult> {
  const m = await member();
  if (!m?.isOwner) return fail(t.backoffice.settings.errors.notOwner);
  const i = (input ?? {}) as Record<string, unknown>;
  const prepMin = intOrNull(i.prepMin);
  const prepMax = intOrNull(i.prepMax);
  const slotMax = intOrNull(i.slotMaxOrders);
  if (prepMin === "bad" || prepMax === "bad") return fail(r.errors.prep);
  if (slotMax === "bad") return fail(r.errors.slotMax);
  const slot = Number(i.slotMinutes);
  const form: RestaurantForm = {
    restaurantOn: bool(i.restaurantOn),
    addonsOn: bool(i.addonsOn),
    badgesOn: bool(i.badgesOn),
    upsellsOn: bool(i.upsellsOn),
    dealsOn: bool(i.dealsOn),
    hoursOrderingOn: bool(i.hoursOrderingOn),
    closedMode: i.closedMode === "none" ? "none" : "later",
    laterOn: bool(i.laterOn),
    slotMinutes: (SLOT_MINUTES as readonly number[]).includes(slot) ? (slot as RestaurantForm["slotMinutes"]) : 30,
    slotMaxOrders: slotMax,
    prepMin,
    prepMax,
    dineInOn: bool(i.dineInOn),
    dineInNoQr: bool(i.dineInNoQr),
    kitchenSoundOn: i.kitchenSoundOn !== false,
    kitchenScreenOn: bool(i.kitchenScreenOn),
    kitchenPrintOnConfirm: i.kitchenPrintOnConfirm !== false,
    cartUpsell: Array.isArray(i.cartUpsell) ? i.cartUpsell.filter(isUuid) : [],
    tableOkFirst: i.tableOkFirst !== false,
    tableRoundsMax: Number(i.tableRoundsMax),
    tableIdleHours: Number(i.tableIdleHours),
    tableHoldMinutes: Number(i.tableHoldMinutes),
    servicePct: Number(String(i.servicePct ?? "").replace(",", ".")),
    bookButtonOn: bool(i.bookButtonOn),
  };
  const problems = restaurantProblems(form);
  const first = Object.values(problems)[0];
  if (first) return fail(r.errors[first]);
  // "Book a table" sends a WhatsApp message inside opening hours: both must exist first.
  if (form.bookButtonOn) {
    const { shop } = await getRestaurantSettings(m.shopId);
    if (!shop.whatsapp || !hasOpenHours(shop.hours)) return fail(r.errors.bookNeeds);
  }
  const { data, error } = await m.supabase.from("shop_restaurant_settings").update(restaurantRow(form)).eq("shop_id", m.shopId).select("shop_id");
  if (error) return dbError(error);
  if (!data?.length) return fail(t.backoffice.settings.errors.notOwner);
  refresh();
  return { ok: true };
}

// ------------------------------------------------- quick controls (members)
export async function setBusyAction(minutes: number): Promise<RestaurantResult<{ until: string | null }>> {
  const m = await member();
  if (!m || !(BUSY_MINUTES as readonly number[]).includes(minutes)) return fail(r.quick.failed);
  const { data, error } = await m.supabase.rpc("set_busy", { p_shop_id: m.shopId, p_minutes: minutes });
  if (error) return dbError(error);
  refresh();
  return { ok: true, until: (data as string | null) ?? null };
}

export async function setPausedAction(on: boolean): Promise<RestaurantResult<{ paused: boolean }>> {
  const m = await member();
  if (!m) return fail(r.quick.failed);
  const { data, error } = await m.supabase.rpc("set_orders_paused", { p_shop_id: m.shopId, p_on: on === true });
  if (error) return dbError(error);
  refresh();
  return { ok: true, paused: data === true };
}

/** Prep time from the quick controls (owners: it's a setting). */
export async function setPrepAction(min: number | null, max: number | null): Promise<RestaurantResult> {
  const m = await member();
  if (!m?.isOwner) return fail(t.backoffice.settings.errors.notOwner);
  const { data: row } = await m.supabase.from("shop_restaurant_settings").select("*").eq("shop_id", m.shopId).maybeSingle();
  const form = { ...readRestaurantSettings(row as Record<string, unknown> | null), prepMin: min, prepMax: max };
  const p = restaurantProblems(form).prep;
  if (p) return fail(r.errors[p]);
  const { error } = await m.supabase.from("shop_restaurant_settings").update({ prep_min: min, prep_max: max }).eq("shop_id", m.shopId);
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

/** "Sold out today" for an item or an add-on option (members). */
export async function setSoldOutAction(kind: "item" | "option", id: string, on: boolean): Promise<RestaurantResult<{ until: string | null }>> {
  const m = await member();
  if (!m || (kind !== "item" && kind !== "option") || !isUuid(id)) return fail();
  const { data, error } = await m.supabase.rpc("set_sold_out_today", { p_kind: kind, p_id: id, p_on: on === true });
  if (error) return dbError(error);
  refresh();
  return { ok: true, until: (data as string | null) ?? null };
}

// ------------------------------------------------------------ add-on groups
/** Save one group (members; costs only from owners). Other languages of the names are kept. */
export async function saveAddonGroupAction(input: AddonGroupForm): Promise<RestaurantResult<{ id: string }>> {
  const m = await member();
  if (!m) return fail();
  const g: AddonGroupForm = {
    id: isUuid(input?.id) ? input.id : null,
    name: String(input?.name ?? ""),
    required: input?.required === true,
    min: Number(input?.min ?? 0) || 0,
    max: Number(input?.max ?? 1) || 1,
    options: (Array.isArray(input?.options) ? input.options : []).map((o) => ({
      id: isUuid(o?.id) ? o.id : null,
      name: String(o?.name ?? ""),
      price: String(o?.price ?? ""),
      ...(m.isOwner && o?.cost !== undefined ? { cost: String(o.cost ?? "") } : {}),
    })),
  };
  const problem = addonGroupProblems(g)[0];
  if (problem) return fail(r.addon.problems[problem]);
  // Names in other languages stay as they were.
  const names = new Map<string, Localized>();
  if (g.id) {
    const [{ data: grp }, { data: opts }] = await Promise.all([
      m.supabase.from("addon_groups").select("id, name").eq("id", g.id).eq("shop_id", m.shopId).maybeSingle(),
      m.supabase.from("addon_options").select("id, name").eq("group_id", g.id),
    ]);
    if (!grp) return fail();
    names.set(grp.id as string, grp.name as Localized);
    for (const o of (opts ?? []) as { id: string; name: Localized }[]) names.set(o.id, o.name);
  }
  const { data, error } = await m.supabase.rpc("save_addon_group", { p_shop_id: m.shopId, p_data: addonGroupPayload(g, names, m.isOwner) });
  if (error) return dbError(error);
  refresh();
  return { ok: true, id: data as string };
}

export async function deleteAddonGroupAction(id: string): Promise<RestaurantResult> {
  const m = await member();
  if (!m?.isOwner) return fail(t.backoffice.settings.errors.notOwner);
  if (!isUuid(id)) return fail();
  const { error } = await m.supabase.rpc("delete_addon_group", { p_group_id: id });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------ item menu card
export type ItemMenuInput = {
  dishBadges: string[];
  spicy: number;
  calories: string;
  serves: string;
  leaveOut: string[];
  kitchenNoteOn: boolean;
  availFrom: string;
  availTo: string;
  availMode: "hide" | "show";
  goesWith: string[];
  addonGroups: string[];
};

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const HTML = /<\s*\/?\s*[A-Za-z!]/;

export async function saveItemMenuAction(productId: string, input: ItemMenuInput): Promise<RestaurantResult> {
  const m = await member();
  if (!m || !(await ownProduct(m, productId))) return fail(t.backoffice.inventory.form.errors.notFound);
  const it = r.item.problems;
  const whole = (s: string, lo: number, hi: number) => (s.trim() === "" ? null : /^\d+$/.test(s.trim()) && Number(s) >= lo && Number(s) <= hi ? Number(s) : "bad");
  const calories = whole(String(input?.calories ?? ""), 0, CALORIES_MAX);
  if (calories === "bad") return fail(it.calories);
  const serves = whole(String(input?.serves ?? ""), 1, SERVES_MAX);
  if (serves === "bad") return fail(it.serves);
  const from = String(input?.availFrom ?? "");
  const to = String(input?.availTo ?? "");
  if ((from === "") !== (to === "") || (from && (!TIME.test(from) || !TIME.test(to) || from === to))) return fail(it.hours);
  const leave = (Array.isArray(input?.leaveOut) ? input.leaveOut : []).map((x) => String(x).trim()).filter(Boolean);
  if (leave.length > LEAVE_OUT_MAX || leave.some((x) => x.length > LEAVE_OUT_LEN || HTML.test(x))) return fail(it.leaveOut);
  const badges = [...new Set((Array.isArray(input?.dishBadges) ? input.dishBadges : []).filter(isDishBadge))];
  const spicy = Math.min(SPICY_MAX, Math.max(0, Math.round(Number(input?.spicy) || 0)));
  const goes = [...new Set((Array.isArray(input?.goesWith) ? input.goesWith : []).filter(isUuid))].filter((x) => x !== productId).slice(0, GOES_WITH_MAX);
  const groups = [...new Set((Array.isArray(input?.addonGroups) ? input.addonGroups : []).filter(isUuid))].slice(0, ITEM_ADDON_GROUPS_MAX);

  // Leave-out names: keep the other languages of names that didn't change.
  const { data: before } = await m.supabase.from("products").select("leave_out").eq("id", productId).maybeSingle();
  const old = (Array.isArray(before?.leave_out) ? before.leave_out : []) as Localized[];
  const leaveOut = leave.map((en) => ({ ...(old.find((o) => (o.en ?? "").trim() === en) ?? {}), en }));

  const { error } = await m.supabase.rpc("save_item_menu", {
    p_product_id: productId,
    p_data: {
      dish_badges: badges.filter((b) => (DISH_BADGES as readonly string[]).includes(b)),
      spicy,
      calories,
      serves,
      leave_out: leaveOut,
      kitchen_note_on: input?.kitchenNoteOn === true,
      avail_from: from || null,
      avail_to: to || null,
      avail_mode: input?.availMode === "show" ? "show" : "hide",
      goes_with: goes,
      addon_groups: groups,
    },
  });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// --------------------------------------------------------------- meal deals
/** Steps of a meal deal (members; costs only from owners). null = back to a normal item. */
export async function saveDealAction(productId: string, steps: DealStepForm[] | null): Promise<RestaurantResult> {
  const m = await member();
  if (!m || !(await ownProduct(m, productId))) return fail(t.backoffice.inventory.form.errors.notFound);
  if (steps === null) {
    const { error } = await m.supabase.rpc("save_deal", { p_product_id: productId, p_steps: null });
    if (error) return dbError(error);
    refresh();
    return { ok: true };
  }
  const clean: DealStepForm[] = (Array.isArray(steps) ? steps : []).map((s) => ({
    name: String(s?.name ?? ""),
    items: (Array.isArray(s?.items) ? s.items : [])
      .filter((i) => isUuid(i?.productId))
      .map((i) => ({ productId: i.productId, upgrade: String(i?.upgrade ?? "0") || "0", ...(m.isOwner && i?.cost !== undefined ? { cost: String(i.cost ?? "") } : {}) })),
  }));
  const problem = dealProblems(clean)[0];
  if (problem) return fail(r.deal.problems[problem]);
  // Step names in other languages stay as they were (matched by position).
  const { data: old } = await m.supabase.from("deal_steps").select("name, position").eq("deal_id", productId).order("position");
  const oldNames = ((old ?? []) as { name: Localized }[]).map((x) => x.name);
  const payload = clean.map((s, i) => ({
    name: { ...(oldNames[i] ?? {}), en: s.name.trim() },
    items: s.items.map((it) => ({
      product_id: it.productId,
      upgrade_price: Number(it.upgrade),
      ...(m.isOwner && it.cost !== undefined ? { cost: it.cost.trim() === "" ? null : Number(it.cost) } : {}),
    })),
  }));
  const { error } = await m.supabase.rpc("save_deal", { p_product_id: productId, p_steps: payload });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------- menu fast mode
/** Inline price edit (members, like the item form). */
export async function setMenuPriceAction(productId: string, price: string): Promise<RestaurantResult> {
  const m = await member();
  if (!m || !(await ownProduct(m, productId))) return fail(r.menu.saveFailed);
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(String(price).trim()) || Number(price) <= 0) return fail(r.menu.priceError);
  const { error } = await m.supabase.from("products").update({ price: Number(price) }).eq("id", productId);
  if (error) return /sale_price/.test(error.message) ? fail(r.menu.priceError) : dbError(error);
  refresh();
  return { ok: true };
}

/** The whole menu in its new order (members). */
export async function reorderMenuAction(ids: string[]): Promise<RestaurantResult> {
  const m = await member();
  if (!m || !Array.isArray(ids) || ids.length > 1000 || !ids.every(isUuid)) return fail(r.menu.saveFailed);
  const { error } = await m.supabase.rpc("reorder_menu", { p_shop_id: m.shopId, p_ids: ids });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

/**
 * "Available for" (members) + "TVA exempt" (owners only; the database
 * refuses staff changes too). Items and meal deals, every shop type.
 */
export async function saveItemSaleRulesAction(productId: unknown, orderTypes: unknown, tvaExempt: unknown): Promise<RestaurantResult> {
  const m = await member();
  if (!m || !isUuid(productId)) return fail();
  const types = Array.isArray(orderTypes) ? ORDER_TYPES.filter((x) => orderTypes.includes(x)) : [];
  if (types.length === 0) return fail(t.orderTypes.needOne);
  const row: Record<string, unknown> = { order_types: types };
  if (m.isOwner && typeof tvaExempt === "boolean") row.tva_exempt = tvaExempt;
  const { data, error } = await m.supabase.from("products").update(row).eq("id", productId).eq("shop_id", m.shopId).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return fail();
  refresh();
  return { ok: true };
}
