"use server";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug } from "@/lib/storefront/data";
import { readWhishToken, WHISH_COOKIE } from "@/lib/checkout/whish-token";

/*
 * The customer's Whish screenshot (Step 11 A2). Only the browser that
 * placed the order has the signed cookie for it; the file goes to the
 * PRIVATE "payment-proofs" bucket with the server key and the database
 * (whish_proof_saved, server-only) checks the order and the file name again.
 */
const PROOFS_BUCKET = "payment-proofs";
const MAX_BYTES = 300 * 1024;
const TYPES: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };

export type ProofResult = { ok: true } | { ok: false; error: string };

export async function uploadWhishProofAction(slug: string, orderNumber: number, formData: FormData): Promise<ProofResult> {
  const w = t.order.whish;
  if (typeof slug !== "string" || !Number.isInteger(orderNumber)) return { ok: false, error: w.error };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: w.error };
  const token = readWhishToken((await cookies()).get(WHISH_COOKIE)?.value, shop.id, orderNumber);
  if (!token) return { ok: false, error: w.expired };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: w.error };
  const ext = TYPES[file.type];
  if (!ext) return { ok: false, error: t.backoffice.settings.image.badType };
  if (file.size > MAX_BYTES) return { ok: false, error: w.tooBig };

  const admin = createAdminClient();
  if (!admin) return { ok: false, error: w.error };
  const path = `${shop.id}/${token.order}/${randomUUID()}.${ext}`;
  const up = await admin.storage.from(PROOFS_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (up.error) {
    console.error("[whish] upload failed:", up.error.message);
    return { ok: false, error: w.error };
  }
  const { data, error } = await admin.rpc("whish_proof_saved", { p_order_id: token.order, p_path: path });
  if (error) {
    await admin.storage.from(PROOFS_BUCKET).remove([path]);
    console.error("[whish] proof not saved:", error.message);
    return { ok: false, error: /not waiting/i.test(error.message) ? w.closed : w.error };
  }
  const old = (data as { old_path?: string | null } | null)?.old_path;
  if (old) await admin.storage.from(PROOFS_BUCKET).remove([old]);
  return { ok: true };
}
