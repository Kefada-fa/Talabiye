import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The review page's data: the items of ONE paid order, found by its secret
 * token (server-only function review_order). Never the customer, phone or
 * prices. Null = link not valid (wrong token, not paid, reviews off).
 */
export type ReviewOrder = {
  shopId: string;
  shopSlug: string;
  orderNumber: string;
  items: { productId: string; name: string; optionLabel: string | null; photo: string | null; reviewed: boolean }[];
};

export const REVIEW_TOKEN = /^[0-9a-f]{48}$/;

export async function getReviewOrder(token: string): Promise<ReviewOrder | null> {
  if (!REVIEW_TOKEN.test(token)) return null;
  const admin = createAdminClient();
  if (!admin) return null;
  const { data, error } = await admin.rpc("review_order", { p_token: token });
  if (error) {
    console.error("[review] review_order:", error.message);
    return null;
  }
  if (!data) return null;
  const d = data as { shop_id: string; shop_slug: string; order_number: string; items: { product_id: string; name: string; option_label: string | null; photo: string | null; reviewed: boolean }[] };
  return {
    shopId: d.shop_id,
    shopSlug: d.shop_slug,
    orderNumber: d.order_number,
    items: (d.items ?? []).map((i) => ({ productId: i.product_id, name: i.name, optionLabel: i.option_label, photo: i.photo, reviewed: i.reviewed })),
  };
}
