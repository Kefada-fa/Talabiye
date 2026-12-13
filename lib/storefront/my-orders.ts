import "server-only";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";
import { shopCookiePath } from "@/lib/storefront/shop-url";

/*
 * My orders (Step 11 C3). Opening a private link (<shop>/my/<tracking token>)
 * remembers THIS phone for that customer for 90 days: a random device id in
 * the httpOnly sf_my cookie (this shop's path only); the database keeps only
 * its sha256 (customer_devices). No password, no code. Read with the
 * SERVER-ONLY my_* functions (admin key, the visitor's IP counted).
 */
export const MY_COOKIE = "sf_my";
export const MY_MAX_AGE = 90 * 24 * 60 * 60;
const DEVICE = /^[0-9a-f]{32}$/;

export const myCookieOptions = (base: string, maxAge = MY_MAX_AGE) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: shopCookiePath(base),
  maxAge,
});

export const newMyDevice = () => randomBytes(16).toString("hex");
export const readMyDevice = (v: string | undefined): string | null => (v && DEVICE.test(v) ? v : null);

export async function myDevice(): Promise<string | null> {
  return readMyDevice((await cookies()).get(MY_COOKIE)?.value);
}

export async function ip(): Promise<string> {
  return clientIp(await headers()) ?? "";
}

export type MyItem = { name: string; option: string | null; quantity: number; unitPrice: number; photo: string | null; productId: string | null; variantId: string | null };
export type MyOrder = {
  number: string;
  createdAt: string;
  method: "delivery" | "pickup" | "dine_in";
  table: string | null;
  status: string;
  stage: string | null;
  total: number;
  /** Whish = items only: what went on Whish (the rest is cash to the driver). Null = not Whish. */
  whishAmount: number | null;
  whishReceived: boolean;
  trackToken: string | null;
  items: MyItem[];
  rated: boolean;
  reviewToken: string | null;
};
export type MyAddress = {
  id: string; label: string | null; governorate: string | null; district: string | null; city: string | null;
  neighbourhood: string | null; area_name: string | null; street: string | null; building: string | null;
  floor: string | null; apartment: string | null; details: string | null; landmark: string | null;
};
export type MyData = { firstName: string; phoneEnd: string; orders: MyOrder[]; addresses: MyAddress[] };
export type MyResult = { state: "in"; data: MyData } | { state: "out" } | { state: "slow" };

const str = (x: unknown) => (typeof x === "string" ? x : null);

function read(v: Record<string, unknown>): MyData {
  return {
    firstName: String(v.first_name ?? ""),
    phoneEnd: String(v.phone_end ?? ""),
    orders: ((v.orders ?? []) as Record<string, unknown>[]).map((o) => ({
      number: String(o.number ?? ""),
      createdAt: String(o.created_at),
      method: o.method === "pickup" ? "pickup" : o.method === "dine_in" ? "dine_in" : "delivery",
      table: str(o.table),
      status: String(o.status),
      stage: str(o.stage),
      total: Number(o.total ?? 0),
      whishAmount: o.whish_amount == null ? null : Number(o.whish_amount),
      whishReceived: o.whish_received === true,
      trackToken: str(o.track_token),
      items: ((o.items ?? []) as Record<string, unknown>[]).map((i) => ({
        name: String(i.name ?? ""),
        option: str(i.option),
        quantity: Number(i.quantity ?? 1),
        unitPrice: Number(i.unit_price ?? 0),
        photo: str(i.photo),
        productId: str(i.product_id),
        variantId: str(i.variant_id),
      })),
      rated: o.rated === true,
      reviewToken: str(o.review_token),
    })),
    addresses: ((v.addresses ?? []) as MyAddress[]).map((a) => ({ ...a, id: String(a.id) })),
  };
}

/** This phone's orders in this shop, or "out" (not remembered / forgotten / expired). */
export async function getMyOrders(shopId: string): Promise<MyResult> {
  const device = await myDevice();
  if (!device) return { state: "out" };
  const admin = createAdminClient();
  if (!admin) return { state: "out" };
  const { data, error } = await admin.rpc("my_orders", { p_shop_id: shopId, p_device: device, p_ip: await ip() });
  if (error) {
    if (/rate_limited/.test(error.message)) return { state: "slow" };
    console.error("[my]", error.message);
    return { state: "out" };
  }
  return data ? { state: "in", data: read(data as Record<string, unknown>) } : { state: "out" };
}
