import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { loadThemePreview, PREVIEW_COOKIE } from "@/lib/storefront/theme-preview";

/**
 * "Try on my shop" link: /<shop>/try/<secret id>.
 * Valid (the logged-in owner's own preview, not expired) → remember it in
 * an httpOnly cookie for this shop's pages until it expires, then show
 * the shop. Anything else → the normal shop page.
 * /<shop>/try/end → ends the preview.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/try/[token]">) {
  const { slug, token } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const home = new URL(shop ? `/${shop.slug}` : "/", request.url);
  const res = NextResponse.redirect(home, 303);
  const cookie = { httpOnly: true, sameSite: "lax" as const, secure: request.nextUrl.protocol === "https:", path: `/${slug}` };

  if (!shop || token === "end") {
    res.cookies.set(PREVIEW_COOKIE, "", { ...cookie, maxAge: 0 });
    return res;
  }
  const preview = await loadThemePreview(token, shop.id);
  if (!preview) {
    res.cookies.set(PREVIEW_COOKIE, "", { ...cookie, maxAge: 0 });
    return res;
  }
  const seconds = Math.max(1, Math.floor((new Date(preview.expiresAt).getTime() - Date.now()) / 1000));
  res.cookies.set(PREVIEW_COOKIE, preview.id, { ...cookie, maxAge: seconds });
  return res;
}
