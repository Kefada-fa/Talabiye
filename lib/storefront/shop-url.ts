/**
 * Shop addresses (Step 10.4). A shop opens at
 *   - its SUBDOMAIN:  <slug>.<NEXT_PUBLIC_ROOT_DOMAIN>/…   (e.g. kefada-demo.localhost:3000)
 *   - or the path:    <main domain>/<slug>/…               (old links; phones on 192.168.x.x)
 * proxy.ts rewrites subdomain requests to /<slug>/… inside the app and
 * tells the page so (header "x-sf-shop"). Every shop link is built from
 * the shop's BASE: "" on its subdomain, "/<slug>" on the main domain —
 * so the same code works for both.
 * Safe for server, proxy AND browser code (no Node-only imports).
 */
export const SHOP_HEADER = "x-sf-shop";

/** Words that can never be a shop subdomain (or shop address). */
export const RESERVED_SUBDOMAINS = [
  "www", "app", "api", "admin", "mail", "cdn", "static", "assets", "img", "media", "files", "dashboard", "login",
  "auth", "help", "support", "status", "blog", "docs", "dev", "staging", "test", "beta", "shop", "shops", "store",
  "m", "mobile", "email", "smtp", "ftp", "ns1", "ns2",
  "review", "reviews", "try", "my", "orders", "track", "render", "invoice", "invoices",
] as const;

/** The platform's main domain ("talabiye.com", "localhost:3000"), or null = subdomains off. */
export function rootDomain(): string | null {
  const d = (process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return d || null;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** The shop slug of a subdomain host ("kefada-demo.localhost:3000" → "kefada-demo"), or null. */
export function shopFromHost(host: string | null | undefined, root = rootDomain()): string | null {
  if (!host || !root) return null;
  const h = host.toLowerCase();
  if (!h.endsWith(`.${root}`)) return null;
  const sub = h.slice(0, -(root.length + 1));
  if (!SLUG.test(sub) || (RESERVED_SUBDOMAINS as readonly string[]).includes(sub)) return null;
  return sub;
}

/** Is this request on the main domain itself (where old /slug links redirect)? */
export const isMainHost = (host: string | null | undefined, root = rootDomain()) => !!host && !!root && host.toLowerCase() === root;

/** "" on the shop's subdomain, "/<slug>" on the main domain. */
export const shopBase = (slug: string, onSubdomain: boolean) => (onSubdomain ? "" : `/${slug}`);

/** A link inside the shop: shopHref(base, "/p/123") → "/p/123" or "/kefada/p/123"; "" → the home page. */
export function shopHref(base: string, path = ""): string {
  const p = path && !path.startsWith("/") && !path.startsWith("?") && !path.startsWith("#") ? `/${path}` : path;
  const out = `${base}${p}`;
  return out === "" ? "/" : out.startsWith("?") || out.startsWith("#") ? `/${out}` : out;
}

/**
 * An owner's own link ("/policy", "/p/…", or https://…). Internal paths are
 * pages of THEIR shop, so they get the shop's base; links already written
 * with the shop address ("/kefada/policy") are kept as they are.
 */
export function ownLinkHref(base: string, link: string): string {
  if (/^https:\/\//i.test(link)) return link;
  if (base && (link === base || link.startsWith(`${base}/`) || link.startsWith(`${base}?`))) return link;
  return shopHref(base, link);
}

/** Cookie path for things that belong to the shop (language, preview…). */
export const shopCookiePath = (base: string) => base || "/";

/**
 * Full address of a shop page (link previews, sharing, redirects):
 * its subdomain when subdomains are on, else the main domain path.
 */
export function shopUrl(slug: string, path = "", opts: { proto?: string; mainHost?: string } = {}): string {
  const root = rootDomain();
  const proto = opts.proto ?? (root?.startsWith("localhost") ? "http" : "https");
  const p = path && !path.startsWith("/") ? `/${path}` : path;
  if (root) return `${proto}://${slug}.${root}${p}`;
  return `${proto}://${opts.mainHost ?? "localhost:3000"}/${slug}${p}`;
}
