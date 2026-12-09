import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";
import type { ReviewCardData } from "@/components/storefront/review-card";

/**
 * The review page's data, found by the order's secret token (server-only
 * review_order): the items (never prices, the customer or the phone), the
 * name the review would show ("Rami K."), whether the shop checks reviews
 * first, and the review once sent. Null = link not valid (wrong token, shop
 * off, order not delivered / picked up yet and no review).
 */
export type ReviewItem = { productId: string; name: string; optionLabel: string | null; photo: string | null };
export type SentReview = ReviewCardData & { status: "pending" | "approved" | "hidden" };
export type ReviewOrder = {
  shopId: string;
  shopSlug: string;
  orderNumber: string;
  needApproval: boolean;
  nameShort: string | null;
  review: SentReview | null;
  items: ReviewItem[];
};

export const REVIEW_TOKEN = /^[0-9a-f]{48}$/;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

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
  const d = data as Record<string, unknown>;
  const r = d.review as Record<string, unknown> | null;
  return {
    shopId: String(d.shop_id),
    shopSlug: String(d.shop_slug),
    orderNumber: String(d.order_number),
    needApproval: d.need_approval !== false,
    nameShort: str(d.name_short),
    review: r
      ? {
          rating: Number(r.stars),
          text: str(r.text),
          name: str(r.name_shown),
          photos: Array.isArray(r.photos) ? (r.photos as string[]) : [],
          reply: str(r.reply),
          createdAt: String(r.created_at),
          status: r.status === "approved" || r.status === "hidden" ? r.status : "pending",
        }
      : null,
    items: ((d.items ?? []) as Record<string, unknown>[]).map((i) => ({
      productId: String(i.product_id),
      name: String(i.name ?? ""),
      optionLabel: str(i.option_label),
      photo: str(i.photo),
    })),
  };
}

/** One page view / one send against the per-IP limits (server-only public_hit). False = over the limit. */
export async function reviewHit(kind: "review" | "review_send"): Promise<boolean> {
  const admin = createAdminClient();
  if (!admin) return false;
  const { error } = await admin.rpc("public_hit", { p_kind: kind, p_ip: clientIp(await headers()) ?? "" });
  if (error) {
    if (!/rate_limited/.test(error.message)) console.error("[review] public_hit:", error.message);
    return false;
  }
  return true;
}
