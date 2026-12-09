"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { REVIEW_MAX_REPLY } from "@/lib/reviews/review";

export type ReviewActionResult = { ok: true } | { ok: false; error: string };

const R = () => t.backoffice.reviews;
const UUID = /^[0-9a-f-]{36}$/;

/** The review must belong to the CURRENT shop (never trust the browser) and the user must be its owner. */
async function ownerReview(reviewId: string): Promise<ReviewActionResult & { supabase?: Awaited<ReturnType<typeof createClient>> }> {
  if (typeof reviewId !== "string" || !UUID.test(reviewId)) return { ok: false, error: R().failed };
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: R().failed };
  if (ctx.current.role !== "owner") return { ok: false, error: R().ownerOnly };
  const supabase = await createClient();
  const { data } = await supabase.from("order_reviews").select("id").eq("id", reviewId).eq("shop_id", ctx.current.id).maybeSingle();
  if (!data) return { ok: false, error: R().failed };
  return { ok: true, supabase };
}

/** Show on the shop / hide (owners; review_decide checks again). */
export async function decideReviewAction(reviewId: string, status: "approved" | "hidden"): Promise<ReviewActionResult> {
  if (status !== "approved" && status !== "hidden") return { ok: false, error: R().failed };
  const own = await ownerReview(reviewId);
  if (!own.ok || !own.supabase) return own.ok ? { ok: false, error: R().failed } : own;
  const { error } = await own.supabase.rpc("review_decide", { p_review_id: reviewId, p_status: status });
  if (error) {
    console.error("[reviews] decide:", error.message);
    return { ok: false, error: R().failed };
  }
  revalidatePath("/dashboard/reviews");
  return { ok: true };
}

/** Save / remove the owner's public reply (empty = remove). */
export async function replyReviewAction(reviewId: string, text: string): Promise<ReviewActionResult> {
  const reply = String(text ?? "").trim();
  if (reply.length > REVIEW_MAX_REPLY) return { ok: false, error: t.backoffice.reviews.replyHint };
  const own = await ownerReview(reviewId);
  if (!own.ok || !own.supabase) return own.ok ? { ok: false, error: R().failed } : own;
  const { error } = await own.supabase.rpc("review_reply", { p_review_id: reviewId, p_text: reply || null });
  if (error) {
    console.error("[reviews] reply:", error.message);
    return { ok: false, error: R().failed };
  }
  revalidatePath("/dashboard/reviews");
  return { ok: true };
}

/**
 * Remove a review's photos (owners): review_remove_photos empties the review,
 * writes a history line and gives back the file paths, which are then deleted
 * from the "review-photos" bucket with the server key (nobody else can delete there).
 */
export async function removeReviewPhotosAction(reviewId: string): Promise<ReviewActionResult> {
  const own = await ownerReview(reviewId);
  if (!own.ok || !own.supabase) return own.ok ? { ok: false, error: R().failed } : own;
  const { data, error } = await own.supabase.rpc("review_remove_photos", { p_review_id: reviewId });
  if (error) {
    console.error("[reviews] remove photos:", error.message);
    return { ok: false, error: R().failed };
  }
  const paths = ((data ?? []) as string[]).filter((p) => typeof p === "string" && p);
  if (paths.length) {
    const admin = createAdminClient();
    const removed = admin ? await admin.storage.from("review-photos").remove(paths) : null;
    if (!removed || removed.error) console.error("[reviews] photo files not deleted:", removed?.error?.message ?? "no server key");
  }
  revalidatePath("/dashboard/reviews");
  return { ok: true };
}
