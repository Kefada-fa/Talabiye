/**
 * The signed "table session" cookie (10b+ Part B). Opening a table's QR link
 * (<shop>/t/<code>) gives this browser a random DEVICE id; the cookie keeps
 * it with the table code and — once a round was sent — the bill it belongs
 * to. Signed with the server secret, httpOnly: the browser can't change it.
 * The database only ever stores the device id's HASH (never shown anywhere).
 * Kept apart from the server-only code so it can be unit-tested.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TABLE_COOKIE = "sf_table";
/** The cookie itself lasts 12 h; the database ends a session sooner (bill closed, idle hours, New code). */
export const TABLE_COOKIE_MAX_AGE = 12 * 60 * 60;

export type TableToken = {
  shopId: string;
  code: string; // the table's QR code (32 hex)
  device: string; // this browser's random id (32 hex) — only ever sent to the database, which hashes it
  bill: string | null; // the bill this phone sends rounds to (after its first round)
  table: string; // "T5" (display only; the database decides)
  at: number; // when the cookie was made / renewed (ms)
};

export const TABLE_CODE = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string | null {
  const base = process.env.CHECKOUT_FORM_SECRET || process.env.SUPABASE_SECRET_KEY;
  return base ? createHmac("sha256", base).update("table-session-token").digest("hex") : null;
}
const sign = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

/** A new random device id (32 hex). */
export const newDevice = () => randomBytes(16).toString("hex");

/**
 * This browser's device id, kept for a year (httpOnly) — the SAME for every
 * table of the shop, so "Block this phone" also covers its other tables.
 * Signed like the session, so it can't be set to someone else's id.
 * (Clearing cookies or a private window still gives a new device: its first
 * round then waits for a staff OK again.)
 */
export const DEVICE_COOKIE = "sf_dev";
export const DEVICE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export function signDevice(shopId: string, device: string): string | null {
  const key = secret();
  return key && TABLE_CODE.test(device) ? `${device}.${sign(key, `dev:${shopId}:${device}`)}` : null;
}

export function readDevice(token: string | null | undefined, shopId: string): string | null {
  const key = secret();
  if (!key || !token || token.length > 200) return null;
  const [device, sig] = token.split(".");
  if (!device || !sig || !TABLE_CODE.test(device)) return null;
  const good = Buffer.from(sign(key, `dev:${shopId}:${device}`));
  const given = Buffer.from(sig);
  return good.length === given.length && timingSafeEqual(good, given) ? device : null;
}

export function signTable(t: TableToken): string | null {
  const key = secret();
  if (!key) return null;
  const data = Buffer.from(JSON.stringify({ s: t.shopId, c: t.code, d: t.device, b: t.bill, n: t.table, a: t.at })).toString("base64url");
  return `${data}.${sign(key, data)}`;
}

/** The session in a cookie — only if signed by us, for THIS shop, well-formed and not older than the cookie's life. */
export function readTable(token: string | null | undefined, shopId: string, now = Date.now()): TableToken | null {
  const key = secret();
  if (!key || !token || token.length > 2000) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const good = Buffer.from(sign(key, data));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return null;
  try {
    const o = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as Record<string, unknown>;
    if (o.s !== shopId || typeof o.c !== "string" || !TABLE_CODE.test(o.c) || typeof o.d !== "string" || !TABLE_CODE.test(o.d)) return null;
    if (o.b !== null && (typeof o.b !== "string" || !UUID.test(o.b))) return null;
    if (typeof o.n !== "string" || !/^[A-Z0-9]{1,20}$/.test(o.n) || typeof o.a !== "number") return null;
    if (o.a > now + 60_000 || now - o.a > TABLE_COOKIE_MAX_AGE * 1000) return null;
    return { shopId, code: o.c, device: o.d, bill: o.b as string | null, table: o.n, at: o.a };
  } catch {
    return null;
  }
}
