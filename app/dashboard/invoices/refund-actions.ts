"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";

/*
 * "Refund sent by Whish" (members, right "refund"). refund_sent checks the order is this member's shop and that a
 * refund is owed; it records the refund (order_refunds), clears "Refund owed" and writes the history.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function refundSentAction(orderId: string, note: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || typeof orderId !== "string" || !UUID.test(orderId)) return { ok: false, error: t.backoffice.newOrder.errors.generic };
  const { error } = await (await createClient()).rpc("refund_sent", {
    p_order: orderId,
    p_note: typeof note === "string" ? note.trim().slice(0, 300) || null : null,
  });
  if (error) {
    if (error.code === ORDER_ERROR_STATE) return { ok: false, error: orderErrorText(error.message, error.details) ?? t.backoffice.newOrder.errors.generic };
    return { ok: false, error: t.backoffice.newOrder.errors.generic };
  }
  return { ok: true };
}
