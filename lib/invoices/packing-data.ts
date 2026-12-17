import "server-only";
import { createClient } from "@/lib/supabase/server";
import { INVOICE_ORDER_COLUMNS, INVOICE_SHOP_COLUMNS, toInvoiceRaw, type InvoiceData } from "./data";

type Row = Record<string, unknown>;
export const PACKING_MAX = 200;

export type PackingItem = InvoiceData & { note: string | null; method: "delivery" | "pickup" | "dine_in" };

/**
 * Packing slips (Step 13.4) for orders of the member's CURRENT shop (their own session: RLS), in the order asked.
 * Same fixed columns as the invoice (never costs) + the shop's own note. Item codes always show (packers need them).
 */
export async function getPackingData(shopId: string, ids: string[]): Promise<PackingItem[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const [{ data: orders }, { data: s }] = await Promise.all([
    supabase.from("orders").select(`${INVOICE_ORDER_COLUMNS}, notes`).in("id", ids).eq("shop_id", shopId).is("table_bill_id", null),
    supabase.from("shops").select(INVOICE_SHOP_COLUMNS).eq("id", shopId).maybeSingle(),
  ]);
  if (!orders || !s) return [];
  const shop = { ...(s as unknown as Row), invoice_show_codes: true };
  const byId = new Map((orders as unknown as Row[]).map((o) => [String(o.id), o]));
  return ids.flatMap((id) => {
    const o = byId.get(id);
    if (!o) return [];
    // The packing slip is for the shop's packers: always in English (the customer's language is for the invoice).
    const d = toInvoiceRaw({ ...o, customer_language: "en" }, shop);
    const note = typeof o.notes === "string" && o.notes.trim() ? o.notes.trim() : null;
    return [{ ...d, note, method: (o.method as PackingItem["method"]) ?? "delivery" }];
  });
}
