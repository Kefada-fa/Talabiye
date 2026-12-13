import type { Metadata } from "next";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { HEX, paletteCss, readableShade, textOn } from "@/lib/storefront/palette";
import { THEME_FONT_VARS } from "@/lib/storefront/fonts";
import { getShopView, type ShopView } from "@/lib/storefront/shop-view";
import { themeOf } from "@/lib/storefront/themes";
import { ShopHeader, ShopHeaderSkeleton } from "@/components/storefront/shop-header";
import { FloatingWhatsApp } from "@/components/storefront/floating-whatsapp";
import { ShopFooter } from "@/components/storefront/shop-footer";
import { CartDrawer } from "@/components/storefront/cart-drawer";
import { getDeliveryAreas, getShopAreas, getProducts, getShopBySlug } from "@/lib/storefront/data";
import { loyaltyOn } from "@/lib/loyalty/my";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { suggestionItems } from "@/lib/restaurant/dish-view";

/** "Now" for this request (sold out today, available hours). */
function requestNow(): number {
  return Date.now();
}
import { shopDescription, shopText } from "@/lib/storefront/view";
import { closedMessage } from "@/lib/storefront/ordering";
import { readSections, type Section } from "@/lib/storefront/section-types";
import { SKINS } from "@/lib/storefront/skins";
import { shopHref, shopUrl } from "@/lib/storefront/shop-url";
import { BookTable } from "@/components/storefront/book-table";
import { showBookButton } from "@/lib/restaurant/book-table";
import { getTableMode } from "@/lib/restaurant/table-session";
import { PlacedBar } from "@/components/storefront/placed-bar";
import { TableBillBar, TableNotice } from "@/components/storefront/table/table-ui";
import { TableTypeGuard } from "@/components/storefront/order-type-guard";

/** Every shop page (About, Contact, items…) describes the shop the same way: the tagline by default. */
export async function generateMetadata({ params }: LayoutProps<"/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  return shop ? { description: shopDescription(shop) } : {};
}

/**
 * Frame for every page of one shop, in the shop's theme: colours (palette
 * tokens), fonts (only the active theme's, display: swap), direction
 * (Arabic = right-to-left), header, floating WhatsApp and footer.
 * The URL slug is read inside <Suspense> (required with Cache Components).
 */
export default function ShopLayout({ children, params }: LayoutProps<"/[slug]">) {
  return (
    <Suspense fallback={<FrameSkeleton />}>
      <ShopFrame params={params}>{children}</ShopFrame>
    </Suspense>
  );
}

function FrameSkeleton() {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-sf-bg text-sf-text">
      <ShopHeaderSkeleton />
      <p className="py-16 text-center text-sf-muted">{t.common.loading}</p>
    </div>
  );
}

async function ShopFrame({ params, children }: { params: LayoutProps<"/[slug]">["params"]; children: React.ReactNode }) {
  const { slug } = await params;
  const view = await getShopView(slug);
  // Unknown shop: the page itself shows the friendly 404.
  if (!view) return <div className="flex min-h-full flex-1 flex-col bg-sf-bg text-sf-text">{children}</div>;
  const { shop, theme, reader, dir } = view;
  const [areas, menu, ownAreas, tableMode] = await Promise.all([getDeliveryAreas(shop), getStoreMenu(shop.id), getShopAreas(shop), getTableMode(shop)]);
  // Table mode (a table's QR link): Dine-in at that table, no delivery bits.
  const table = tableMode?.state === "on" ? tableMode.table : null;
  // Restaurant mode: "Complete your meal" in the cart drawer (the owner's picks that can be ordered now).
  const restaurant = !!menu?.settings.restaurantOn;
  const upsell =
    menu && restaurant && menu.settings.upsellsOn && menu.settings.cartUpsell.length > 0
      ? suggestionItems(menu.settings.cartUpsell, await getProducts(shop.id), menu, reader, requestNow(), shop.maxPieces, undefined, table ? "dine_in" : null)
      : [];
  // The owner's own footer links (Page sections → Footer links), if shown.
  const footer = readSections(shop.sections, themeOf(theme).defaultSections).find(
    (s): s is Section<"footer_links"> => s.type === "footer_links" && s.visible,
  );
  const fonts = themeOf(theme).fonts;
  const fontVars = { "--sf-font-heading": `var(${fonts.heading.cssVar})`, "--sf-font-body": `var(${fonts.body.cssVar})` } as React.CSSProperties;

  return (
    <div
      dir={dir}
      lang={reader.lang}
      data-theme={theme}
      data-cur={view.currency}
      className={`${THEME_FONT_VARS[theme]} sf-root relative isolate flex min-h-full flex-1 flex-col overflow-x-clip bg-sf-bg font-sf-body text-sf-text`}
      style={fontVars}
    >
      <ShopColors view={view} />
      {theme === "glow" && <GlowBlobs />}
      {view.preview && <PreviewBanner base={shop.base} themeName={themeOf(view.preview.theme).name} />}
      <ShopHeader shop={shop} theme={theme} reader={reader} rewards={await loyaltyOn(shop.id)} />
      <Suspense fallback={null}>
        <div className="mx-auto w-full max-w-[1200px] px-4 empty:hidden [&:has(>*)]:pt-4">
          <TableNotice base={shop.base} ended={tableMode?.state === "ended"} />
        </div>
      </Suspense>
      {/* Orders placed from THIS browser, still on their way (never in table mode, never My orders). */}
      {!table && (
        <Suspense fallback={null}>
          <PlacedBar shopId={shop.id} base={shop.base} />
        </Suspense>
      )}
      <main className="flex w-full min-w-0 flex-1 flex-col">{children}</main>
      {table && (
        <>
          <TableBillBar slug={shop.slug} base={shop.base} table={table} />
          <TableTypeGuard slug={shop.slug} />
          <p className="py-4 text-center">
            <a href={shopHref(shop.base, "/table/leave")} className="text-sm text-sf-muted underline underline-offset-4">{t.table.leave}</a>
          </p>
        </>
      )}
      <ShopFooter shop={shop} reader={reader} currency={view.currency} areas={areas} links={footer?.content.links ?? []} sectionId={footer?.id} table={!!table}
        book={
          showBookButton(menu?.settings, shop, !!table) ? (
            <BookTable
              shopName={shopText(shop, "name", reader)}
              whatsapp={shop.whatsappNumber!}
              hours={shop.hours!}
              link={shopUrl(shop.slug)}
              className="inline-flex min-h-11 w-fit items-center text-sm font-semibold text-sf-accent-text underline underline-offset-4"
            />
          ) : null
        }
      />
      {shop.whatsappFloatOn && shop.whatsappNumber && <FloatingWhatsApp number={shop.whatsappNumber} />}
      <CartDrawer
        slug={shop.slug}
        base={shop.base}
        dir={dir}
        closedMessage={shop.acceptingOrders ? null : closedMessage(shop)}
        minOrder={table ? null : shop.minOrder}
        button={SKINS[theme].button}
        restaurant={restaurant}
        freeAbove={!table && restaurant && shop.deliveryOn && shop.freeDeliveryOn ? shop.freeDeliveryAbove : null}
        areaFree={!table && shop.deliveryOn && shop.deliveryMode === "areas" ? ownAreas.map((a) => ({ id: a.id, freeOver: a.freeOver })) : null}
        table={table}
        upsell={upsell}
        tva={shop.tva}
      />
    </div>
  );
}

/**
 * The palette (or the owner's private preview) as CSS variables:
 *   --sf-* = the colour tokens every theme component uses;
 *   --brand-* = what the cart / checkout pages still use, on their white
 *     cards — always a readable shade there.
 * Colours are #RRGGBB only (checked), so nothing else can reach the CSS.
 */
function ShopColors({ view }: { view: ShopView }) {
  const { palette } = view;
  const primary = readableShade(palette.accent, ["#FFFFFF", "#FAFAFA"]);
  const accent = readableShade(palette.accent2, ["#FFFFFF", "#FAFAFA"]);
  if (![primary, accent].every((c) => HEX.test(c))) return null;
  const css =
    `html:root { ${paletteCss(palette)} color-scheme: ${isDark(palette.bg) ? "dark" : "light"}; ` +
    `--brand-primary: ${primary} !important; --brand-on-primary: ${textOn(primary)} !important; --brand-accent: ${accent} !important; }` +
    ` body { background: var(--sf-bg); }`;
  return <style>{css}</style>;
}

function isDark(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 < 128;
}

/** Glow theme: soft colour blobs drifting behind the page (still for reduced motion). */
function GlowBlobs() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div className="sf-blob absolute -start-24 -top-24 h-80 w-80 rounded-full bg-sf-accent opacity-25 blur-3xl" />
      <div className="sf-blob absolute -end-28 top-1/3 h-96 w-96 rounded-full bg-sf-accent-2 opacity-30 blur-3xl [animation-delay:-6s]" />
      <div className="sf-blob absolute bottom-0 start-1/4 h-72 w-72 rounded-full bg-sf-accent opacity-15 blur-3xl [animation-delay:-12s]" />
    </div>
  );
}

function PreviewBanner({ base, themeName }: { base: string; themeName: string }) {
  return (
    <div role="status" className="bg-sf-text px-4 py-2 text-center text-sm text-sf-bg">
      {fill(t.shop.previewBanner, { theme: themeName })}{" "}
      {/* A plain link: it goes to a route that clears the preview cookie. */}
      <a href={shopHref(base, "/try/end")} className="inline-flex min-h-11 items-center font-semibold underline">
        {t.shop.previewEnd}
      </a>
    </div>
  );
}
