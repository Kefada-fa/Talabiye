import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";

/*
 * The private invoice page's check, done in proxy.ts BEFORE the page starts streaming (a streamed page always
 * answers 200): a wrong link gets a REAL 404, too many tries a real 429. The result goes to the page in the
 * INVOICE_HEADER request header (incoming copies are stripped by the proxy), so invoice_open counts ONE try per visit.
 */
export const INVOICE_HEADER = "x-sf-invoice";
const TOKEN = /^[0-9a-f]{48}$/;
/** "/invoice/<token>" (the page only; /pdf has its own statuses). */
export const INVOICE_PAGE = /^\/invoice\/([^/]+)\/?$/;

export type InvoiceGate = { status: 200; orderId: string } | { status: 404 | 429 };

export async function gateInvoice(shopSlug: string, token: string, h: Headers): Promise<InvoiceGate> {
  if (!TOKEN.test(token)) return { status: 404 };
  const admin = createAdminClient();
  if (!admin) return { status: 404 };
  const { data, error } = await admin.rpc("invoice_open", { p_token: token, p_ip: clientIp(h) ?? "" });
  if (error) {
    if (/rate_limited/.test(error.message)) return { status: 429 };
    console.error("[invoice]", error.message);
    return { status: 404 };
  }
  const v = data as { order_id?: string; shop_id?: string } | null;
  if (!v?.order_id || !v.shop_id) return { status: 404 };
  // The token's order must belong to THIS address's shop.
  const { data: shop } = await admin.from("shops").select("slug").eq("id", v.shop_id).maybeSingle();
  if ((shop as { slug?: string } | null)?.slug !== shopSlug) return { status: 404 };
  return { status: 200, orderId: v.order_id };
}

/** The page side: what the proxy decided (null = no decision, e.g. the proxy didn't run). */
export function readInvoiceGate(h: Headers): InvoiceGate | null {
  const v = h.get(INVOICE_HEADER);
  if (!v) return null;
  if (v === "404" || v === "429") return { status: Number(v) as 404 | 429 };
  return /^[0-9a-f-]{36}$/.test(v) ? { status: 200, orderId: v } : null;
}
