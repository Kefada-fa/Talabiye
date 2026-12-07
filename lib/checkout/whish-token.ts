/**
 * The signed "Whish" cookie (Step 11 A2). Set by the checkout on the new
 * order's page only (httpOnly, path = that order page), so THIS browser can
 * upload the payment screenshot for THIS order — and nothing else. Signed
 * like the table session (HMAC with the server secret); the order id stays
 * inside the cookie and never reaches the page.
 * Kept apart from the server-only code so it can be unit-tested.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const WHISH_COOKIE = "sf_whish";
/** Long enough to pay late and still upload (the shop's limit is at most 2 h). */
export const WHISH_COOKIE_MAX_AGE = 6 * 60 * 60;

export type WhishToken = { order: string; shop: string; number: number; exp: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string | null {
  const base = process.env.CHECKOUT_FORM_SECRET || process.env.SUPABASE_SECRET_KEY;
  return base ? createHmac("sha256", base).update("whish-proof-token").digest("hex") : null;
}
const sign = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

export function signWhishToken(t: { order: string; shop: string; number: number }, now = Date.now()): string | null {
  const key = secret();
  if (!key || !UUID.test(t.order) || !UUID.test(t.shop) || !Number.isInteger(t.number)) return null;
  const body = Buffer.from(JSON.stringify({ order: t.order, shop: t.shop, number: t.number, exp: now + WHISH_COOKIE_MAX_AGE * 1000 })).toString("base64url");
  return `${body}.${sign(key, body)}`;
}

/** The order this browser may upload for — only for that shop + order number, before it expires. */
export function readWhishToken(token: string | null | undefined, shopId: string, number: number, now = Date.now()): WhishToken | null {
  const key = secret();
  if (!key || !token || token.length > 600) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const good = Buffer.from(sign(key, body));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as WhishToken;
    if (!UUID.test(t.order) || t.shop !== shopId || t.number !== number || !(t.exp > now)) return null;
    return t;
  } catch {
    return null;
  }
}
