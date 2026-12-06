import { NextResponse, type NextRequest } from "next/server";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { checkTableSession, tableCookieOptions } from "@/lib/restaurant/table-session";
import { newDevice, readTable, signTable, TABLE_CODE, TABLE_COOKIE } from "@/lib/restaurant/table-token";

/**
 * A table's QR link: <shop>/t/<code>. Checks the code (server-only
 * table_session), keeps this phone's session when it is still alive on the
 * SAME table code (same device, same bill), otherwise starts from zero with
 * a new random device id. Then back to the shop page in table mode.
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
  const signed = signTable({
    shopId: shop.id,
    code,
    device: keep && same ? same.device : newDevice(),
    bill: keep && same ? (r.bill_id ?? same.bill) : null,
    table: r.table,
    at: Date.now(),
  });
  if (!signed) return fail();
  const res = NextResponse.redirect(new URL(shopHref(base), origin), 303);
  res.cookies.set(TABLE_COOKIE, signed, cookie);
  return res;
}
