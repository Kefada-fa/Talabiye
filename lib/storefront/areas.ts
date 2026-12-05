/**
 * The shop's own delivery areas (Settings → Delivery → "My own areas"):
 * fee, minimum and free delivery per area. The SAME rules as place_order
 * (migration 20261208100000), which decides the real numbers:
 *   - minimum order = the HIGHER of the shop's and the area's;
 *   - free delivery = the area's "free over $X"; without one, the shop's
 *     free-delivery setting.
 * Pure functions (unit-tested) + the area remembered in this browser.
 */
import type { Localized } from "../i18n/owner-text";

export type ShopArea = {
  id: string;
  name: Localized;
  fee: number;
  minOrder: number | null;
  freeOver: number | null;
  extraMinutes: number;
};

type FreeSetting = { freeDeliveryOn: boolean; freeDeliveryAbove: number | null };

/** "Free delivery from $X" for this area (null = no free delivery). */
export function freeOverFor(shop: FreeSetting, area: Pick<ShopArea, "freeOver"> | null): number | null {
  if (area && area.freeOver !== null) return area.freeOver;
  return shop.freeDeliveryOn ? shop.freeDeliveryAbove : null;
}

/** The delivery fee to this area for a subtotal. */
export function areaDelivery(shop: FreeSetting, area: Pick<ShopArea, "fee" | "freeOver">, subtotal: number): { fee: number; free: boolean } {
  const over = freeOverFor(shop, area);
  const free = over !== null && subtotal >= over;
  return { fee: free ? 0 : area.fee, free };
}

/** Minimum order: the higher of the shop's and the area's (null = none). */
export function orderMinimum(shopMin: number | null, area: Pick<ShopArea, "minOrder"> | null): number | null {
  const all = [shopMin, area?.minOrder ?? null].filter((x): x is number => x !== null);
  return all.length ? Math.max(...all) : null;
}

const key = (slug: string) => `sf:area:${slug}`;

/** The area chosen at checkout last time (this browser), if the shop still has it. */
export function readArea(slug: string, areas: { id: string }[]): string | null {
  try {
    const v = window.localStorage.getItem(key(slug));
    return v && areas.some((a) => a.id === v) ? v : null;
  } catch {
    return null;
  }
}

export function saveArea(slug: string, id: string) {
  try {
    window.localStorage.setItem(key(slug), id);
  } catch {
    // storage blocked
  }
}
