"use server";

import { cookies } from "next/headers";
import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { readWhishToken, WHISH_COOKIE } from "@/lib/checkout/whish-token";
import { saveWhishProof, type ProofResult } from "@/lib/checkout/proof-upload";

export type { ProofResult };

/*
 * The customer's Whish screenshot from the order page (Step 11 A2 + limits).
 * Only the browser that placed the order has the signed cookie for it (that
 * order's page only); saveWhishProof does the checks + upload.
 */
export async function uploadWhishProofAction(slug: string, orderNumber: number, formData: FormData): Promise<ProofResult> {
  const w = t.order.whish;
  if (typeof slug !== "string" || !Number.isInteger(orderNumber)) return { ok: false, error: w.error };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: w.error };
  const token = readWhishToken((await cookies()).get(WHISH_COOKIE)?.value, shop.id, orderNumber);
  if (!token) return { ok: false, error: w.expired };
  return saveWhishProof(shop.id, token.order, formData);
}
