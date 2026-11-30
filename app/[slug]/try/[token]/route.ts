import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { loadThemePreview, PREVIEW_COOKIE, readPreview, signPreview } from "@/lib/storefront/theme-preview";
import { isMainHost, rootDomain, shopCookiePath, shopHref } from "@/lib/storefront/shop-url";

/**
 * "Try on my shop" links.
 *   <main>/<shop>/try/<preview id>  → checks the OWNER's login (RLS), then
 *        keeps a signed preview in a cookie — or, when the shop has its own
 *        subdomain, hands the signed preview over: <shop>.<root>/try/go?k=…
 *   <shop page>/try/go?k=<signed>   → sets the cookie on that address.
 *   <shop page>/try/end             → ends the preview.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/try/[token]">) {
  const { slug, token } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const base = shop?.base ?? `/${slug}`;
  // Back to the shop on the address the browser used (on a subdomain the
  // request's own URL is the internal /<shop>/… one).
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const home = new URL(shop ? shopHref(base) : "/", `${request.nextUrl.protocol}//${host}`);
  const res = NextResponse.redirect(home, 303);
  const cookie = { httpOnly: true, sameSite: "lax" as const, secure: request.nextUrl.protocol === "https:", path: shopCookiePath(base) };
  const clear = () => {
    res.cookies.set(PREVIEW_COOKIE, "", { ...cookie, maxAge: 0 });
    return res;
  };
  if (!shop || token === "end") return clear();

  const keep = (signed: string, expiresAt: string) => {
    const seconds = Math.max(1, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
    res.cookies.set(PREVIEW_COOKIE, signed, { ...cookie, maxAge: seconds });
    return res;
  };

  // Hand-over on the shop's own address.
  if (token === "go") {
    const signed = request.nextUrl.searchParams.get("k");
    const preview = readPreview(signed, shop.id);
    return preview && signed ? keep(signed, preview.expiresAt) : clear();
  }

  // The owner's link: checked with their login.
  const preview = await loadThemePreview(token, shop.id);
  const signed = preview ? signPreview(shop.id, preview) : null;
  if (!preview || !signed) return clear();

  const root = rootDomain();
  if (root && isMainHost(request.headers.get("host"), root)) {
    const go = new URL(`/try/go?k=${encodeURIComponent(signed)}`, `${request.nextUrl.protocol}//${shop.slug}.${root}`);
    return NextResponse.redirect(go, 303);
  }
  return keep(signed, preview.expiresAt);
}
