import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getRestaurantSettings } from "@/lib/restaurant/data";
import { getKitchenOrders } from "@/lib/restaurant/kitchen";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopUrl } from "@/lib/storefront/shop-url";
import { getTablePicker, getTableQrs, getTablesBoard } from "@/lib/backoffice/tables";
import { getLiveBoard, getLiveNeeds, getLiveSetup } from "@/lib/orders/live";
import { getCompanyReach, getDeliveryPartners } from "@/lib/orders/delivery";
import { balancesAvailable } from "@/lib/orders/balances-data";
import { BackInStockNotice } from "@/components/backoffice/back-in-stock/notice";
import Link from "next/link";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { LiveView, type LiveTab } from "@/components/backoffice/live/live-view";

const L = t.backoffice.live;

export const metadata: Metadata = { title: L.title };

/**
 * Live (every member): Orders (delivery + pickup) · Kitchen (kitchen screen
 * on) · Tables (dine-in on). Invoices stays the full history.
 */
export default function LivePage({ searchParams }: PageProps<"/dashboard/live">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <PageTitle title={L.title} subtitle={L.intro} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link href="/dashboard/live/new" className="inline-flex min-h-11 items-center rounded-xl bg-bo-accent px-5 text-base font-semibold text-white hover:bg-bo-accent-hover">
            {t.backoffice.newOrder.button}
          </Link>
          <Suspense fallback={null}>
            <BalancesLink />
          </Suspense>
          <Link href="/dashboard/live/handovers" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
            {L.delivery.handovers}
          </Link>
        </div>
      </div>
      <Suspense fallback={null}>
        <LiveBackInStock />
      </Suspense>
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <LiveLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** Step 14.4: customers waiting for items that are back in stock. */
async function LiveBackInStock() {
  const ctx = await getDashboardContext();
  return ctx.current ? <BackInStockNotice shopId={ctx.current.id} /> : null;
}

/** "Delivery balances": only for shops with a delivery company (balancesAvailable). */
async function BalancesLink() {
  const ctx = await getDashboardContext();
  if (!ctx.current || !(await balancesAvailable(ctx.current.id))) return null;
  return (
    <Link href="/dashboard/live/balances" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
      {L.balances.link}
    </Link>
  );
}

async function LiveLoader({ searchParams }: { searchParams: PageProps<"/dashboard/live">["searchParams"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const shopId = ctx.current.id;
  const sp = await searchParams;
  const wanted = sp.tab;
  const openId = typeof sp.open === "string" && /^[0-9a-f-]{36}$/i.test(sp.open) ? sp.open : undefined;
  const [{ settings }, setup, board, needs, partners, reach] = await Promise.all([
    getRestaurantSettings(shopId),
    getLiveSetup(shopId),
    getLiveBoard(shopId),
    getLiveNeeds(shopId),
    getDeliveryPartners(shopId),
    getCompanyReach(shopId),
  ]);
  if (!board) return <Card><p className="text-bo-muted">{L.errors.generic}</p></Card>;

  const kitchenOn = settings.restaurantOn && settings.kitchenScreenOn;
  const tablesOn = settings.restaurantOn && settings.dineInOn;
  const tabs: LiveTab[] = ["orders", ...(kitchenOn ? (["kitchen"] as const) : []), ...(tablesOn ? (["tables"] as const) : [])];
  const tab: LiveTab = tabs.find((x) => x === wanted) ?? "orders";

  const [kitchenOrders, tables] = await Promise.all([
    kitchenOn ? getKitchenOrders(shopId) : null,
    tablesOn
      ? (async () => {
          const shop = await getShopBySlug(ctx.current!.slug);
          const [tb, picker, qrs] = await Promise.all([
            getTablesBoard(shopId, ctx.current!.role === "owner"),
            getTablePicker(shopId, shop?.defaultLanguage ?? "en"),
            getTableQrs(shopId, ctx.current!.slug),
          ]);
          return tb ? { board: tb, picker, qrs } : undefined;
        })()
      : undefined,
  ]);

  return (
    <LiveView
      tab={tab}
      tabs={tabs.filter((x) => x !== "tables" || tables)}
      needs={needs}
      orders={{
        board,
        setup: {
          by: setup.by,
          kitchenOn,
          printOnConfirm: settings.restaurantOn && settings.kitchenPrintOnConfirm,
          canDownload: can(ctx.current.role, "invoice_download"),
          canShare: can(ctx.current.role, "invoice_share"),
          canResend: can(ctx.current.role, "email_resend"),
          canPack: can(ctx.current.role, "packing_print"),
          restaurant: settings.restaurantOn,
          defaultPrep: settings.prepMax ?? settings.prepMin ?? 20,
          msg: { shopName: setup.shopName, shopBase: shopUrl(ctx.current!.slug), templates: setup.templates, whish: setup.whish, deposit: { instructions: setup.deposit.instructions } },
          deposit: { type: setup.deposit.type, amount: setup.deposit.amount },
          partners,
          reach,
          openId,
        },
      }}
      kitchen={kitchenOn ? { orders: kitchenOrders ?? [], soundOn: settings.kitchenSoundOn } : undefined}
      tables={tables ?? undefined}
    />
  );
}
