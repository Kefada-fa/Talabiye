/**
 * Signed, short-lived link for the PDF maker's own browser (Step 13.2): the server signs "order X, kind K, until T",
 * its headless Chrome opens /render/invoice/<X>?k=<token>, and that page draws the sheet with the admin client.
 * Kept apart from server-only code so it can be unit-tested; the secret never reaches a browser.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type RenderKind = "invoice" | "gift" | "receipt";
export const RENDER_KINDS: readonly RenderKind[] = ["invoice", "gift", "receipt"];
/** Long enough for Chrome to open the page, short enough to be useless if it leaked. */
export const RENDER_TTL_MS = 2 * 60 * 1000;

function secret(): string | null {
  const base = process.env.CHECKOUT_FORM_SECRET || process.env.SUPABASE_SECRET_KEY;
  return base ? createHmac("sha256", base).update("invoice-render-token").digest("hex") : null;
}
const sign = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

export function signRender(orderId: string, kind: RenderKind, now = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const data = Buffer.from(JSON.stringify({ o: orderId, k: kind, e: now + RENDER_TTL_MS })).toString("base64url");
  return `${data}.${sign(key, data)}`;
}

/** The kind inside a token — only if signed by us, for THIS order, not expired. */
export function readRender(token: string | null | undefined, orderId: string, now = Date.now()): RenderKind | null {
  const key = secret();
  if (!key || !token || token.length > 500) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const good = Buffer.from(sign(key, data));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return null;
  try {
    const o = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as { o?: string; k?: string; e?: number };
    if (o.o !== orderId || typeof o.e !== "number" || o.e <= now || !RENDER_KINDS.includes(o.k as RenderKind)) return null;
    return o.k as RenderKind;
  } catch {
    return null;
  }
}
