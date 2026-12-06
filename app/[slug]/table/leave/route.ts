import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { tableCookieOptions } from "@/lib/restaurant/table-session";
import { TABLE_COOKIE } from "@/lib/restaurant/table-token";

/** "Leave table mode" (and dismissing the "session ended" note): forget the table cookie. */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/table/leave">) {
  const { slug } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const base = shop?.base ?? `/${slug}`;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const res = NextResponse.redirect(new URL(shop ? shopHref(base) : "/", `${request.nextUrl.protocol}//${host}`), 303);
  res.cookies.set(TABLE_COOKIE, "", tableCookieOptions(base, 0));
  return res;
}
