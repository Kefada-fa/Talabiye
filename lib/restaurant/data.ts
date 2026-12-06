import "server-only";
import { createClient } from "@/lib/supabase/server";
import { parseHours, type Hours } from "@/lib/storefront/hours";
import type { Localized } from "@/lib/i18n/owner-text";
import { isShopType, type ShopTypeId } from "@/lib/storefront/shopTypes";
import { photoUrl } from "@/lib/storefront/photos";
import { isDishBadge, type DishBadge } from "./menu";
import { readRestaurantSettings, RESTAURANT_COLUMNS, type RestaurantSettings } from "./settings";

/*
 * Back-office reads for restaurant mode, with the member's OWN session
 * (RLS): members see their shop; costs come back only for owners (the
 * cost tables are owners-only in the database too).
 */

export type AddonOptionRow = { id: string; name: Localized; price: number; soldOutUntil: string | null; cost: number | null };
export type AddonGroupRow = {
  id: string;
  name: Localized;
  required: boolean;
  min: number;
  max: number;
  options: AddonOptionRow[];
  usedBy: number;
};
export type MenuProduct = {
  id: string;
  name: string;
  kind: "item" | "deal";
  isActive: boolean;
  price: number;
  salePrice: number | null;
  categories: string[];
  sortOrder: number;
  soldOutUntil: string | null;
  hasOptions: boolean;
  photo: string | null;
};
export type DealStepRow = { name: Localized; items: { productId: string; upgrade: number; cost: number | null }[] };

export type RestaurantShop = { hours: Hours | null; acceptingOrders: boolean; pausedAt: string | null; shopType: ShopTypeId; dayMaxAhead: number; whatsapp: boolean };

export type RestaurantData = {
  settings: RestaurantSettings;
  shop: RestaurantShop;
  groups: AddonGroupRow[];
  products: MenuProduct[];
  /** Category names in the owner's order (Settings → Lists). */
  categories: { id: string; name: string }[];
  deals: Record<string, DealStepRow[]>;
  /** Dine-in tables (Settings → Restaurant → Tables). */
  tables: { id: string | null; name: string; seats: number | null; zone: string | null; visible: boolean }[];
};

const n = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const loc = (x: unknown): Localized => (x && typeof x === "object" && !Array.isArray(x) ? (x as Localized) : {});

export async function getRestaurantSettings(shopId: string): Promise<{ settings: RestaurantSettings; shop: RestaurantShop }> {
  const supabase = await createClient();
  const [{ data: row }, { data: shop }] = await Promise.all([
    supabase.from("shop_restaurant_settings").select(RESTAURANT_COLUMNS).eq("shop_id", shopId).maybeSingle(),
    supabase.from("shops").select("hours, accepting_orders, orders_paused_at, shop_type, day_max_ahead, whatsapp_number").eq("id", shopId).maybeSingle(),
  ]);
  const s = (shop ?? {}) as Record<string, unknown>;
  return {
    settings: readRestaurantSettings(row as Record<string, unknown> | null),
    shop: {
      hours: parseHours(s.hours),
      acceptingOrders: s.accepting_orders !== false,
      pausedAt: typeof s.orders_paused_at === "string" ? s.orders_paused_at : null,
      shopType: isShopType(s.shop_type) ? s.shop_type : "other",
      dayMaxAhead: Number(s.day_max_ahead ?? 7),
      whatsapp: typeof s.whatsapp_number === "string" && s.whatsapp_number.trim() !== "",
    },
  };
}

export async function getRestaurantData(shopId: string, isOwner: boolean): Promise<RestaurantData> {
  const supabase = await createClient();
  const [base, groupsRes, optionsRes, linksRes, productsRes, labelsRes, stepsRes, costsRes, dealCostsRes, tablesRes] = await Promise.all([
    getRestaurantSettings(shopId),
    supabase.from("addon_groups").select("id, name, required, min_choices, max_choices, position").eq("shop_id", shopId).order("position"),
    supabase.from("addon_options").select("id, group_id, name, price, sold_out_until, position").eq("shop_id", shopId).order("position"),
    supabase.from("product_addon_groups").select("group_id").eq("shop_id", shopId),
    supabase
      .from("products")
      .select("id, name, kind, is_active, price, sale_price, categories, sort_order, sold_out_until, created_at, product_option_types (id), product_photos (storage_path, position)")
      .eq("shop_id", shopId)
      .order("sort_order")
      .order("created_at"),
    supabase.from("shop_catalog_labels").select("id, name, position").eq("shop_id", shopId).eq("kind", "category").order("position"),
    supabase.from("deal_steps").select("id, deal_id, name, position, deal_step_items (id, product_id, upgrade_price, position)").eq("shop_id", shopId).order("position"),
    isOwner ? supabase.from("addon_option_costs").select("option_id, cost").eq("shop_id", shopId) : Promise.resolve({ data: [] as unknown[] }),
    isOwner ? supabase.from("deal_item_costs").select("step_item_id, cost").eq("shop_id", shopId) : Promise.resolve({ data: [] as unknown[] }),
    supabase.from("shop_tables").select("id, name, seats, zone, visible").eq("shop_id", shopId).order("position"),
  ]);

  const costs = new Map(((costsRes.data ?? []) as { option_id: string; cost: number }[]).map((c) => [c.option_id, Number(c.cost)]));
  const dealCosts = new Map(((dealCostsRes.data ?? []) as { step_item_id: string; cost: number }[]).map((c) => [c.step_item_id, Number(c.cost)]));
  const used = new Map<string, number>();
  for (const l of (linksRes.data ?? []) as { group_id: string }[]) used.set(l.group_id, (used.get(l.group_id) ?? 0) + 1);

  type OptRow = { id: string; group_id: string; name: unknown; price: number; sold_out_until: string | null };
  const options = (optionsRes.data ?? []) as OptRow[];
  const groups: AddonGroupRow[] = ((groupsRes.data ?? []) as { id: string; name: unknown; required: boolean; min_choices: number; max_choices: number }[]).map((g) => ({
    id: g.id,
    name: loc(g.name),
    required: g.required,
    min: g.min_choices,
    max: g.max_choices,
    usedBy: used.get(g.id) ?? 0,
    options: options
      .filter((o) => o.group_id === g.id)
      .map((o) => ({ id: o.id, name: loc(o.name), price: Number(o.price), soldOutUntil: o.sold_out_until, cost: isOwner ? (costs.get(o.id) ?? null) : null })),
  }));

  type ProdRow = {
    id: string; name: string; kind: string; is_active: boolean; price: number; sale_price: number | null; categories: string[] | null;
    sort_order: number; sold_out_until: string | null; product_option_types: { id: string }[] | null; product_photos: { storage_path: string; position: number }[] | null;
  };
  const products: MenuProduct[] = ((productsRes.data ?? []) as ProdRow[]).map((p) => {
    const first = [...(p.product_photos ?? [])].sort((a, b) => a.position - b.position)[0];
    return {
      id: p.id,
      name: p.name,
      kind: p.kind === "deal" ? "deal" : "item",
      isActive: p.is_active,
      price: Number(p.price),
      salePrice: n(p.sale_price),
      categories: p.categories ?? [],
      sortOrder: p.sort_order,
      soldOutUntil: p.sold_out_until,
      hasOptions: (p.product_option_types ?? []).length > 0,
      photo: first ? photoUrl(first.storage_path) : null,
    };
  });

  const deals: Record<string, DealStepRow[]> = {};
  type StepRow = { deal_id: string; name: unknown; position: number; deal_step_items: { id: string; product_id: string; upgrade_price: number; position: number }[] | null };
  for (const s of (stepsRes.data ?? []) as StepRow[]) {
    (deals[s.deal_id] ??= []).push({
      name: loc(s.name),
      items: [...(s.deal_step_items ?? [])]
        .sort((a, b) => a.position - b.position)
        .map((i) => ({ productId: i.product_id, upgrade: Number(i.upgrade_price), cost: isOwner ? (dealCosts.get(i.id) ?? null) : null })),
    });
  }

  return {
    ...base,
    groups,
    products,
    categories: ((labelsRes.data ?? []) as { id: string; name: string }[]).map((l) => ({ id: l.id, name: l.name })),
    deals,
    tables: ((tablesRes.data ?? []) as { id: string; name: string; seats: number | null; zone: string | null; visible: boolean }[]).map((x) => ({
      id: x.id,
      name: x.name,
      seats: x.seats,
      zone: x.zone,
      visible: x.visible,
    })),
  };
}

export type ItemMenu = {
  dishBadges: DishBadge[];
  spicy: number;
  calories: number | null;
  serves: number | null;
  leaveOut: Localized[];
  kitchenNoteOn: boolean;
  availFrom: string | null;
  availTo: string | null;
  availMode: "hide" | "show";
  goesWith: string[];
  addonGroups: string[];
  soldOutUntil: string | null;
  kind: "item" | "deal";
};

/** One item's menu fields (item page "Menu" card). */
export async function getItemMenu(productId: string): Promise<ItemMenu | null> {
  const supabase = await createClient();
  const [{ data }, { data: links }] = await Promise.all([
    supabase
      .from("products")
      .select("dish_badges, spicy, calories, serves, leave_out, kitchen_note_on, avail_from, avail_to, avail_mode, goes_with, sold_out_until, kind")
      .eq("id", productId)
      .maybeSingle(),
    supabase.from("product_addon_groups").select("group_id, position").eq("product_id", productId).order("position"),
  ]);
  if (!data) return null;
  const r = data as Record<string, unknown>;
  const hhmm = (x: unknown) => (typeof x === "string" ? x.slice(0, 5) : null);
  return {
    dishBadges: (Array.isArray(r.dish_badges) ? r.dish_badges : []).filter(isDishBadge),
    spicy: Number(r.spicy ?? 0),
    calories: n(r.calories),
    serves: n(r.serves),
    leaveOut: Array.isArray(r.leave_out) ? (r.leave_out as unknown[]).map(loc) : [],
    kitchenNoteOn: r.kitchen_note_on === true,
    availFrom: hhmm(r.avail_from),
    availTo: hhmm(r.avail_to),
    availMode: r.avail_mode === "show" ? "show" : "hide",
    goesWith: Array.isArray(r.goes_with) ? (r.goes_with as string[]) : [],
    addonGroups: ((links ?? []) as { group_id: string }[]).map((l) => l.group_id),
    soldOutUntil: typeof r.sold_out_until === "string" ? r.sold_out_until : null,
    kind: r.kind === "deal" ? "deal" : "item",
  };
}

/** "Now" for this request (sold out today, busy). */
export function requestNow(): number {
  return Date.now();
}
