"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { kickOutbox } from "@/lib/notifications/outbox";
import { createClient } from "@/lib/supabase/server";

const B = t.backoffice.backInStock;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Result = { ok: true; n: number } | { ok: false; error: string };

/** "Notified" ticks (after the WhatsApp message). The shop comes from the switcher, never from the browser. */
export async function markNotifiedAction(ids: string[]): Promise<Result> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "back_in_stock_view") || !Array.isArray(ids) || !ids.every((x) => UUID.test(x))) return { ok: false, error: B.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("stock_wait_notified", { p_shop: ctx.current.id, p_ids: ids.slice(0, 500) });
  if (error) {
    console.error("[back in stock] notified:", error.message);
    return { ok: false, error: B.error };
  }
  revalidatePath("/dashboard/back-in-stock");
  return { ok: true, n: Number(data ?? 0) };
}

/** "Email them": one email per waiting customer with an email account (outbox stock.back), sent right away. */
export async function emailWaitersAction(productId: string, variantId: string | null): Promise<Result> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "back_in_stock_view") || !UUID.test(productId) || (variantId !== null && !UUID.test(variantId))) return { ok: false, error: B.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("stock_wait_email", { p_shop: ctx.current.id, p_product: productId, p_variant: variantId });
  if (error) {
    if (!error.message.includes("stock_wait_not_back")) console.error("[back in stock] email:", error.message);
    return { ok: false, error: error.message.includes("stock_wait_not_back") ? B.notBack : B.error };
  }
  kickOutbox(true);
  revalidatePath("/dashboard/back-in-stock");
  return { ok: true, n: Number(data ?? 0) };
}
