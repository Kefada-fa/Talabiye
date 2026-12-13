"use server";

import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { getTrack } from "@/lib/storefront/track-data";
import { waitsForWhish } from "@/lib/orders/track";
import { saveWhishProof, type ProofResult } from "@/lib/checkout/proof-upload";
import { playGame, type PlayResult } from "@/lib/loyalty/game-data";

/** "Spin" / "Scratch" (Loyalty Part 4): the private tracking link is the proof; the server picks the prize. */
export async function playGameAction(slug: string, token: string): Promise<PlayResult> {
  if (typeof slug !== "string" || typeof token !== "string") return { ok: false, error: "game_none" };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: "game_none" };
  return playGame(shop.id, token);
}

/**
 * The Whish screenshot from the tracking page (Step 11 C2): the private
 * tracking link is the proof that this is the customer's order. The order is
 * read again on the server (rate-limited) and must still wait for Whish.
 */
export async function uploadTrackProofAction(slug: string, token: string, formData: FormData): Promise<ProofResult> {
  const w = t.order.whish;
  if (typeof slug !== "string" || typeof token !== "string") return { ok: false, error: w.error };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: w.error };
  const r = await getTrack(shop.id, token);
  if (!r.ok) return { ok: false, error: r.reason === "slow" ? w.rateLimited : w.error };
  if (!waitsForWhish(r.order)) return { ok: false, error: w.closed };
  return saveWhishProof(shop.id, r.order.id, formData);
}
