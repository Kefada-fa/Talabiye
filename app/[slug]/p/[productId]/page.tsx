import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getCollectionGuides, getProduct, getProducts, getShopBySlug, getShopReviews } from "@/lib/storefront/data";
import { guideFor, guideOption } from "@/lib/storefront/size-guide";
import { photoUrl, shopAssetUrl } from "@/lib/storefront/photos";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { productText, ratings, relatedProducts, shopText, txt, type Reader } from "@/lib/storefront/view";
import { AverageStars, ReviewCard } from "@/components/storefront/review-card";
import type { StoreProduct } from "@/lib/storefront/types";
import type { ThemeId } from "@/lib/storefront/themes";
import { ProductCard, SectionTitle, TypesNote } from "@/components/storefront/kit";
import { ProductView } from "@/components/storefront/product-view";
import { SaleEndsNotice } from "@/components/storefront/sale-ends";
import { shopHref, shopUrl } from "@/lib/storefront/shop-url";
import { formatPrice } from "@/lib/format";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { getTableMode } from "@/lib/restaurant/table-session";
import { offeredTypes } from "@/lib/restaurant/order-type";
import { cardDish, dishData } from "@/lib/restaurant/dish-view";
import { visibleDishes } from "@/lib/restaurant/dish";

/** "Now" for this request (sold out today, available hours). */
function requestNow(): number {
  return Date.now();
}

type Props = PageProps<"/[slug]/p/[productId]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, productId } = await params;
  const shop = await getShopBySlug(slug);
  const product = shop ? await getProduct(shop.id, productId) : null;
  if (!shop || !product) return { title: t.product.notFoundTitle };
  // Link preview (WhatsApp, Instagram…): the item's photo, name and price.
  // The item page itself is what people share.
  const title = `${product.name} · ${shop.name}`;
  const price = product.salePrice
    ? fill(t.product.shareSale, { price: formatPrice(product.salePrice), old: formatPrice(product.price) })
    : fill(t.product.sharePrice, { price: formatPrice(product.price) });
  const about = (product.description ?? "").replace(/s+/g, " ").trim();
  const description = (about ? `${price} · ${about}` : price).slice(0, 200);
  const image = product.photos[0] ?? shop.shareImageUrl ?? shop.logoUrl;
  const url = shopUrl(shop.slug, `/p/${product.id}`);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: shop.name, title, description, url, images: image ? [{ url: image, alt: product.name }] : undefined },
    twitter: { card: image ? "summary_large_image" : "summary", title, description, images: image ? [image] : undefined },
  };
}

/** Product details page. */
export default function ProductPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <ProductDetails params={params} />
    </Suspense>
  );
}

function formatDate(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? isoDate
    : d.toLocaleDateString(t.locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

async function ProductDetails({ params }: { params: Props["params"] }) {
  const { slug, productId } = await params;
  const view = await getShopView(slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const product = await getProduct(shop.id, productId);
  if (!product) notFound();
  const [all, reviews, guides, menu, tableMode] = await Promise.all([getProducts(shop.id), getShopReviews(shop.id), getCollectionGuides(shop.id), getStoreMenu(shop.id), getTableMode(shop)]);
  const now = requestNow();
  const dish = dishData(product, all, menu, reader, now, shop.maxPieces, tableMode?.state === "on" ? "dine_in" : null);
  // A meal deal that isn't complete (or deals are off) / an item outside its hidden hours: not shown.
  if (dish?.state === "hidden") notFound();
  // Size guide: the item's own, else its collection's — next to the option it names.
  const guide = guideFor(product.sizeGuide, product.collection, guides);
  const sizeGuide = guide
    ? {
        guide,
        option: guideOption(guide, product.optionTypes.map((o) => o.name)),
        // An item's guide photo is in the item's folder; a collection's in the shop's.
        photoUrl: guide.kind === "photo" ? (guide.photo.split("/").length === 3 ? photoUrl(guide.photo) : shopAssetUrl(guide.photo)) : null,
      }
    : null;

  const name = productText(product, "name", reader);
  const rating = ratings(reviews);
  const mine = reviews.filter((r) => r.rated.includes(product.id));
  const related = relatedProducts(product, visibleDishes(all, menu, now));
  const card = (p: StoreProduct) => ({ slug: shop.slug, base: shop.base, theme, reader, lowStockAt: shop.lowStockAt, maxPieces: shop.maxPieces, lbpRate: shop.lbpRate, rating: rating.get(p.id), dish: cardDish(p, all, menu, now), offered: offeredTypes(shop, menu) });
  const skin = SKINS[theme];

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-12 px-4 pb-28 pt-4">
      <Link href={shopHref(shop.base)} className="inline-flex min-h-11 w-fit items-center text-sm text-sf-muted hover:text-sf-text">
        <span aria-hidden className="me-1 rtl:rotate-180">←</span> {t.common.backToShop}
      </Link>

      <ProductView
        slug={shop.slug}
        base={shop.base}
        product={product}
        name={name}
        theme={theme}
        lowStockAt={shop.lowStockAt}
        maxPieces={shop.maxPieces}
        sizeGuide={sizeGuide}
        lbpRate={shop.lbpRate}
        currency={view.currency}
        rating={rating.get(product.id) ?? null}
        reader={reader}
        dish={dish}
        backInStock={shop.backInStockOn && !menu?.settings.restaurantOn}
      >
        <TypesNote product={product} offered={offeredTypes(shop, menu)} />
        {product.salePrice !== null && product.saleEndsAt && <SaleEndsNotice endsAt={product.saleEndsAt} />}
        <ProductInfo product={product} reader={reader} theme={theme} showDescription={shop.descriptionOn} />
      </ProductView>

      {related.length > 0 && (
        <section className="flex flex-col gap-5">
          <SectionTitle theme={theme} title={t.product.related} />
          <ul className="sf-scroller -mx-4 scroll-px-4 flex gap-3 overflow-x-auto px-4 pb-2">
            {related.map((p) => (
              <li key={p.id} className="w-[46%] shrink-0 sm:w-[31%] lg:w-[23%]">
                <ProductCard product={p} data={card(p)} sizes="(min-width: 1024px) 23vw, 46vw" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {mine.length > 0 && (
        <section id="reviews" className="flex scroll-mt-24 flex-col gap-5">
          <div className="flex flex-wrap items-end gap-3">
            <SectionTitle theme={theme} title={t.product.reviews} />
            <AverageStars avg={rating.get(product.id)!.avg} count={mine.length} />
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {mine.slice(0, 20).map((r) => (
              <li key={r.id}><ReviewCard review={r} shopName={shopText(shop, "name", reader)} card={skin.card} likedItem={r.liked.includes(product.id) ? name : null} /></li>
            ))}
          </ul>
          <Link href={shopHref(shop.base, "/reviews")} className="inline-flex min-h-11 items-center self-start font-semibold text-sf-accent-text underline">{t.reviews.seeAll}</Link>
        </section>
      )}
    </div>
  );
}

/** Description, details (a specs table in Pulse), In the box — only what's filled in. */
function ProductInfo({ product, reader, theme, showDescription }: { product: StoreProduct; reader: Reader; theme: ThemeId; showDescription: boolean }) {
  const skin = SKINS[theme];
  const description = showDescription ? productText(product, "description", reader) : "";
  const rows: [string, string][] = product.details.map((d) => [txt(d.label, reader), txt(d.value, reader)]);
  if (product.brand) rows.push([t.product.facts.brand, product.brand]);
  if (product.weight) rows.push([t.product.facts.weight, product.weight]);
  if (product.expiryDate) rows.push([t.product.facts.expiry, formatDate(product.expiryDate)]);
  if (product.code) rows.push([t.product.facts.code, product.code]);
  const shownRows = rows.filter(([k, v]) => k && v);
  const box = product.inTheBox.map((x) => txt(x, reader)).filter(Boolean);
  const pulse = theme === "pulse";

  return (
    <div className="flex flex-col gap-6 border-t border-sf-border pt-6">
      {description && <p className="whitespace-pre-line leading-relaxed">{description}</p>}
      {shownRows.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className={`${skin.heading} text-xl md:text-2xl`}>{t.product.details}</h2>
          <table className={`w-full text-sm ${pulse ? "overflow-hidden rounded-lg border border-sf-border font-mono" : ""}`}>
            <tbody>
              {shownRows.map(([k, v], i) => (
                <tr key={i} className={pulse ? (i % 2 === 0 ? "bg-sf-surface" : "") : "border-b border-sf-border last:border-0"}>
                  <th scope="row" className={`w-2/5 py-2.5 pe-3 text-start align-top font-semibold ${pulse ? "ps-3 uppercase text-sf-accent-text" : "text-sf-muted"}`}>{k}</th>
                  <td className={`py-2.5 align-top ${pulse ? "pe-3" : ""}`}>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {box.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className={`${skin.heading} text-xl md:text-2xl`}>{t.product.inTheBox}</h2>
          <ul className="flex flex-col gap-1.5">
            {box.map((x, i) => (
              <li key={i} className="flex items-start gap-2">
                <span aria-hidden className="mt-0.5 text-sf-accent-text">✓</span>
                <span>{x}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
