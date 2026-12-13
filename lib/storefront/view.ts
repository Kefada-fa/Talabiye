/**
 * Helpers for drawing the shop page (safe for server and browser).
 * Owner texts are ALWAYS read with ownerText() (language fallback).
 */
import { ownerText, type Lang, type Localized } from "../i18n/owner-text";
import type { SectionContent, LinkTarget, ShopPage } from "./section-types";
import type { StatusContext } from "./section-status";
import type { DeliveryArea, StoreProduct, StoreReview, StoreShop } from "./types";
import { isOnSale } from "./pricing";
import { ownLinkHref } from "./shop-url";

export type Reader = { lang: Lang; def: Lang };

/** An owner text ({en, ar, fr}) in the customer's language. */
export const txt = (v: Localized | null | undefined, r: Reader) => ownerText(v, r.lang, r.def);

/** An item's name / description in the customer's language. */
export const productText = (p: StoreProduct, field: "name" | "description", r: Reader) =>
  ownerText({ base: p[field], translations: p.translations, field }, r.lang, r.def);

/** Link-preview / search text: the preview description, else the tagline, else the welcome text. */
export const shopDescription = (shop: Pick<StoreShop, "description" | "tagline" | "heroText">): string | undefined =>
  shop.description?.trim() || shop.tagline?.trim() || shop.heroText?.trim() || undefined;

/** The shop's name / tagline / welcome text in the customer's language. */
export const shopText = (shop: StoreShop, field: "name" | "tagline" | "hero_text", r: Reader) =>
  ownerText(
    { base: field === "name" ? shop.name : field === "tagline" ? shop.tagline : shop.heroText, translations: shop.translations, field },
    r.lang,
    r.def,
  );

/** The address of one of the shop's own pages ("Choose a page"). */
export function pageHref(base: string, page: ShopPage): string {
  switch (page) {
    case "home": return base || "/";
    case "items": return `${base}/#all-items`;
    case "all": return `${base}/items`;
    case "new": return `${base}/?show=new#all-items`;
    case "sale": return `${base}/?show=sale#all-items`;
    case "about": return `${base}/about`;
    case "contact": return `${base}/contact`;
    case "policy": return `${base}/policy`;
  }
}

/** Where a tile / button leads (null = nowhere). Links are checked when saved. */
export function targetHref(base: string, t: LinkTarget): string | null {
  switch (t.to) {
    case "page":
      return pageHref(base, t.page ?? "home");
    case "collection":
      return t.collection ? `${base}/?collection=${encodeURIComponent(t.collection)}#all-items` : null;
    case "category":
      return t.category ? `${base}/?category=${encodeURIComponent(t.category)}#all-items` : null;
    case "product":
      return t.product_id ? `${base}/p/${t.product_id}` : null;
    case "link":
      return t.link && (/^\/([^/]|$)/.test(t.link) || /^https:\/\//i.test(t.link)) ? ownLinkHref(base, t.link) : null;
    default:
      return null;
  }
}

export const isExternal = (href: string) => /^https:\/\//i.test(href);

/** Average stars + count per item: the order reviews that rated that item 👍 or 👎 (owner decision, Step 11 D fix). */
export function ratings(reviews: Pick<StoreReview, "rating" | "rated">[]): Map<string, { avg: number; count: number }> {
  const sums = new Map<string, { sum: number; count: number }>();
  for (const r of reviews) {
    for (const id of new Set(r.rated)) {
      const s = sums.get(id) ?? { sum: 0, count: 0 };
      s.sum += r.rating;
      s.count += 1;
      sums.set(id, s);
    }
  }
  return new Map([...sums].map(([id, s]) => [id, { avg: Math.round((s.sum / s.count) * 10) / 10, count: s.count }]));
}

/** Delivery to all 9 governorates (for the trust badge). Never for a shop with its own areas list. */
export function deliversEverywhere(shop: StoreShop, areas: DeliveryArea[]): boolean {
  return shop.deliveryOn && shop.deliveryMode !== "areas" && areas.length > 0 && areas.every((a) => a.fee !== null);
}

/** Option type names that have colour dots (shade finder). */
export function swatchOptionNames(products: StoreProduct[]): string[] {
  const names = new Set<string>();
  for (const p of products) for (const t of p.optionTypes) if (t.values.some((v) => v.swatch)) names.add(t.name.trim());
  return [...names];
}

const hasText = (v: Localized | null) => !!v && Object.values(v).some((x) => !!x?.trim());

/** The SAME completeness rules as the editor's status chips. */
export function storeStatusContext(
  shop: StoreShop,
  products: StoreProduct[],
  reviews: StoreReview[],
  areas: DeliveryArea[],
  now: number,
): StatusContext {
  return {
    products: products.map((p) => ({ id: p.id, salePrice: p.salePrice, saleEndsAt: p.saleEndsAt, collection: p.collection, isNew: p.isNew, onSale: isOnSale(p), kind: p.kind })),
    reviewIds: new Set(shop.reviewsOn ? reviews.map((r) => r.id) : []),
    swatchOptions: swatchOptionNames(products),
    hasAbout: hasText(shop.aboutText),
    hasContact: hasText(shop.contactText) || !!shop.whatsappNumber || !!shop.instagram || !!shop.facebook,
    deliversEverywhere: deliversEverywhere(shop, areas),
    giftWrapOn: shop.giftWrapOn,
    hasWelcome: !!shop.heroText?.trim(),
    now,
  };
}

/** The items an "Item row" shows. */
export function rowProducts(c: SectionContent["product_row"], products: StoreProduct[], bestIds: string[]): StoreProduct[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  if (c.source === "picked") return c.product_ids.map((id) => byId.get(id)).filter((p): p is StoreProduct => !!p);
  const count = Math.max(2, Math.min(12, c.count));
  if (c.source === "collection") return products.filter((p) => p.collection === c.collection).slice(0, count);
  if (c.source === "bestsellers") {
    const best = bestIds.map((id) => byId.get(id)).filter((p): p is StoreProduct => !!p);
    // Not enough sales yet: fill up with the newest items.
    const rest = products.filter((p) => !best.includes(p));
    return [...best, ...rest].slice(0, count);
  }
  return products.filter((p) => p.isNew).slice(0, count); // "New items" = the New badge
}

/** Related items for a product page (same shop only, max 8). */
export function relatedProducts(p: StoreProduct, products: StoreProduct[]): StoreProduct[] {
  if (p.related.mode === "none") return [];
  if (p.related.mode === "picked") {
    const byId = new Map(products.map((x) => [x.id, x]));
    return p.related.ids.map((id) => byId.get(id)).filter((x): x is StoreProduct => !!x && x.id !== p.id).slice(0, 8);
  }
  return p.collection ? products.filter((x) => x.id !== p.id && x.collection === p.collection).slice(0, 8) : [];
}

/**
 * The embed address of an Instagram / TikTok / YouTube link (loaded only
 * when the customer taps play), or null when it can't be embedded (then
 * the link opens in a new tab).
 */
export function videoEmbed(url: string): string | null {
  let m = /youtube\.com\/(?:watch\?v=|shorts\/)([A-Za-z0-9_-]{11})/i.exec(url) ?? /youtu\.be\/([A-Za-z0-9_-]{11})/i.exec(url);
  if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=1&mute=1&playsinline=1&rel=0`;
  m = /instagram\.com\/(?:reel|reels|p)\/([A-Za-z0-9_-]{5,40})/i.exec(url);
  if (m) return `https://www.instagram.com/reel/${m[1]}/embed`;
  m = /tiktok\.com\/@[A-Za-z0-9._]{1,40}\/video\/([0-9]{5,25})/i.exec(url);
  if (m) return `https://www.tiktok.com/embed/v2/${m[1]}`;
  return null;
}

/** "1,342,500" for "≈ {amount} LBP" (display only; prices are charged in USD). */
export function lbpAmount(usd: number, rate: number | null): string | null {
  if (!rate) return null;
  return (Math.round((usd * rate) / 1000) * 1000).toLocaleString("en-US");
}
