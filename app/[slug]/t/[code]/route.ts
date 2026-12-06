import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { checkTableSession, tableCookieOptions } from "@/lib/restaurant/table-session";
import { DEVICE_COOKIE, DEVICE_COOKIE_MAX_AGE, newDevice, readDevice, readTable, signDevice, signTable, TABLE_CODE, TABLE_COOKIE } from "@/lib/restaurant/table-token";

/**
 * A table's QR link: <shop>/t/<code>. Checks the code (server-only
 * table_session), keeps this phone's session when it is still alive on the
 * SAME table code (same device, same bill), otherwise starts a new session
 * (no bill) with this browser's device id (the year-long sf_dev cookie, so a
 * blocked phone stays blocked on every table). Then back to the shop page.
 * A saved link alone never gets past the staff OK: a new device's first
 * round always waits for a waiter (when the owner keeps that switch on).
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[slug]/t/[code]">) {
  const { slug, code } = await ctx.params;
  const shop = await getShopBySlug(slug);
  const base = shop?.base ?? `/${slug}`;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const origin = `${request.nextUrl.protocol}//${host}`;
  const cookie = tableCookieOptions(base);

  const fail = () => {
    const res = NextResponse.redirect(new URL(shop ? shopHref(base, "/?table=invalid") : "/", origin), 303);
    res.cookies.set(TABLE_COOKIE, "", { ...cookie, maxAge: 0 });
    return res;
  };
  if (!shop || !TABLE_CODE.test(code)) return fail();

  const old = readTable(request.cookies.get(TABLE_COOKIE)?.value, shop.id);
  const same = old && old.code === code ? old : null;
  const r = await checkTableSession(shop.slug, code, same?.device ?? null, same?.bill ?? null);
  if (!r?.ok || !r.table) return fail();

  const keep = !!(same && (r.keep || !same.bill));
  const device = keep && same ? same.device : (readDevice(request.cookies.get(DEVICE_COOKIE)?.value, shop.id) ?? old?.device ?? newDevice());
  const signed = signTable({
    shopId: shop.id,
    code,
    device,
    bill: keep && same ? (r.bill_id ?? same.bill) : null,
    table: r.table,
    at: Date.now(),
  });
  if (!signed) return fail();
  const res = NextResponse.redirect(new URL(shopHref(base), origin), 303);
  res.cookies.set(TABLE_COOKIE, signed, cookie);
  const dev = signDevice(shop.id, device);
  if (dev) res.cookies.set(DEVICE_COOKIE, dev, { ...cookie, maxAge: DEVICE_COOKIE_MAX_AGE });
  return res;
}
