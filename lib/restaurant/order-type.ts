import { fill, t } from "../i18n";
/**
 * The customer's Delivery / Pickup / Dine-in choice on a Menu shop,
 * remembered in this browser (per shop). The checkout starts from it
 * (Part C); place_order checks the type is allowed.
 */
export const ORDER_TYPES = ["delivery", "pickup", "dine_in"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

const key = (slug: string) => `sf:otype:${slug}`;

/**
 * The shop's order types, in order. dineIn = whether Dine-in may be offered
 * HERE: never on the normal shop page's switch (dine-in comes from a table
 * QR link, 10b+); at checkout only with "Allow dine-in without a table QR".
 */
export const dineInAllowed = (s: { restaurantOn: boolean; dineInOn: boolean; dineInNoQr: boolean }, fromTableLink = false) =>
  s.restaurantOn && s.dineInOn && (s.dineInNoQr || fromTableLink);
export function shopOrderTypes(shop: { deliveryOn: boolean; pickupOn: boolean }, dineInOn: boolean): OrderType[] {
  const out: OrderType[] = [];
  if (shop.deliveryOn) out.push("delivery");
  if (shop.pickupOn) out.push("pickup");
  if (dineInOn) out.push("dine_in");
  return out;
}

/** The remembered choice (if the shop still offers it), else the first one. */
export function readOrderType(slug: string, allowed: OrderType[]): OrderType | null {
  try {
    const v = window.localStorage.getItem(key(slug));
    if (v && (allowed as string[]).includes(v)) return v as OrderType;
  } catch {
    // storage blocked: the first type
  }
  return allowed[0] ?? null;
}

/** Other parts of the page (dish list, cart guard) follow the choice. */
export const ORDER_TYPE_EVENT = "sf:otype";

export function saveOrderType(slug: string, type: OrderType) {
  try {
    window.dispatchEvent(new CustomEvent(ORDER_TYPE_EVENT, { detail: { slug, type } }));
  } catch {
    // no window (tests)
  }
  try {
    window.localStorage.setItem(key(slug), type);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}

// ---------------------------------------------------------------------
// "Available for" (every item and meal deal; place_order checks it too)
// ---------------------------------------------------------------------
/** products.order_types → known types, in order (empty/unknown = all). */
export function readOrderTypes(x: unknown): OrderType[] {
  const list = Array.isArray(x) ? ORDER_TYPES.filter((t) => x.includes(t)) : [];
  return list.length ? list : [...ORDER_TYPES];
}

export const availableFor = (p: { orderTypes: OrderType[] }, type: OrderType) => p.orderTypes.includes(type);

/**
 * A short note when the item is NOT available for every order type the
 * shop offers: "Delivery only" / "Delivery & Pickup only". Null = all.
 */
export function orderTypesNote(p: { orderTypes: OrderType[] }, offered: OrderType[]): string | null {
  if (offered.length < 2) return null;
  const ok = offered.filter((t) => p.orderTypes.includes(t));
  if (ok.length === offered.length || ok.length === 0) return null;
  const words = t.dish.types;
  if (ok.length === 1) return t.orderTypes.only[ok[0]];
  return fill(t.orderTypes.two, { a: words[ok[0]], b: words[ok[1]] });
}

/** The order types this shop offers on its pages (for the notes above). */
export function offeredTypes(shop: { deliveryOn: boolean; pickupOn: boolean }, menu: { settings: { restaurantOn: boolean; dineInOn: boolean } } | null): OrderType[] {
  return shopOrderTypes(shop, !!menu?.settings.restaurantOn && menu.settings.dineInOn);
}
