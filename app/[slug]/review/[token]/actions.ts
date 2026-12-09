"use server";

import { randomUUID } from "node:crypto";
import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getReviewOrder, REVIEW_TOKEN, reviewHit, type SentReview } from "@/lib/storefront/review-order";
import { PROOF_MAX_BYTES, proofKind } from "@/lib/checkout/proof-file";
import { REVIEW_MAX_PHOTOS, REVIEW_MAX_TEXT, reviewRefusal } from "@/lib/reviews/review";

export type SendReviewResult = { ok: true; review: SentReview } | { ok: false; error: string };

const BUCKET = "review-photos";
const F = () => t.reviews.form;

/**
 * Sends THE review of an order from the review page. The secret token decides
 * which order; the database (server-only review_send) checks everything again:
 * delivered / picked up, one per order, thumbs only for items of the order,
 * photos only in the shop's own folder. Photos: the real bytes must be WebP or
 * JPEG, max 300 KB each, uploaded with the server key; a refused review deletes
 * them again. Limit: 10 sends an hour per IP.
 */
export async function sendReviewAction(slug: string, token: string, formData: FormData): Promise<SendReviewResult> {
  if (typeof token !== "string" || !REVIEW_TOKEN.test(token)) return { ok: false, error: F().invalid };
  const stars = Number(formData.get("stars"));
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { ok: false, error: F().chooseStars };
  const text = String(formData.get("text") ?? "").trim();
  if (text.length > REVIEW_MAX_TEXT) return { ok: false, error: F().tooLong };
  const files = formData.getAll("photo").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length > REVIEW_MAX_PHOTOS || files.some((f) => f.size > PROOF_MAX_BYTES)) return { ok: false, error: F().photoBad };

  if (!(await reviewHit("review_send"))) return { ok: false, error: F().slow };
  const order = await getReviewOrder(token);
  if (!order || order.shopSlug !== slug) return { ok: false, error: F().invalid };
  if (order.review) return { ok: false, error: F().done };

  // Thumbs: only items of this order, "up" / "down".
  const thumbs: Record<string, "up" | "down"> = {};
  try {
    const raw = JSON.parse(String(formData.get("thumbs") ?? "{}")) as Record<string, unknown>;
    for (const i of order.items) if (raw[i.productId] === "up" || raw[i.productId] === "down") thumbs[i.productId] = raw[i.productId] as "up" | "down";
  } catch {
    // no thumbs
  }

  const admin = createAdminClient();
  if (!admin) return { ok: false, error: F().failed };

  const paths: string[] = [];
  const cleanup = async () => {
    if (paths.length) await admin.storage.from(BUCKET).remove(paths);
  };
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = proofKind(bytes);
    if (!ext) {
      await cleanup();
      return { ok: false, error: F().photoBad };
    }
    const path = `${order.shopId}/${randomUUID()}.${ext}`;
    const up = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: ext === "webp" ? "image/webp" : "image/jpeg", upsert: false });
    if (up.error) {
      console.error("[review] photo upload failed:", up.error.message);
      await cleanup();
      return { ok: false, error: F().failed };
    }
    paths.push(path);
  }

  const showName = formData.get("show_name") === "1";
  const { data, error } = await admin.rpc("review_send", {
    p_token: token,
    p_stars: stars,
    p_text: text || null,
    p_show_name: showName,
    p_thumbs: thumbs,
    p_photos: paths,
  });
  if (error) {
    await cleanup();
    const code = reviewRefusal(error.message);
    if (!code) console.error("[review] review_send:", error.message);
    return { ok: false, error: code ? F()[code] : F().failed };
  }
  const status = (data as { status?: string } | null)?.status === "approved" ? "approved" : "pending";
  return {
    ok: true,
    review: {
      rating: stars,
      text: text || null,
      name: showName ? order.nameShort : null,
      photos: paths,
      reply: null,
      createdAt: new Date().toISOString(),
      status,
    },
  };
}
