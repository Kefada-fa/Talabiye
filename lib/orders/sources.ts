import { t } from "@/lib/i18n";

/**
 * Where an order came from (orders.source; same list as the DB check orders_source_check).
 * website + table = placed by the customer online (the only orders loyalty looks at: private.online_order);
 * the others are entered by the shop ("+ New order", counter sale) and start confirmed.
 */
export const ORDER_SOURCES = ["website", "table", "whatsapp", "instagram", "phone", "other", "counter", "exchange"] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

/** What staff pick on "+ New order" (Counter is set by "Customer is here — pay now"). */
export const PICKABLE_SOURCES = ["whatsapp", "instagram", "phone", "other"] as const satisfies readonly OrderSource[];

export function isOrderSource(x: unknown): x is OrderSource {
  return typeof x === "string" && (ORDER_SOURCES as readonly string[]).includes(x);
}

/** Placed by the customer online (website or a table QR) = = private.online_order. */
export function isOnlineOrder(source: OrderSource): boolean {
  return source === "website" || source === "table";
}

export function sourceLabel(source: OrderSource): string {
  return t.backoffice.orderSources[source];
}
