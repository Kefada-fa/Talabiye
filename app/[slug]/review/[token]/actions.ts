"use server";

import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getReviewOrder, REVIEW_TOKEN } from "@/lib/storefront/review-order";

export type ReviewResult = { ok: true; status: "approved" | "pending" } | { ok: false; error: string };

const r = () => t.shop.review;

/**
 * Saves ONE review from the review page. The token decides everything:
 * which order, that it's paid, that the item was in it (the database's
 * server-only submit_review checks it all again, and allows one review per
 * item per order). Customer text is saved exactly as typed.
 */
export async function submitReviewAction(slug: string, token: string, productId: string, rating: number, name: string, text: string): Promise<ReviewResult> {
  if (typeof token !== "string" || !REVIEW_TOKEN.test(token)) return { ok: false, error: r().invalid };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false, error: r().chooseRating };
  const order = await getReviewOrder(token);
  if (!order || order.shopSlug !== slug || !order.items.some((i) => i.productId === productId)) return { ok: false, error: r().invalid };

  const admin = createAdminClient();
  if (!admin) return { ok: false, error: r().failed };
  const { data, error } = await admin.rpc("submit_review", {
    p_token: token,
    p_product_id: productId,
    p_rating: rating,
    p_reviewer_name: String(name ?? "").slice(0, 60),
    p_text: String(text ?? "").slice(0, 1000) || null,
  });
  if (error) {
    // Our own messages are friendly ("Please enter your name…", "You already reviewed…").
    const own = /enter your name|too long|already reviewed|rating from 1 to 5|not part of your order/i.test(error.message);
    return { ok: false, error: own ? error.message : r().failed };
  }
  return { ok: true, status: (data as { status: string })?.status === "pending" ? "pending" : "approved" };
}
