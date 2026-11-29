import "server-only";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { isThemeId, type ThemeId } from "./themes";
import { parseThemeSettings, type ThemeSettings } from "./theme-settings";

/**
 * "Try on my shop": a private 30-minute preview of a theme + colours.
 *
 * 1. Settings → Theme calls create_theme_preview() (owners) → a secret id.
 * 2. The owner opens /<shop>/try/<id>: we check the id with THEIR login
 *    (RLS: only the owner who made it, while it lasts), then keep it in an
 *    httpOnly cookie scoped to that shop's pages, for 30 minutes.
 * 3. The shop layout reads the cookie and checks the row again (same RLS),
 *    so a copied link or cookie shows nothing to anyone else.
 * Customers never see it: their pages have no such cookie.
 */
export const PREVIEW_COOKIE = "sf_try";
export const PREVIEW_MINUTES = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ThemePreview = { id: string; theme: ThemeId; settings: ThemeSettings; expiresAt: string };

/** The preview row, if the logged-in user may see it (else null). */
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
  return { id: data.id as string, theme: data.theme, settings: parseThemeSettings(data.theme_settings), expiresAt: data.expires_at as string };
}

/** The preview in this browser for this shop page, if any (checked). */
export async function currentThemePreview(shopId: string): Promise<ThemePreview | null> {
  const id = (await cookies()).get(PREVIEW_COOKIE)?.value;
  if (!id) return null;
  return loadThemePreview(id, shopId);
}
