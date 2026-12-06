import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { getBestSellerIds, getDeliveryAreas, getProducts, getShopAreas, getShopBySlug, getShopReviews } from "@/lib/storefront/data";
import { closedMessage } from "@/lib/storefront/ordering";
import { isFooterOnly, readSections } from "@/lib/storefront/section-types";
import { sectionStatus } from "@/lib/storefront/section-status";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { themeOf } from "@/lib/storefront/themes";
import type { DeliveryArea, StoreShop } from "@/lib/storefront/types";
import { ratings, shopDescription, shopText, storeStatusContext, txt } from "@/lib/storefront/view";
import { AllItems } from "@/components/storefront/all-items";
import { SectionTitle, WaveDivider, type CardData } from "@/components/storefront/kit";
import { ContactButtons, RenderSection, type PageCtx } from "@/components/storefront/sections";
import { BookTable } from "@/components/storefront/book-table";
import { showBookButton } from "@/lib/restaurant/book-table";
import { SectionHighlighter } from "@/components/storefront/section-highlighter";
import { shopUrl } from "@/lib/storefront/shop-url";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { specialItems, visibleDishes } from "@/lib/restaurant/dish";
import { cardDish } from "@/lib/restaurant/dish-view";
import { shopOrderTypes, offeredTypes } from "@/lib/restaurant/order-type";
import { MenuInfo } from "@/components/storefront/menu/menu-info";
import { MenuList } from "@/components/storefront/menu/menu-list";
import { MenuSpecials } from "@/components/storefront/menu/menu-specials";
import type { StoreReview } from "@/lib/storefront/types";
import { getTableMode } from "@/lib/restaurant/table-session";
import { TableCard } from "@/components/storefront/table/table-ui";

/** The shop's average rating (all approved reviews), or null. */
function shopRating(reviews: StoreReview[]): { avg: number; count: number } | null {
  if (reviews.length === 0) return null;
  return { avg: Math.round((reviews.reduce((n, r) => n + r.rating, 0) / reviews.length) * 10) / 10, count: reviews.length };
}

/** "Delivery $3" / "Delivery from $2" (Menu info card), or null. */
function menuDeliveryText(shop: StoreShop, areas: DeliveryArea[]): string | null {
  if (!shop.deliveryOn) return null;
  if (shop.deliveryMode === "fixed") return fill(t.dish.deliveryFee, { fee: shop.deliveryFixed === 0 ? t.cart.free : formatPrice(shop.deliveryFixed) });
  const fees = areas.map((a) => a.fee).filter((f): f is number => f !== null);
  return fees.length ? fill(t.dish.deliveryFrom, { fee: formatPrice(Math.min(...fees)) }) : null;
}

export async function generateMetadata({ params }: PageProps<"/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) return { title: t.shop.notFoundTitle };
  // Link preview on WhatsApp / Instagram / Facebook (Open Graph).
  const description = shopDescription(shop);
  const image = shop.shareImageUrl ?? shop.logoUrl;
  return {
    title: shop.name,
    description,
    openGraph: {
      type: "website",
      siteName: shop.name,
      title: shop.name,
      description,
      url: shopUrl(shop.slug),
      images: image
        ? [shop.shareImageUrl ? { url: image, width: 1200, height: 630, alt: shop.name } : { url: image, alt: shop.name }]
        : undefined,
    },
    twitter: {
      card: shop.shareImageUrl ? "summary_large_image" : "summary",
      title: shop.name,
      description,
      images: image ? [image] : undefined,
    },
  };
}

/** The shop page: the owner's sections (in the shop's theme), then all items. */
export default function ShopPage({ params }: PageProps<"/[slug]">) {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <ShopHome params={params} />
    </Suspense>
  );
}

/** "Now" for this request (sale end dates). */
function requestNow(): number {
  return Date.now();
}

/** "Delivery from $3 · Free delivery on orders of $60 or more" */
function deliverySummary(shop: StoreShop, areas: DeliveryArea[]): string {
  if (!shop.deliveryOn) return t.shop.pickupOnly;
  const parts: string[] = [];
  if (shop.deliveryMode === "fixed") {
    parts.push(fill(t.shop.deliveryFixed, { fee: formatPrice(shop.deliveryFixed) }));
  } else {
    const fees = areas.map((a) => a.fee).filter((f): f is number => f !== null);
    if (fees.length > 0) parts.push(fill(t.shop.deliveryFrom, { fee: formatPrice(Math.min(...fees)) }));
  }
  if (shop.freeDeliveryOn && shop.freeDeliveryAbove !== null) {
    parts.push(fill(t.shop.freeDeliveryAbove, { amount: formatPrice(shop.freeDeliveryAbove) }));
  }
  if (shop.pickupOn) parts.push(t.shop.pickupAvailable);
  return parts.join(" · ");
}

async function ShopHome({ params }: { params: PageProps<"/[slug]">["params"] }) {
  const { slug } = await params;
  const view = await getShopView(slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const skin = SKINS[theme];

  const [allProducts, reviews, bestIds, areas, menu, ownAreas, tableMode] = await Promise.all([
    getProducts(shop.id),
    getShopReviews(shop.id),
    getBestSellerIds(shop.id),
    getDeliveryAreas(shop),
    getStoreMenu(shop.id),
    getShopAreas(shop),
    getTableMode(shop),
  ]);
  // Table mode (a table's QR link): Dine-in, locked to that table.
  const table = tableMode?.state === "on" ? tableMode : null;
  const tableCard = table ? (
    <div className="mx-auto w-full max-w-[1200px] px-4">
      <TableCard slug={shop.slug} base={shop.base} table={table.table} zone={table.zone} paused={table.paused} hasBill={!!table.billId} />
    </div>
  ) : null;
  const now = requestNow();
  // Restaurant: dishes outside their hidden hours / incomplete meal deals don't show.
  const products = visibleDishes(allProducts, menu, now);

  // Only COMPLETE sections show — the same rules as the editor's chips.
  const status = storeStatusContext(shop, products, reviews, areas, now);
  // About / Contact / Footer links are never drawn here: About and Contact
  // are their own pages, linked from the footer (always last).
  const sections = readSections(shop.sections, themeOf(theme).defaultSections).filter(
    (s) => !isFooterOnly(s.type) && sectionStatus(s, theme, status).state === "live",
  );
  const lead = sections[0]?.type === "announcement" ? sections[0] : null;
  const rest = lead ? sections.slice(1) : sections;

  const rating = ratings(reviews);
  const card = (p: (typeof products)[number]): CardData => ({
    slug: shop.slug,
    base: shop.base,
    theme,
    reader,
    lowStockAt: shop.lowStockAt,
    maxPieces: shop.maxPieces,
    lbpRate: shop.lbpRate,
    rating: rating.get(p.id),
    dish: cardDish(p, allProducts, menu, now),
    offered: offeredTypes(shop, menu),
  });
  const ctx: PageCtx = { shop, theme, reader, products, bestIds, reviews, areas, card, table: !!table };
  // Table mode: no delivery fees / minimums (how to pay at the table is in the footer, once).
  const delivery = table ? null : deliverySummary(shop, areas);
  const name = shopText(shop, "name", reader);

  // Menu theme + Restaurant mode: the info card under the hero, and the dish list.
  const menuMode = theme === "menu" && !!menu?.settings.restaurantOn;
  const heroId = rest.find((s) => s.type === "hero")?.id ?? null;
  const specials = menuMode ? specialItems(products, allProducts, menu, now) : [];
  const info = tableCard ?? (menuMode && menu ? (
    <div className="mx-auto w-full max-w-[1200px] px-4">
      <MenuInfo
        slug={shop.slug}
        hours={shop.hours}
        settings={menu.settings}
        deliveryText={menuDeliveryText(shop, areas)}
        freeAbove={shop.freeDeliveryOn ? shop.freeDeliveryAbove : null}
        minOrder={shop.minOrder}
        rating={shop.reviewsOn ? shopRating(reviews) : null}
        types={shopOrderTypes(shop, false) /* the normal page: Delivery + Pickup (dine-in comes from table QR links) */}
        pausedText={shop.acceptingOrders ? null : closedMessage(shop)}
        serverNow={now}
        areaMinutes={ownAreas.map((a) => ({ id: a.id, extraMinutes: a.extraMinutes }))}
      />
    </div>
  ) : null);

  return (
    <div className="flex flex-col pb-20">
      {lead && (
        <section id={`sec-${lead.id}`} aria-label={t.backoffice.shopPage.types.announcement.name}>
          <RenderSection section={lead} ctx={ctx} />
        </section>
      )}

      <div className={`flex flex-col pt-6 ${skin.sectionGap}`}>
        {!shop.acceptingOrders && !menuMode && (
          <div className="mx-auto w-full max-w-[1200px] px-4">
            <div role="status" className="sf-notice">
              <p className="font-semibold">{t.shop.closedTitle}</p>
              <p className="text-sm text-sf-muted">{closedMessage(shop)}</p>
            </div>
          </div>
        )}

        {/* Menu: Call / Directions / WhatsApp right at the top. */}
        {theme === "menu" && (
          <div className="mx-auto w-full max-w-[1200px] px-4">
            <ContactButtons
              shop={shop}
              theme={theme}
              directions
              extra={
                showBookButton(menu?.settings, shop, !!table) ? (
                  <BookTable shopName={name} whatsapp={shop.whatsappNumber!} hours={shop.hours!} link={shopUrl(shop.slug)} className={skin.ghost} />
                ) : null
              }
            />
          </div>
        )}

        {info && (!heroId || (table && !menuMode)) && info}

        {rest.map((s, i) => (
          <Fragment key={s.id}>
            {skin.divider === "wave" && i > 0 && <WaveDivider />}
            {s.type === "specials" ? (
              menuMode && specials.length > 0 ? (
                <section id={`sec-${s.id}`} data-section-id={s.id} className="scroll-mt-24">
                  <MenuSpecials title={txt(s.content.title, reader) || t.dish.specials} items={specials} base={shop.base} reader={reader} lbpRate={shop.lbpRate} />
                </section>
              ) : null
            ) : s.type === "all_items" ? (
              // "All items" sits where the owner put it (Page sections).
              <section id="all-items" data-section-id={s.id} className="mx-auto flex w-full max-w-[1200px] scroll-mt-20 flex-col gap-5 px-4">
                <SectionTitle theme={theme} title={txt(s.content.title, reader) || t.shop.allItems} />
                {products.length === 0 ? (
                  <p className="py-16 text-center text-sf-muted">{t.shop.noProducts}</p>
                ) : menuMode && menu ? (
                  <MenuList
                    slug={shop.slug}
                    base={shop.base}
                    products={products}
                    all={allProducts}
                    menu={menu}
                    reader={reader}
                    maxPieces={shop.maxPieces}
                    lbpRate={shop.lbpRate}
                    now={now}
                    showDescription={shop.descriptionOn}
                    shopName={name}
                    types={table ? ["dine_in"] : shopOrderTypes(shop, false)}
                    table={table ? table.table : null}
                  />
                ) : (
                  <AllItems products={products} cards={Object.fromEntries(products.map((p) => [p.id, card(p)]))} theme={theme} reader={reader} shopName={name} filters={shop.filters} perLoad={s.content.per_load} />
                )}
                <div className="flex flex-col gap-1 border-t border-sf-border pt-4 text-sm text-sf-muted">
                  {!table && shop.deliveryOn !== shop.pickupOn && <p className="font-semibold text-sf-text">{shop.deliveryOn ? t.shop.notices.deliveryOnly : t.shop.notices.pickupOnly}</p>}
                  {delivery && <p>{delivery}</p>}
                  {!table && shop.minOrder !== null && <p>{fill(t.shop.minOrder, { amount: formatPrice(shop.minOrder) })}</p>}
                </div>
              </section>
            ) : (
              <>
                <section id={`sec-${s.id}`} className="sf-rise scroll-mt-24">
                  <RenderSection section={s} ctx={ctx} />
                </section>
                {s.id === heroId && (menuMode || !table) && info}
              </>
            )}
          </Fragment>
        ))}
      </div>
      <SectionHighlighter />
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6" aria-label={t.common.loading}>
      <div className="mb-6 aspect-[4/3] w-full animate-pulse rounded-2xl bg-sf-border/60 sm:aspect-[21/9]" />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <li key={i} className="overflow-hidden rounded-2xl bg-sf-surface">
            <div className="aspect-[4/5] w-full animate-pulse bg-sf-border/60" />
            <div className="flex flex-col gap-2 p-3">
              <div className="h-4 w-3/4 animate-pulse rounded bg-sf-border/60" />
              <div className="h-4 w-1/3 animate-pulse rounded bg-sf-border/60" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
