/**
 * "Orders placed on this phone" (Step 11 add-on). After a checkout, the order's
 * number + tracking token go into the signed httpOnly `sf_placed` cookie on
 * this shop's path (max 5 orders, 30 days). The shop shows "Your order
 * GLOD-0012 · Track" while one of them is still on its way.
 *
 * PRIVACY: this only ever holds orders placed FROM THIS BROWSER. It never
 * looks anything up by phone and never opens My orders (anyone can type
 * someone else's phone at checkout) — My orders still needs the private
 * WhatsApp link. Signed (HMAC with the server secret) and bound to the shop,
 * so a copied or edited cookie shows nothing.
 * Kept apart from the server-only code so it can be unit-tested.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const PLACED_COOKIE = "sf_placed";
export const PLACED_MAX = 5;
export const PLACED_MAX_AGE = 30 * 24 * 60 * 60; // seconds
/** A finished order leaves the list this long after it finished. */
export const PLACED_DONE_KEEP_MS = 24 * 60 * 60 * 1000;

/** n = invoice number shown ("GLOD-0012"), k = the order's tracking token, at = placed (ms). */
export type PlacedOrder = { n: string; k: string; at: number };
/** What the database says about one of them (read by tracking token, this shop only). */
export type PlacedState = { status: string; stage: string | null; stageAt: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[0-9a-f]{48}$/;
const NUMBER = /^[A-Za-z0-9-]{1,40}$/;
const DONE_STAGES = new Set(["delivered", "picked_up", "served", "returned"]);

function secret(): string | null {
  const base = process.env.CHECKOUT_FORM_SECRET || process.env.SUPABASE_SECRET_KEY;
  return base ? createHmac("sha256", base).update("placed-orders").digest("hex") : null;
}
const sign = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

const fresh = (o: PlacedOrder, now: number) => o.at <= now + 60_000 && now - o.at < PLACED_MAX_AGE * 1000;
const valid = (o: unknown): o is PlacedOrder => {
  const x = o as PlacedOrder;
  return !!x && typeof x.n === "string" && NUMBER.test(x.n) && typeof x.k === "string" && TOKEN.test(x.k) && Number.isFinite(x.at);
};

/** Newest first, no repeats, nothing older than 30 days, at most 5. */
export function tidyPlaced(list: PlacedOrder[], now = Date.now()): PlacedOrder[] {
  const seen = new Set<string>();
  return [...list]
    .filter((o) => valid(o) && fresh(o, now))
    .sort((a, b) => b.at - a.at)
    .filter((o) => (seen.has(o.k) ? false : (seen.add(o.k), true)))
    .slice(0, PLACED_MAX);
}

/** The list with a new order added (the oldest drops out past 5). */
export function addPlaced(list: PlacedOrder[], order: { n: string; k: string }, now = Date.now()): PlacedOrder[] {
  return tidyPlaced([{ n: order.n, k: order.k, at: now }, ...list], now);
}

export function signPlaced(shopId: string, list: PlacedOrder[], now = Date.now()): string | null {
  const key = secret();
  if (!key || !UUID.test(shopId)) return null;
  const body = Buffer.from(JSON.stringify({ s: shopId, o: tidyPlaced(list, now) })).toString("base64url");
  return `${body}.${sign(key, body)}`;
}

/** This browser's orders for THIS shop — [] when unsigned, edited, from another shop or empty. */
export function readPlaced(token: string | null | undefined, shopId: string, now = Date.now()): PlacedOrder[] {
  const key = secret();
  if (!key || !token || token.length > 2000) return [];
  const [body, sig] = token.split(".");
  if (!body || !sig) return [];
  const good = Buffer.from(sign(key, body));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return [];
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { s?: string; o?: unknown };
    if (p.s !== shopId || !Array.isArray(p.o)) return [];
    return tidyPlaced(p.o as PlacedOrder[], now);
  } catch {
    return [];
  }
}

/** Delivered / picked up / served / returned, cancelled or refused = nothing left to follow. */
export function placedFinished(s: PlacedState): boolean {
  return s.status === "cancelled" || s.status === "refused" || (s.stage !== null && DONE_STAGES.has(s.stage));
}

/**
 * The orders the bar shows: ONLY those in this browser's list (states for
 * anything else are ignored), still on their way, newest first.
 */
export function barOrders(list: PlacedOrder[], states: Map<string, PlacedState>): PlacedOrder[] {
  return list.filter((o) => {
    const s = states.get(o.k);
    return !!s && !placedFinished(s);
  });
}

/** What stays saved: unknown orders go; finished ones stay 24 h after they finished. */
export function keepPlaced(list: PlacedOrder[], states: Map<string, PlacedState>, now = Date.now()): PlacedOrder[] {
  return list.filter((o) => {
    const s = states.get(o.k);
    if (!s) return false;
    if (!placedFinished(s)) return true;
    const at = s.stageAt ? Date.parse(s.stageAt) : NaN;
    return Number.isFinite(at) && now - at < PLACED_DONE_KEEP_MS;
  });
}
