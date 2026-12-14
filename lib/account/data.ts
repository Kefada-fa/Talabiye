import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { readLoyalty, type MyLoyalty } from "@/lib/loyalty/my";
import { readAddresses, readOrders, type MyAddress, type MyOrder } from "@/lib/storefront/my-orders";
import type { StoreProduct } from "@/lib/storefront/types";
import { accountToken } from "./session";

/** The signed-in customer on this device (My account, checkout, table page). Null = signed out. */
export type AccountData = {
  email: string;
  firstName: string | null;
  /** Checkout only: the name + phone of this email's latest order (pre-fill; the customer can change them). */
  contact: { name: string; phone: string } | null;
  orders: MyOrder[];
  addresses: MyAddress[];
  loyalty: MyLoyalty | null;
};

const view = cache(async (shopId: string, withOrders: boolean): Promise<Record<string, unknown> | null> => {
  const token = await accountToken();
  const admin = createAdminClient();
  if (!token || !admin) return null;
  const { data, error } = await admin.rpc("account_view", { p_shop_id: shopId, p_token: token, p_orders: withOrders });
  if (error) {
    console.error("[account]", error.message);
    return null;
  }
  return (data as Record<string, unknown> | null) ?? null;
});

function readContact(x: unknown): AccountData["contact"] {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  return { name: typeof c.name === "string" ? c.name : "", phone: typeof c.phone === "string" ? c.phone : "" };
}

export async function getAccount(shopId: string, opts: { orders?: boolean; products?: StoreProduct[] | null } = {}): Promise<AccountData | null> {
  const d = await view(shopId, opts.orders ?? false);
  if (!d || typeof d.email !== "string") return null;
  return {
    email: d.email,
    firstName: typeof d.first_name === "string" && d.first_name ? d.first_name : null,
    contact: readContact(d.contact),
    orders: readOrders(d.orders),
    addresses: readAddresses(d.addresses),
    loyalty: readLoyalty(d.loyalty, opts.products ?? null),
  };
}
