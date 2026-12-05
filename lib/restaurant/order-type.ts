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

export function saveOrderType(slug: string, type: OrderType) {
  try {
    window.localStorage.setItem(key(slug), type);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}
