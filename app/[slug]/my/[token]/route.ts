import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/net/client-ip";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { TRACK_TOKEN as LINK_TOKEN } from "@/lib/storefront/track-data";
import { MY_COOKIE, myCookieOptions, newMyDevice, readMyDevice } from "@/lib/storefront/my-orders";

/**
 * The private My orders link: <shop>/my/<the customer's own link token> (Step 11 C3).
 * my_open (server-only, rate-limited per IP) accepts ONLY that token — a
 * tracking link is refused — and remembers this phone for that customer for
 * 90 days, then shows My orders. The token never stays in the address bar.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/my/[token]">) {
  const { slug, token } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const base = shop?.base ?? `/${slug}`;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const origin = `${request.nextUrl.protocol}//${host}`;
  const to = (q = "") => NextResponse.redirect(new URL(shop ? shopHref(base, `/my${q}`) : "/", origin), 303);
  if (!shop || !LINK_TOKEN.test(token)) return to("?link=invalid");

  const admin = createAdminClient();
  if (!admin) return to("?link=invalid");
  const device = readMyDevice(request.cookies.get(MY_COOKIE)?.value) ?? newMyDevice();
  const { data, error } = await admin.rpc("my_open", { p_token: token, p_device: device, p_ip: clientIp(request.headers) ?? "" });
  if (error) return to(/rate_limited/.test(error.message) ? "?link=slow" : "?link=invalid");
  if (!data || (data as { shop_id?: string }).shop_id !== shop.id) return to("?link=invalid");

  const res = to();
  res.cookies.set(MY_COOKIE, device, myCookieOptions(base));
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
