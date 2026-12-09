/**
 * Verified reviews (Step 11 D): rules shared by the review page, its server
 * action and the tests. The database (review_send) checks the same again.
 */
export const REVIEW_MAX_TEXT = 1000;
export const REVIEW_MAX_PHOTOS = 3;
export const REVIEW_MAX_REPLY = 500;

/** The database's refusal ("review_done: …") → which message to show. */
export type ReviewRefusal = "closed" | "done" | "chooseStars" | "tooLong" | "photoBad";
export function reviewRefusal(message: string | null | undefined): ReviewRefusal | null {
  const m = message ?? "";
  if (m.includes("review_done")) return "done";
  if (m.includes("review_closed")) return "closed";
  if (m.includes("review_stars")) return "chooseStars";
  if (m.includes("review_text")) return "tooLong";
  if (m.includes("review_photos")) return "photoBad";
  if (m.includes("review_thumbs")) return "closed";
  return null;
}

/** "Rami Khoury" → "Rami K." (same as the database's private.short_name). */
export function shortName(name: string | null | undefined): string | null {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const out = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  return out.slice(0, 40);
}

/** "Rana K." → "Rana" (the thank-you greeting). */
export function firstNameOf(short: string | null | undefined): string | null {
  const first = (short ?? "").trim().split(/\s+/)[0];
  return first || null;
}

/** The shop's average: one number for all approved reviews (null = none yet). */
export function shopAverage(reviews: { rating: number }[]): { avg: number; count: number } | null {
  if (reviews.length === 0) return null;
  return { avg: Math.round((reviews.reduce((n, r) => n + r.rating, 0) / reviews.length) * 10) / 10, count: reviews.length };
}
