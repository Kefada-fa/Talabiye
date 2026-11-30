import "server-only";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { isThemeId } from "./themes";
import { parseThemeSettings } from "./theme-settings";
import { readPreview, type ThemePreview } from "./preview-token";

export { readPreview, signPreview, type ThemePreview } from "./preview-token";

/**
 * "Try on my shop": a private 30-minute preview of a theme + colours.
 *
 * 1. Settings → Theme calls create_theme_preview() (owners) → a secret id.
 * 2. The owner opens <main domain>/<shop>/try/<id>: we check the row with
 *    THEIR login (RLS: only the owner who made it, while it lasts).
 * 3. We turn it into a SIGNED preview token (theme + colours + shop +
 *    expiry; only our server can make one) and keep it in an httpOnly
 *    cookie for the shop's pages — on the main domain directly, or handed
 *    to the shop's subdomain (where the main-domain login cookies don't
 *    reach) as a one-time link that sets the cookie there.
 * 4. The shop layout only trusts a token whose signature, shop and expiry
 *    are right. Customers never have one.
 */
export const PREVIEW_COOKIE = "sf_try";
export const PREVIEW_MINUTES = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The preview row, if the logged-in user may see it (step 2; else null). */
export async function loadThemePreview(id: string, shopId: string): Promise<ThemePreview | null> {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("shop_theme_previews")
    .select("id, shop_id, theme, theme_settings, expires_at")
    .eq("id", id)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (!data || !isThemeId(data.theme)) return null;
  return { theme: data.theme, settings: parseThemeSettings(data.theme_settings), expiresAt: data.expires_at as string };
}

/** The preview in this browser for this shop page, if any (checked). */
export async function currentThemePreview(shopId: string): Promise<ThemePreview | null> {
  return readPreview((await cookies()).get(PREVIEW_COOKIE)?.value, shopId);
}
