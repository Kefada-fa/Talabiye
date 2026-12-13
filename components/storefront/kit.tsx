import Link from "next/link";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { isAvailable, isOnSale, priceRange } from "@/lib/storefront/pricing";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreProduct } from "@/lib/storefront/types";
import { lbpAmount, productText, txt, type Reader } from "@/lib/storefront/view";
import { ShopImage } from "./shop-image";
import { QuickAdd } from "./quick-add";
import { shopHref } from "@/lib/storefront/shop-url";
import { DishBadges } from "./dish-badges";
import { orderTypesNote, type OrderType } from "@/lib/restaurant/order-type";

/**
 * The shared kit of the shop page: used by every section and the product
 * page, in every theme (colours = tokens, shapes = the theme's skin).
 * No "use client": works in server AND client components.
 */

export type CardData = {
  slug: string; // cart storage key
  base: string; // link base ("" on the shop's subdomain)
  theme: ThemeId;
  reader: Reader;
  lowStockAt: number;
  maxPieces: number; // the shop's "max pieces" (quantity limit)
  lbpRate: number | null;
  rating?: { avg: number; count: number };
  bestseller?: boolean;
  /** Restaurant shops: sold out today / available later, + needs its page to choose. */
  dish?: CardDish;
  /** The order types the shop offers ("Delivery only" note when the item has fewer). */
  offered?: OrderType[];
};

export type CardDish = { state: "ok" | "soldOut" | "later"; from: string | null; needsPage: boolean; badges: boolean };

/** ★★★★☆ 4.5 (12) — next to prices. */
/** Stars + "(3)". `count` null = ONE review's own stars: no count. */
export function Stars({ avg, count, size = "sm" }: { avg: number; count: number | null; size?: "sm" | "md" }) {
  const full = Math.round(avg);
  return (
    <span className={`inline-flex items-center gap-1 ${size === "md" ? "text-base" : "text-xs"}`} aria-label={count === null ? fill(t.shop.stars, { rating: avg }) : `${fill(t.shop.stars, { rating: avg })} ${fill(t.shop.reviewsCount, { count })}`}>
      <span aria-hidden className="tracking-tight text-sf-accent-text">
        {"★".repeat(full)}
        <span className="text-sf-border">{"★".repeat(5 - full)}</span>
      </span>
      {count !== null && <span aria-hidden className="text-sf-muted">{fill(t.shop.reviewsCount, { count })}</span>}
    </span>
  );
}

/** Price (or "From $X"), the crossed-out price during a sale, and ≈ LBP. */
export function Price({ product, lbpRate, big = false }: { product: StoreProduct; lbpRate: number | null; big?: boolean }) {
  const range = priceRange(product);
  const sale = isOnSale(product) && product.variants.every((v) => v.priceOverride === null);
  const lbp = lbpAmount(range.min, lbpRate);
  const usd = range.min === range.max ? formatPrice(range.min) : fill(t.product.from, { price: formatPrice(range.min) });
  const lbpText = lbp ? fill(t.shop.lbp, { amount: lbp }) : null;
  const size = big ? "text-2xl" : "text-sm";
  return (
    <span className="flex flex-col">
      {/* USD first (the price that is charged); LBP mode swaps the two lines. */}
      <span className={`${lbpText ? "sf-cur-usd " : ""}flex flex-wrap items-baseline gap-x-2 ${size} font-semibold`}>
        <span className={sale ? "text-sf-accent-text" : ""}>{usd}</span>
        {sale && <s className={`${big ? "text-base" : "text-xs"} font-normal text-sf-muted`}>{formatPrice(product.price)}</s>}
      </span>
      {lbpText && (
        <>
          <span className="sf-cur-usd text-xs text-sf-muted">{lbpText}</span>
          <span className={`sf-cur-lbp ${size} font-semibold ${sale ? "text-sf-accent-text" : ""}`}>
            {range.min === range.max ? lbpText : fill(t.product.from, { price: lbpText })}
          </span>
          <span className="sf-cur-lbp text-xs text-sf-muted">
            {usd}
            {sale && <s className="ms-1">{formatPrice(product.price)}</s>}
          </span>
        </>
      )}
    </span>
  );
}

/** Stock count to show ("Only 2 left"), or null. */
export function lowStock(product: StoreProduct, lowStockAt: number): number | null {
  const stocks = product.variants.length > 0 ? product.variants.map((v) => v.stock) : [product.stock];
  if (stocks.some((s) => s === null)) return null; // not counted
  const total = (stocks as number[]).reduce((a, b) => a + b, 0);
  return total > 0 && total <= lowStockAt ? total : null;
}

/** The badge on a card: sold out › sale › the item's own badge. */
function CardBadge({ product, reader, bestseller, dish }: { product: StoreProduct; reader: Reader; bestseller?: boolean; dish?: CardDish }) {
  let label: string | null = null;
  let tone = "bg-sf-accent-2 text-sf-on-accent-2";
  if (dish?.state === "soldOut" && isAvailable(product)) {
    label = t.dish.soldOutToday;
    tone = "bg-sf-text text-sf-bg";
  } else if (dish?.state === "later" && dish.from) {
    label = dish.from;
    tone = "bg-sf-text text-sf-bg";
  } else if (!isAvailable(product)) {
    label = t.product.soldOut;
    tone = "bg-sf-text text-sf-bg";
  } else if (isOnSale(product)) {
    label = t.product.sale;
    tone = "bg-sf-accent text-sf-on-accent";
  } else if (product.badge?.type === "custom") label = txt(product.badge.text, reader) || null;
  else if (product.isNew) label = t.shop.newBadge;
  else if (product.badge?.type === "bestseller" || bestseller) label = t.shop.bestsellerBadge;
  if (!label) return null;
  return <span className={`absolute start-2 top-2 z-[1] rounded-full px-2.5 py-0.5 text-[11px] font-bold ${tone}`}>{label}</span>;
}

/** Colour dots of the item's first option type that has them (max 5). */
function Swatches({ product }: { product: StoreProduct }) {
  const type = product.optionTypes.find((tp) => tp.values.some((v) => v.swatch));
  if (!type) return null;
  const dots = type.values.filter((v) => v.swatch);
  return (
    <span className="flex items-center gap-1" aria-label={`${type.name}: ${dots.map((d) => d.value).join(", ")}`}>
      {dots.slice(0, 5).map((d) => (
        <span key={d.id} aria-hidden className="h-3 w-3 rounded-full border border-sf-border" style={{ backgroundColor: d.swatch! }} />
      ))}
      {dots.length > 5 && <span aria-hidden className="text-[11px] text-sf-muted">+{dots.length - 5}</span>}
    </span>
  );
}

/** "Delivery only" / "Delivery & Pickup only" (null when the item has every type the shop offers). */
export function TypesNote({ product, offered, className = "" }: { product: Pick<StoreProduct, "orderTypes">; offered?: OrderType[]; className?: string }) {
  const note = offered ? orderTypesNote(product, offered) : null;
  if (!note) return null;
  return <span className={`w-fit rounded-full border border-sf-border px-2 py-0.5 text-xs font-semibold text-sf-muted ${className}`}>{note}</span>;
}

/** A product card: 4:5 photo (seller's position), name, price, stars, badges. */
export function ProductCard({ product, data, sizes, preload = false }: { product: StoreProduct; data: CardData; sizes?: string; preload?: boolean }) {
  const skin = SKINS[data.theme];
  const name = productText(product, "name", data.reader);
  const left = lowStock(product, data.lowStockAt);
  const href = shopHref(data.base, `/p/${product.id}`);
  return (
    <div className={`group relative flex h-full flex-col overflow-hidden ${skin.card}`}>
      <Link href={href} className="flex flex-1 flex-col">
        <span className="relative block">
          <CardBadge product={product} reader={data.reader} bestseller={data.bestseller} dish={data.dish} />
          <ShopImage
            src={product.photos[0] ?? null}
            focus={product.photoFocus[0]}
            alt={name}
            sizes={sizes}
            preload={preload}
            className={`aspect-[4/5] w-full ${skin.photo} transition-transform duration-500 group-hover:scale-[1.02] motion-reduce:transition-none`}
          />
        </span>
        <span className="flex flex-1 flex-col gap-1.5 p-3">
          <span className="line-clamp-2 text-sm font-medium leading-snug">{name}</span>
          {data.dish?.badges && <DishBadges product={product} size="sm" />}
          <Swatches product={product} />
          <span className="mt-auto flex flex-wrap items-end justify-between gap-1">
            <Price product={product} lbpRate={data.lbpRate} />
            {data.rating && <Stars avg={data.rating.avg} count={data.rating.count} />}
          </span>
          {left !== null && <span className="text-xs font-semibold text-sf-accent-text">{fill(t.product.onlyLeft, { count: left })}</span>}
          <TypesNote product={product} offered={data.offered} />
        </span>
      </Link>
      {data.theme === "menu" && (!data.dish || data.dish.state === "ok") && (
        <QuickAdd slug={data.slug} base={data.base} maxPieces={data.maxPieces} product={product} name={name} needsPage={data.dish?.needsPage} className="absolute bottom-3 end-3" />
      )}
    </div>
  );
}

/** Section title (+ optional small label), in the theme's heading style. */
export function SectionTitle({ theme, title, eyebrow, center = false }: { theme: ThemeId; title: string; eyebrow?: string | null; center?: boolean }) {
  const skin = SKINS[theme];
  if (!title && !eyebrow) return null;
  return (
    <div className={`flex flex-col gap-1 ${center ? "items-center text-center" : ""}`}>
      {eyebrow && <p className={skin.eyebrow}>{eyebrow}</p>}
      {title && <h2 className={skin.heading}>{title}</h2>}
    </div>
  );
}

/** Bloom's wavy divider between sections (decorative). */
export function WaveDivider() {
  return (
    <svg aria-hidden viewBox="0 0 1200 24" preserveAspectRatio="none" className="h-4 w-full text-sf-accent-2 rtl:-scale-x-100">
      <path d="M0 12 Q 50 0 100 12 T 200 12 T 300 12 T 400 12 T 500 12 T 600 12 T 700 12 T 800 12 T 900 12 T 1000 12 T 1100 12 T 1200 12" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
