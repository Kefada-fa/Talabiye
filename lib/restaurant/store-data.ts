import "server-only";
import { cache } from "react";
import { createPublicClient } from "@/lib/supabase/public";
import type { Localized } from "@/lib/i18n/owner-text";
import { readRestaurantSettings, RESTAURANT_COLUMNS } from "./settings";
import { shopAssetUrl } from "@/lib/storefront/photos";
import { readFocus } from "@/lib/storefront/section-types";
import type { StoreAddonGroup, StoreDealStep, StoreMenu } from "./choices";

/**
 * A shop's restaurant data for its PUBLIC pages (public client: only what
 * the RLS "public can view" policies allow — never costs). One call per
 * request (cache). Shops without restaurant features get null.
 */
export const getStoreMenu = cache(async (shopId: string): Promise<StoreMenu | null> => {
  const supabase = createPublicClient();
  const { data: row, error } = await supabase.from("shop_restaurant_settings").select(RESTAURANT_COLUMNS).eq("shop_id", shopId).maybeSingle();
  if (error) {
    // Before the restaurant migration ran: behave like a normal shop.
    console.error("[storefront] restaurant settings:", error.message);
    return null;
  }
  const settings = readRestaurantSettings(row as Record<string, unknown> | null);
  if (!settings.restaurantOn && !settings.addonsOn && !settings.badgesOn && !settings.upsellsOn && !settings.dealsOn) return null;

  const [groups, options, links, steps, labels] = await Promise.all([
    supabase.from("addon_groups").select("id, name, required, min_choices, max_choices, position").eq("shop_id", shopId).order("position"),
    supabase.from("addon_options").select("id, group_id, name, price, sold_out_until, position").eq("shop_id", shopId).order("position"),
    supabase.from("product_addon_groups").select("product_id, group_id, position").eq("shop_id", shopId).order("position"),
    supabase.from("deal_steps").select("id, deal_id, name, position, deal_step_items (product_id, upgrade_price, position)").eq("shop_id", shopId).order("position"),
    supabase.from("shop_catalog_labels").select("name, position, photo_path, photo_focus").eq("shop_id", shopId).eq("kind", "category").order("position"),
  ]);

  const byGroup: Record<string, StoreAddonGroup> = {};
  for (const g of (groups.data ?? []) as Record<string, unknown>[]) {
    byGroup[g.id as string] = {
      id: g.id as string,
      name: g.name as Localized,
      required: g.required === true,
      min: Number(g.min_choices ?? 0),
      max: Math.max(1, Number(g.max_choices ?? 1)),
      options: [],
    };
  }
  for (const o of (options.data ?? []) as Record<string, unknown>[]) {
    byGroup[o.group_id as string]?.options.push({
      id: o.id as string,
      name: o.name as Localized,
      price: Number(o.price ?? 0),
      soldOutUntil: (o.sold_out_until as string | null) ?? null,
    });
  }

  const itemGroups: Record<string, string[]> = {};
  for (const l of (links.data ?? []) as { product_id: string; group_id: string }[]) {
    (itemGroups[l.product_id] ??= []).push(l.group_id);
  }

  const deals: Record<string, StoreDealStep[]> = {};
  for (const s of (steps.data ?? []) as Record<string, unknown>[]) {
    const items = ((s.deal_step_items as { product_id: string; upgrade_price: number | string; position: number }[] | null) ?? [])
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ productId: i.product_id, upgrade: Number(i.upgrade_price ?? 0) }));
    (deals[s.deal_id as string] ??= []).push({ id: s.id as string, name: s.name as Localized, items });
  }

  return {
    settings,
    groups: byGroup,
    itemGroups,
    deals,
    categories: ((labels.data ?? []) as { name: string }[]).map((l) => l.name),
    // Small round cover photo per category (Menu cards).
    categoryPhotos: Object.fromEntries(
      ((labels.data ?? []) as { name: string; photo_path: string | null; photo_focus: unknown }[])
        .filter((l) => l.photo_path)
        .map((l) => [l.name, { url: shopAssetUrl(l.photo_path)!, focus: readFocus(l.photo_focus) }]),
    ),
  };
});
