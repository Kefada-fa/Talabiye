/**
 * Signed "Try on my shop" preview tokens (see theme-preview.ts). Kept
 * apart from the server-only code so it can be unit-tested; only server
 * code uses it (the secret never reaches the browser).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { isThemeId, type ThemeId } from "./themes";
import { parseThemeSettings, serializeThemeSettings, type ThemeSettings } from "./theme-settings";

export type ThemePreview = { theme: ThemeId; settings: ThemeSettings; expiresAt: string };

function secret(): string | null {
  const own = process.env.CHECKOUT_FORM_SECRET;
  const base = own || process.env.SUPABASE_SECRET_KEY;
  return base ? createHmac("sha256", base).update("theme-preview-token").digest("hex") : null;
}
const sign = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

/** Signed token for a preview of one shop (null = no secret configured). */
export function signPreview(shopId: string, p: ThemePreview): string | null {
  const key = secret();
  if (!key) return null;
  const data = Buffer.from(JSON.stringify({ s: shopId, t: p.theme, c: serializeThemeSettings(p.settings), e: Date.parse(p.expiresAt) })).toString("base64url");
  return `${data}.${sign(key, data)}`;
}

/** The preview inside a token — only if signed by us, for THIS shop, not expired. */
export function readPreview(token: string | null | undefined, shopId: string, now = Date.now()): ThemePreview | null {
  const key = secret();
  if (!key || !token || token.length > 6000) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const good = Buffer.from(sign(key, data));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return null;
  try {
    const o = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as { s?: string; t?: string; c?: unknown; e?: number };
    if (o.s !== shopId || !isThemeId(o.t) || typeof o.e !== "number" || o.e <= now) return null;
    return { theme: o.t, settings: parseThemeSettings(o.c), expiresAt: new Date(o.e).toISOString() };
  } catch {
    return null;
  }
}
