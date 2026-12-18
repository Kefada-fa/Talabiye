import "server-only";
import { createClient } from "@/lib/supabase/server";

/* Step 14.4: the shop's "Tell me when it's back" requests (member's own session; right back_in_stock_view). */
type Row = Record<string, unknown>;
const str = (x: unknown) => (typeof x === "string" && x !== "" ? x : null);

export type Waiter = { id: string; at: string; lang: string; phone: string | null; wa: string | null; email: string | null; name: string | null; person: string | null };
export type WaitGroup = { productId: string; variantId: string | null; name: string; option: string | null; photo: string | null; back: boolean; waiting: Waiter[] };

export async function getStockWaits(shopId: string): Promise<{ on: boolean; groups: WaitGroup[] } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("stock_waits_list", { p_shop: shopId });
  if (error) {
    console.error("[back in stock]", error.message);
    return null;
  }
  const d = (data ?? {}) as Row;
  return {
    on: d.on === true,
    groups: Array.isArray(d.groups) ? (d.groups as Row[]).map((g) => ({
      productId: String(g.product_id), variantId: str(g.variant_id), name: String(g.name ?? ""), option: str(g.option), photo: str(g.photo),
      back: g.back === true,
      waiting: Array.isArray(g.waiting) ? (g.waiting as Row[]).map((w) => ({
        id: String(w.id), at: String(w.at), lang: String(w.lang ?? "en"), phone: str(w.phone), wa: str(w.wa), email: str(w.email),
        name: str(w.name), person: str(w.person),
      })) : [],
    })) : [],
  };
}

/** How many customers wait for something that is back (Home / Live notice). */
export async function getBackCount(shopId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("stock_waits_back", { p_shop: shopId });
  return error ? 0 : Number(data ?? 0);
}
