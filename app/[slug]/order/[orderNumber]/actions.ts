"use server";

import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug } from "@/lib/storefront/data";
import { readWhishToken, WHISH_COOKIE } from "@/lib/checkout/whish-token";
import { PROOF_MAX_BYTES, proofKind, proofRefusal } from "@/lib/checkout/proof-file";
import { clientIp } from "@/lib/net/client-ip";

/*
 * The customer's Whish screenshot (Step 11 A2 + limits). Only the browser that
 * placed the order has the signed cookie for it (that order's page only).
 * 1. whish_proof_start (server-only): the order still waits for Whish, has
 *    fewer than 2 files, and the IP / order are under their rate limits.
 * 2. The real bytes must be WebP or JPEG, max 300 KB.
 * 3. Upload to the PRIVATE "payment-proofs" bucket with the server key.
 * 4. whish_proof_saved (server-only) checks it all again and saves the path.
 */
const PROOFS_BUCKET = "payment-proofs";

export type ProofResult = { ok: true; left: number } | { ok: false; error: string };

export async function uploadWhishProofAction(slug: string, orderNumber: number, formData: FormData): Promise<ProofResult> {
  const w = t.order.whish;
  const refused = (message: string | undefined): ProofResult => {
    const r = proofRefusal(message);
    return { ok: false, error: r ? w[r] : w.error };
  };
  if (typeof slug !== "string" || !Number.isInteger(orderNumber)) return { ok: false, error: w.error };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: w.error };
  const token = readWhishToken((await cookies()).get(WHISH_COOKIE)?.value, shop.id, orderNumber);
  if (!token) return { ok: false, error: w.expired };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: w.error };
  if (file.size > PROOF_MAX_BYTES) return { ok: false, error: w.tooBig };

  const admin = createAdminClient();
  if (!admin) return { ok: false, error: w.error };

  const start = await admin.rpc("whish_proof_start", { p_order_id: token.order, p_ip: clientIp(await headers()) ?? "" });
  if (start.error) return refused(start.error.message);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = proofKind(bytes);
  if (!ext) return { ok: false, error: w.badType };

  const path = `${shop.id}/${token.order}/${randomUUID()}.${ext}`;
  const up = await admin.storage
    .from(PROOFS_BUCKET)
    .upload(path, bytes, { contentType: ext === "webp" ? "image/webp" : "image/jpeg", upsert: false });
  if (up.error) {
    console.error("[whish] upload failed:", up.error.message);
    return { ok: false, error: w.error };
  }
  const { data, error } = await admin.rpc("whish_proof_saved", { p_order_id: token.order, p_path: path });
  if (error) {
    await admin.storage.from(PROOFS_BUCKET).remove([path]);
    console.error("[whish] proof not saved:", error.message);
    return refused(error.message);
  }
  const left = Number((data as { left?: number } | null)?.left ?? 0);
  return { ok: true, left: Math.max(0, left) };
}
