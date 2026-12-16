import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";

/*
 * The private invoice link (Step 13.3): <shop>/invoice/<token>. The SERVER-ONLY invoice_open() counts the visitor's
 * IP (60 / 10 min) and gives the order of that token — only for THIS shop, never a table round. Anyone holding the
 * link sees the full invoice (the owner's choice), so the link only goes to the customer.
 */
export const INVOICE_TOKEN = /^[0-9a-f]{48}$/;

export type InvoiceOpen = { ok: true; orderId: string } | { ok: false; reason: "not_found" | "slow" };

export async function openInvoice(shopId: string, token: string): Promise<InvoiceOpen> {
  if (!INVOICE_TOKEN.test(token)) return { ok: false, reason: "not_found" };
  const admin = createAdminClient();
  if (!admin) return { ok: false, reason: "not_found" };
  const { data, error } = await admin.rpc("invoice_open", { p_token: token, p_ip: clientIp(await headers()) ?? "" });
  if (error) {
    if (/rate_limited/.test(error.message)) return { ok: false, reason: "slow" };
    console.error("[invoice]", error.message);
    return { ok: false, reason: "not_found" };
  }
  const v = data as { order_id?: string; shop_id?: string } | null;
  if (!v?.order_id || v.shop_id !== shopId) return { ok: false, reason: "not_found" };
  return { ok: true, orderId: v.order_id };
}
