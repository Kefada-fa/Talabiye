"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getKitchenOrders, type KitchenOrder } from "@/lib/restaurant/kitchen";

/*
 * Kitchen screen actions (members). The shop always comes from the
 * server's dashboard context; the database functions check membership
 * and the allowed steps again.
 */
const k = t.backoffice.restaurant.kitchen;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type KitchenResult = { ok: true; orders: KitchenOrder[] } | { ok: false; error: string };

async function fresh(): Promise<KitchenResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: k.errors.generic };
  const orders = await getKitchenOrders(ctx.current.id);
  return orders ? { ok: true, orders } : { ok: false, error: k.errors.generic };
}

/** The screen asks every few seconds. */
export async function getKitchenOrdersAction(): Promise<KitchenResult> {
  return fresh();
}

function friendly(error: { message: string }): string {
  console.error("[kitchen]", error.message);
  // Our own function messages are written for people.
  return /violates|syntax|invalid input|permission|not found/i.test(error.message) ? k.errors.generic : error.message;
}

/** Accept a new order with a prep time (minutes). */
export async function kitchenAcceptAction(orderId: string, prep: number): Promise<KitchenResult> {
  if (!UUID.test(orderId) || !Number.isInteger(prep) || prep < 1 || prep > 600) return { ok: false, error: k.errors.generic };
  const { error } = await (await createClient()).rpc("kitchen_accept", { p_order_id: orderId, p_prep_minutes: prep });
  if (error) return { ok: false, error: friendly(error) };
  return fresh();
}

/** Ready / Done / back to Preparing. */
export async function kitchenStateAction(orderId: string, state: "ready" | "done" | "preparing"): Promise<KitchenResult> {
  if (!UUID.test(orderId) || !["ready", "done", "preparing"].includes(state)) return { ok: false, error: k.errors.generic };
  const { error } = await (await createClient()).rpc("kitchen_set_state", { p_order_id: orderId, p_state: state });
  if (error) return { ok: false, error: friendly(error) };
  return fresh();
}
