import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";

/*
 * The tracking page's data (Step 11 C2): the SERVER-ONLY order_track() with
 * the admin key, after counting the visitor's IP (rate limit). It returns a
 * fixed list of fields — never the delivery company's name, the tracking
 * number, costs or the full phone number.
 */
export const TRACK_TOKEN = /^[0-9a-f]{48}$/;

export type TrackLine = { name: string; option: string | null; quantity: number; total: number; photo: string | null; productId: string | null; variantId: string | null };

export type TrackData = {
  id: string;
  shopId: string;
  number: string;
  createdAt: string;
  status: string;
  stage: string | null;
  stageAt: string | null;
  method: "delivery" | "pickup" | "dine_in";
  courier: "company" | "own" | null;
  driver: { name: string; phone: string | null } | null;
  payment: "cod" | "whish";
  whish: { status: string; dueAt: string | null; proofs: number; name: string | null; number: string | null } | null;
  toPay: number;
  /** Whish: what to send on Whish (items only = total − delivery fee); cash = what to have ready at the door. */
  whishAmount: number | null;
  cash: number;
  fulfilDate: string | null;
  fulfilTime: string | null;
  subtotal: number;
  discount: number;
  deliveryFee: number;
  extraFees: { label: string; amount: number }[];
  tva: { rate: number; included: boolean; amount: number; added: number } | null;
  total: number;
  address: Record<string, string | null> | null;
  lines: TrackLine[];
  reviewToken: string | null;
  /** Step 13.3: the private invoice link's token. */
  invoiceToken: string | null;
  returned: boolean;
};

const num = (x: unknown) => Number(x ?? 0);
const str = (x: unknown) => (typeof x === "string" ? x : null);

function read(v: Record<string, unknown>): TrackData {
  const w = v.whish as Record<string, unknown> | null;
  const d = v.driver as Record<string, unknown> | null;
  const tva = v.tva as Record<string, unknown> | null;
  return {
    id: String(v.id),
    shopId: String(v.shop_id),
    number: String(v.number ?? ""),
    createdAt: String(v.created_at),
    status: String(v.status),
    stage: str(v.stage),
    stageAt: str(v.stage_at),
    method: v.method === "pickup" ? "pickup" : v.method === "dine_in" ? "dine_in" : "delivery",
    courier: v.courier === "company" || v.courier === "own" ? v.courier : null,
    driver: d && typeof d.name === "string" ? { name: d.name, phone: str(d.phone) } : null,
    payment: v.payment === "whish" ? "whish" : "cod",
    whish: w ? { status: String(w.status ?? ""), dueAt: str(w.due_at), proofs: num(w.proofs), name: str(w.name), number: str(w.number) } : null,
    toPay: num(v.to_pay),
    whishAmount: v.whish_amount == null ? null : num(v.whish_amount),
    cash: v.cash == null ? num(v.to_pay) : num(v.cash),
    fulfilDate: str(v.fulfil_date),
    fulfilTime: typeof v.fulfil_time === "string" ? v.fulfil_time.slice(0, 5) : null,
    subtotal: num(v.subtotal),
    discount: num(v.discount),
    deliveryFee: num(v.delivery_fee),
    extraFees: (Array.isArray(v.extra_fees) ? (v.extra_fees as { label?: string; amount?: unknown }[]) : []).map((x) => ({ label: String(x.label ?? ""), amount: num(x.amount) })),
    tva: tva ? { rate: num(tva.rate), included: tva.included === true, amount: num(tva.amount), added: num(tva.added) } : null,
    total: num(v.total),
    address: (v.address as Record<string, string | null> | null) ?? null,
    lines: (Array.isArray(v.lines) ? (v.lines as Record<string, unknown>[]) : []).map((l) => ({
      name: String(l.name ?? ""),
      option: str(l.option),
      quantity: num(l.quantity),
      total: num(l.total),
      photo: str(l.photo),
      productId: str(l.product_id),
      variantId: str(l.variant_id),
    })),
    reviewToken: str(v.review_token),
    invoiceToken: str(v.invoice_token),
    returned: v.returned === true,
  };
}

export type TrackResult = { ok: true; order: TrackData } | { ok: false; reason: "not_found" | "slow" };

/** One order by its tracking token, only if it belongs to this shop. */
export async function getTrack(shopId: string, token: string): Promise<TrackResult> {
  if (!TRACK_TOKEN.test(token)) return { ok: false, reason: "not_found" };
  const admin = createAdminClient();
  if (!admin) return { ok: false, reason: "not_found" };
  const { data, error } = await admin.rpc("order_track", { p_token: token, p_ip: clientIp(await headers()) ?? "" });
  if (error) {
    if (/rate_limited/.test(error.message)) return { ok: false, reason: "slow" };
    console.error("[track]", error.message);
    return { ok: false, reason: "not_found" };
  }
  if (!data) return { ok: false, reason: "not_found" };
  const order = read(data as Record<string, unknown>);
  return order.shopId === shopId ? { ok: true, order } : { ok: false, reason: "not_found" };
}
