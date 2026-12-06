import type { Metadata } from "next";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { offeredTypes } from "@/lib/restaurant/order-type";
import { visibleDishes } from "@/lib/restaurant/dish";
import { cardDish } from "@/lib/restaurant/dish-view";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getProducts, getShopBySlug, getShopReviews } from "@/lib/storefront/data";
import { getShopView } from "@/lib/storefront/shop-view";
import { readSections } from "@/lib/storefront/section-types";
import { themeOf } from "@/lib/storefront/themes";
import { shopHref } from "@/lib/storefront/shop-url";
import { ratings, shopText, txt } from "@/lib/storefront/view";
import { AllItems } from "@/components/storefront/all-items";
import { SectionTitle, type CardData } from "@/components/storefront/kit";

export async function generateMetadata({ params }: PageProps<"/[slug]/items">): Promise<Metadata> {
  const shop = await getShopBySlug((await params).slug);
  return { title: shop ? fill(t.shop.itemsPage.title, { shop: shop.name }) : t.shop.notFoundTitle };
}

/** <shop>/items: the whole item list on its own page (same search, filters, sort and Load more). */
export default function ItemsPage({ params }: PageProps<"/[slug]/items">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Items params={params} />
    </Suspense>
  );
}

/** "Now" for this request (sold out today, available hours). */
function requestNow(): number {
  return Date.now();
}

async function Items({ params }: { params: PageProps<"/[slug]/items">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const [allProducts, reviews, menu] = await Promise.all([getProducts(shop.id), getShopReviews(shop.id), getStoreMenu(shop.id)]);
  const now = requestNow();
  const products = visibleDishes(allProducts, menu, now);
  const byId = new Map(allProducts.map((p) => [p.id, p]));
  // Title and "items per load" come from the "All items" card in Page sections.
  const section = readSections(shop.sections, themeOf(theme).defaultSections).find((s) => s.type === "all_items");
  const content = section?.type === "all_items" ? section.content : null;
  const rating = ratings(reviews);
  const card = (id: string): CardData => ({
    slug: shop.slug,
    base: shop.base,
    theme,
    reader,
    lowStockAt: shop.lowStockAt,
    maxPieces: shop.maxPieces,
    lbpRate: shop.lbpRate,
    rating: rating.get(id),
    dish: cardDish(byId.get(id)!, allProducts, menu, now),
    offered: offeredTypes(shop, menu),
  });
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-4 pb-24 pt-4">
      <Link href={shopHref(shop.base)} className="inline-flex min-h-11 w-fit items-center text-sm text-sf-muted hover:text-sf-text">
        <span aria-hidden className="me-1 rtl:rotate-180">←</span> {t.common.backToShop}
      </Link>
      <div id="all-items" className="flex scroll-mt-20 flex-col gap-5">
        <SectionTitle theme={theme} title={txt(content?.title, reader) || t.shop.allItems} />
        {products.length === 0 ? (
          <p className="py-16 text-center text-sf-muted">{t.shop.noProducts}</p>
        ) : (
          <AllItems
            products={products}
            cards={Object.fromEntries(products.map((p) => [p.id, card(p.id)]))}
            theme={theme}
            reader={reader}
            shopName={shopText(shop, "name", reader)}
            filters={shop.filters}
            perLoad={content?.per_load ?? 24}
          />
        )}
      </div>
    </div>
  );
}
