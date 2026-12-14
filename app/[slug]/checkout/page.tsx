import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { createFormToken } from "@/lib/checkout/form-token";
import Link from "next/link";
import { getDeliveryAreas, getProducts, getShopAreas, getShopBySlug } from "@/lib/storefront/data";
import { getShopLanguage } from "@/lib/storefront/shop-language-server";
import { closedMessage } from "@/lib/storefront/ordering";
import { CheckoutForm } from "@/components/storefront/checkout-form";
import { shopHref } from "@/lib/storefront/shop-url";
import type { CheckoutRestaurant } from "@/components/storefront/checkout-form";
import type { StoreShop } from "@/lib/storefront/types";
import { ownerText, type Lang } from "@/lib/i18n/owner-text";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { DEFAULT_RESTAURANT } from "@/lib/restaurant/settings";
import { requestNow } from "@/lib/restaurant/data";
import { etaText, orderTiming, prepRange, slotGrid, type SlotDay } from "@/lib/restaurant/slots";
import { dineInAllowed, shopOrderTypes } from "@/lib/restaurant/order-type";
import { nextOpening } from "@/lib/storefront/hours";
import { isDirectionsLink } from "@/lib/storefront/directions";
import { orderErrorText } from "@/lib/checkout/order-errors";
import { createPublicClient } from "@/lib/supabase/public";
import { getTableMode } from "@/lib/restaurant/table-session";
import { TableRoundForm } from "@/components/storefront/table/table-round-form";
import { loyaltyOn } from "@/lib/loyalty/my";
import { getAccount, type AccountData } from "@/lib/account/data";
import type { CheckoutLoyalty } from "@/components/storefront/checkout-rewards";
import { PageLoading } from "@/components/storefront/page-loading";

export const metadata: Metadata = { title: t.checkout.title };

export default function CheckoutPage({ params }: PageProps<"/[slug]/checkout">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      <Suspense fallback={<PageLoading />}>
        <CheckoutLoader params={params} />
      </Suspense>
    </div>
  );
}

async function CheckoutLoader({ params }: { params: PageProps<"/[slug]/checkout">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const title = <h1 className="font-sf-heading text-3xl font-semibold">{t.checkout.title}</h1>;

  // Closed by the owner (holiday): no form at all.
  if (!shop.acceptingOrders) {
    return (
      <>
      {title}
      <div className="flex flex-col items-start gap-4 rounded-2xl border border-sf-accent bg-sf-surface p-5 text-sf-text">
        <h2 className="text-lg font-semibold">{t.shop.closedTitle}</h2>
        <p>{closedMessage(shop)}</p>
        <Link href={shopHref(shop.base)} className="rounded-full bg-sf-accent px-6 py-3 font-semibold text-sf-on-accent">
          {t.common.backToShop}
        </Link>
      </div>
      </>
    );
  }

  // Table mode (a table's QR link): "Send this round" instead of the checkout.
  const table = await getTableMode(shop);
  if (table?.state === "on") {
    await connection();
    const menu = await getStoreMenu(shop.id);
    return (
      <>
        <h1 className="font-sf-heading text-3xl font-semibold">{t.table.sendTitle}</h1>
        <TableRoundForm
          slug={shop.slug}
          base={shop.base}
          table={table.table}
          firstRound={!table.billId}
          paused={table.paused}
          formToken={createFormToken() ?? ""}
          language={await getShopLanguage(shop)}
          eta={menu ? etaText(prepRange(menu.settings, requestNow()), "dine_in") : null}
        />
      </>
    );
  }

  const areas = await getDeliveryAreas(shop);

  // Signed "page shown at" time for the 4-second spam check. Must be
  // created per visit (never cached), hence connection().
  await connection();
  const formToken = createFormToken();

  const language = await getShopLanguage(shop);
  const [restaurant, shopAreas, products] = await Promise.all([checkoutRestaurant(shop, language), getShopAreas(shop), getProducts(shop.id)]);
  const account = await getAccount(shop.id, { products });
  const loyalty = await checkoutLoyalty(shop.id, account);
  const exemptIds = products.filter((p) => p.tvaExempt).map((p) => p.id);
  return <>{title}<CheckoutForm shop={shop} areas={areas} formToken={formToken ?? ""} language={language} restaurant={restaurant} shopAreas={shopAreas} exemptIds={exemptIds} loyalty={loyalty} account={account ? { email: account.email, addresses: account.addresses, contact: account.contact } : null}
    rewardDishes={loyalty?.linked ? await rewardDishes(shop.id, loyalty, products) : null} /></>;
}

/** Loyalty at checkout: the signed-in customer's rewards, or a short "sign in to use them" box. */
async function checkoutLoyalty(shopId: string, account: AccountData | null): Promise<CheckoutLoyalty | null> {
  const my = account?.loyalty ?? null;
  if (account) {
    if (!my) return null;
    if (my.ready.length === 0 && my.pointsRewards.length === 0) return null;
    return { linked: true, useTypes: my.settings.useTypes, points: my.points, ready: my.ready, pointsRewards: my.pointsRewards };
  }
  return (await loyaltyOn(shopId)) ? { linked: false } : null;
}

/**
 * Free item rewards: the items (+ meal deal step items) and the menu data their popup needs, so
 * "Add free <item>" opens a popup at checkout. Shops without restaurant features get an empty menu.
 */
async function rewardDishes(shopId: string, loyalty: CheckoutLoyalty, products: Awaited<ReturnType<typeof getProducts>>) {
  if (!loyalty.linked) return null;
  const ids = new Set([...loyalty.ready, ...loyalty.pointsRewards].filter((o) => o.kind === "free_item" && o.productId).map((o) => o.productId!));
  if (ids.size === 0) return null;
  const menu = (await getStoreMenu(shopId)) ?? { settings: DEFAULT_RESTAURANT, groups: {}, itemGroups: {}, deals: {}, categories: [] };
  for (const id of [...ids]) for (const s of menu.deals[id] ?? []) for (const i of s.items) ids.add(i.productId);
  const list = products.filter((p) => ids.has(p.id));
  return list.length ? { products: list, menu } : null;
}

/** Restaurant mode at checkout: order types (+ dine-in), ASAP / time slots, pickup card. Null for other shops. */
async function checkoutRestaurant(shop: StoreShop, language: Lang): Promise<CheckoutRestaurant | null> {
  const menu = await getStoreMenu(shop.id);
  if (!menu?.settings.restaurantOn) return null;
  const s = menu.settings;
  const now = requestNow();
  const timing = orderTiming(shop.hours, s, now);
  let slots: SlotDay[] = [];
  if (timing.later) {
    // Which slots are already full (only "full", never counts).
    const { data } = await createPublicClient().rpc("full_slots", { p_shop_slug: shop.slug });
    const full = ((data ?? []) as { day: string; slot: string }[]).map((x) => ({ day: String(x.day), slot: String(x.slot) }));
    slots = slotGrid(shop.hours, s, shop.dayMaxAhead, full, now);
  }
  const closedText =
    timing.timing && !timing.asap && slots.length === 0
      ? orderErrorText("closed_now", JSON.stringify({ opens: new Date(nextOpening(shop.hours, now)).toISOString(), later: false }))
      : null;
  return {
    // Dine-in on the normal checkout only with "Allow dine-in without a table QR".
    types: shopOrderTypes(shop, dineInAllowed(s)),
    timing: timing.timing,
    asap: timing.asap,
    slots,
    prep: prepRange(s, now),
    address: ownerText(shop.addressText, language, shop.defaultLanguage) || null,
    mapsUrl: isDirectionsLink(shop.mapsUrl) ? shop.mapsUrl : null,
    closedText,
  };
}
