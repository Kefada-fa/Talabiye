import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isMainHost, rootDomain, SHOP_HEADER, shopFromHost } from "@/lib/storefront/shop-url";
import { gateInvoice, INVOICE_HEADER, INVOICE_PAGE } from "@/lib/invoices/gate";

/**
 * Proxy (Next.js 16's name for "middleware"). Runs before every page:
 *
 *   1. SHOP SUBDOMAINS (Step 10.4): kefada.<root>/p/1 → shows /kefada/p/1
 *      (a rewrite: the address bar keeps kefada.<root>/p/1) and tells the
 *      page with the "x-sf-shop" header, so links are built without /kefada.
 *      Platform pages (back office, login…) asked on a shop subdomain go
 *      to the main domain.
 *   2. OLD LINKS: <root>/kefada/… redirects to kefada.<root>/… (temporary
 *      307 while testing, permanent 308 in production). Other hosts (e.g. a
 *      phone on http://192.168.x.x:3000) keep the /kefada/… addresses.
 *   3. LOGIN: refreshes the Supabase session on back-office / login pages
 *      and sends logged-out /dashboard visitors to /login.
 *   4. PRIVATE INVOICE LINK (<shop>/invoice/<token>): checked HERE, before the page streams, so a wrong link
 *      answers a real 404 (too many tries: 429); the page gets the result in the x-sf-invoice header.
 */

/** Top-level pages of the PLATFORM (never a shop). */
const PLATFORM = ["dashboard", "login", "logout", "forgot-password", "reset-password", "auth", "api", "health", "admin", "settings", "signup", "dev", "render"];
const AUTH_PATHS = /^\/(dashboard|login|forgot-password|reset-password|auth)(\/|$)/;

/**
 * A redirect to an exact address. Local testing only: Next.js turns a
 * redirect to plain "localhost:…" into a relative one ("/dashboard"), which
 * would keep kefada.localhost on the shop in a loop — so for that one case a
 * tiny page forwards the browser instead. Real domains use a normal redirect.
 */
function goTo(address: string, status: 307 | 308) {
  if (/^https?:\/\/localhost(:\d+)?\//.test(address)) {
    const safe = address.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    return new NextResponse(`<!doctype html><meta http-equiv="refresh" content="0;url=${safe}"><a href="${safe}">${safe}</a>`, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new NextResponse(null, { status, headers: { location: address } });
}

export async function proxy(request: NextRequest) {
  const host = request.headers.get("host");
  const url = request.nextUrl;
  const root = rootDomain();
  const first = url.pathname.split("/")[1] ?? "";

  // Nobody outside may claim to be on a shop subdomain.
  const headers = new Headers(request.headers);
  headers.delete(SHOP_HEADER);
  headers.delete(INVOICE_HEADER);

  /** The invoice page of shop `slug` at in-shop path `path`: decided here, sent along with the rewrite / next. */
  const invoiceStatus = async (slug: string, path: string): Promise<number> => {
    const m = INVOICE_PAGE.exec(path);
    if (!m) return 200;
    const g = await gateInvoice(slug, m[1], request.headers);
    headers.set(INVOICE_HEADER, g.status === 200 ? g.orderId : String(g.status));
    return g.status;
  };

  // ---- 1. a shop's own subdomain
  const shop = shopFromHost(host, root);
  if (shop) {
    if (PLATFORM.includes(first)) {
      return goTo(`${url.protocol}//${root}${url.pathname}${url.search}`, 307);
    }
    // Old in-shop links ("/kefada/p/1") on the shop's own subdomain → "/p/1".
    if (first === shop) {
      const rest = url.pathname.slice(shop.length + 1) || "/";
      return goTo(`${url.protocol}//${host}${rest}${url.search}`, 307);
    }
    headers.set(SHOP_HEADER, shop);
    const status = await invoiceStatus(shop, url.pathname);
    const target = url.clone();
    target.pathname = `/${shop}${url.pathname === "/" ? "" : url.pathname}`;
    return NextResponse.rewrite(target, { status, request: { headers } });
  }

  // ---- 2. old /<shop>/… links on the main domain → the subdomain
  //      ("try" links stay: they check the owner's login here first)
  const second = url.pathname.split("/")[2] ?? "";
  if (root && isMainHost(host, root) && first && !PLATFORM.includes(first) && second !== "try" && /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(first)) {
    const rest = url.pathname.slice(first.length + 1) || "/";
    const status = process.env.NODE_ENV === "production" ? 308 : 307;
    return goTo(`${url.protocol}//${first}.${root}${rest}${url.search}`, status);
  }

  if (!AUTH_PATHS.test(url.pathname)) {
    // No subdomains (or another host): /<shop>/invoice/<token> is checked here too.
    const status = first && !PLATFORM.includes(first) ? await invoiceStatus(first, url.pathname.slice(first.length + 1)) : 200;
    return NextResponse.next({ status, request: { headers } });
  }

  // ---- 3. login session (back office + login pages only)
  let response = NextResponse.next({ request: { headers } });
  const supaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supaUrl || !key) return response;

  const supabase = createServerClient(supaUrl, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, extra) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers } });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(extra ?? {}).forEach(([k, v]) => response.headers.set(k, v));
      },
    },
  });

  // Checks the login (and refreshes it if needed). Don't add code between
  // createServerClient and this call.
  const { data } = await supabase.auth.getClaims();
  const loggedIn = Boolean(data?.claims?.sub);

  if (!loggedIn && url.pathname.startsWith("/dashboard")) {
    const login = url.clone();
    login.pathname = "/login";
    login.search = "";
    login.searchParams.set("next", url.pathname + url.search);
    const redirect = NextResponse.redirect(login);
    // keep any refreshed/cleared auth cookies
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }

  return response;
}

export const config = {
  // Everything except Next.js files and static files (images, icons…).
  matcher: ["/((?!_next/|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|webp|gif|ico|txt|xml|webmanifest)$).*)"],
};
