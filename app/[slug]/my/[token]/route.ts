import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";

/**
 * The old private "My orders" links already sent on WhatsApp (<shop>/my/<token>): they no longer
 * sign anyone in — they open My account, where the customer signs in with their email + a code.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/my/[token]">) {
  const { slug } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const origin = `${request.nextUrl.protocol}//${host}`;
  const res = NextResponse.redirect(new URL(shop ? shopHref(shop.base, "/account") : "/", origin), 303);
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
