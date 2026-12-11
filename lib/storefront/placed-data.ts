import "server-only";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { shopCookiePath } from "@/lib/storefront/shop-url";
import { PLACED_COOKIE, PLACED_MAX_AGE, readPlaced, type PlacedOrder, type PlacedState } from "@/lib/storefront/placed-orders";

/*
 * Server side of "orders placed on this phone" (see placed-orders.ts).
 * States are read ONLY for the tracking tokens inside this browser's own
 * signed cookie, and only for this shop (admin key: these are the customer's
 * own orders, never looked up by phone). Table rounds are never included.
 */

export const placedCookieOptions = (base: string) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: shopCookiePath(base),
  maxAge: PLACED_MAX_AGE,
});

export async function myPlaced(shopId: string): Promise<PlacedOrder[]> {
  return readPlaced((await cookies()).get(PLACED_COOKIE)?.value, shopId);
}

export async function placedStates(shopId: string, list: PlacedOrder[]): Promise<Map<string, PlacedState> | null> {
  const map = new Map<string, PlacedState>();
  if (list.length === 0) return map;
  const admin = createAdminClient();
  if (!admin) return null;
  const { data, error } = await admin
    .from("orders")
    .select("track_token, status, stage, stage_at, updated_at")
    .eq("shop_id", shopId)
    .is("table_bill_id", null)
    .in("track_token", list.map((o) => o.k));
  if (error) {
    console.error("[storefront] placed orders:", error.message);
    return null; // unknown: keep the list as it is
  }
  for (const r of data ?? []) {
    map.set(r.track_token as string, {
      status: r.status as string,
      stage: (r.stage as string | null) ?? null,
      stageAt: ((r.stage_at ?? r.updated_at) as string | null) ?? null,
    });
  }
  return map;
}
