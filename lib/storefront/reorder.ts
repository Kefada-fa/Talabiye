import "server-only";
import { cache } from "react";
import { linePicks } from "@/lib/restaurant/line-picks";
import type { LineChoices } from "@/lib/restaurant/choices";
import { createAdminClient } from "@/lib/supabase/admin";
import { photoUrl } from "@/lib/storefront/photos";

/*
 * "Order again" lines WITH the order's picks (add-ons, leave-out, note, meal deal items), read from
 * the order lines' snapshots. Without them a meal deal (or a dish with a required add-on) is "no
 * longer available" as soon as the cart opens. Server only (admin client): the caller already has the
 * order's private tracking token (tracking page, or My account's own orders). Prices are the order's;
 * the cart refreshes them (freshenCart) and place_order checks everything again.
 */
export type ReorderLine = {
  productId: string;
  variantId: string | null;
  name: string;
  option: string | null;
  quantity: number;
  unitPrice: number;
  photo: string | null;
  choices?: LineChoices;
  choiceLines?: string[];
};

type Row = Record<string, unknown>;
const TOKEN = /^[0-9a-f]{48}$/;
const list = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);
const str = (x: unknown) => (typeof x === "string" ? x : "");

/** token → the order's lines for "Order again" (orders of THIS shop only; table rounds never). */
export const getReorderLines = cache(async (shopId: string, tokens: string[]): Promise<Record<string, ReorderLine[]>> => {
  const wanted = [...new Set(tokens.filter((x) => TOKEN.test(x)))].slice(0, 60);
  const admin = createAdminClient();
  if (!admin || wanted.length === 0) return {};
  const { data, error } = await admin
    .from("orders")
    .select("track_token, order_items (product_id, variant_id, name, option_label, quantity, unit_price, photo, addons, removals, kitchen_note, deal_choices, created_at)")
    .eq("shop_id", shopId)
    .is("table_bill_id", null)
    .in("track_token", wanted);
  if (error) {
    console.error("[reorder]", error.message);
    return {};
  }
  const out: Record<string, ReorderLine[]> = {};
  for (const o of (data ?? []) as Row[]) {
    const items = list(o.order_items).sort((a, b) => str(a.created_at).localeCompare(str(b.created_at)));
    out[str(o.track_token)] = items
      .filter((i) => typeof i.product_id === "string")
      .map((i) => ({
        productId: str(i.product_id),
        variantId: typeof i.variant_id === "string" ? i.variant_id : null,
        name: str(i.name),
        option: typeof i.option_label === "string" ? i.option_label : null,
        quantity: Number(i.quantity ?? 1),
        unitPrice: Number(i.unit_price ?? 0),
        photo: typeof i.photo === "string" && i.photo ? photoUrl(i.photo) : null,
        ...(linePicks(i) ?? {}),
      }));
  }
  return out;
});
