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
import { matchArea } from "../delivery/price-lists";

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

/**
 * The checkout's "Free delivery from $X" line under the summary (null = hide):
 * delivery only; in own-areas mode it follows the CHOSEN area (its own
 * amount, else the shop's; nothing before an area is chosen); hidden once
 * the order already gets free delivery.
 */
export function freeDeliveryHint(
  shop: FreeSetting,
  o: { method: string; ownAreas: boolean; area: Pick<ShopArea, "freeOver"> | null; subtotal: number },
): number | null {
  if (o.method !== "delivery") return null;
  if (o.ownAreas && !o.area) return null;
  const over = o.ownAreas ? freeOverFor(shop, o.area) : shop.freeDeliveryOn ? shop.freeDeliveryAbove : null;
  return over !== null && o.subtotal < over ? over : null;
}

/** Minimum order: the higher of the shop's and the area's (null = none). */
export function orderMinimum(shopMin: number | null, area: Pick<ShopArea, "minOrder"> | null): number | null {
  const all = [shopMin, area?.minOrder ?? null].filter((x): x is number => x !== null);
  return all.length ? Math.max(...all) : null;
}

const key = (slug: string) => `sf:area:${slug}`;

/** What we remember: {"id", "name"} (older browsers: the id alone). */
export function parseRemembered(v: string | null): { id: string; name: string | null } | null {
  if (!v) return null;
  try {
    const x = JSON.parse(v) as { id?: unknown; name?: unknown };
    if (x && typeof x.id === "string") return { id: x.id, name: typeof x.name === "string" ? x.name : null };
  } catch {
    // an older plain id
  }
  return { id: v, name: null };
}

/**
 * The area chosen at checkout last time (this browser), in TODAY's list: by id, else by name (the
 * Main company or own ↔ company may have changed the list). Null = ask again (no error, no wrong fee).
 */
export function readArea(slug: string, areas: { id: string; name?: Localized }[]): string | null {
  try {
    const r = parseRemembered(window.localStorage.getItem(key(slug)));
    return matchArea(r, areas.map((a) => ({ id: a.id, name: a.name ?? {} })))?.id ?? null;
  } catch {
    return null;
  }
}

export function saveArea(slug: string, area: { id: string; name?: Localized }) {
  try {
    const name = Object.values(area.name ?? {}).find((v) => typeof v === "string" && v.trim() !== "") ?? null;
    window.localStorage.setItem(key(slug), JSON.stringify({ id: area.id, name }));
  } catch {
    // storage blocked
  }
}
