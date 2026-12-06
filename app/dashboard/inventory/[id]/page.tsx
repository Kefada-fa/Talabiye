import type { Metadata } from "next";
import Link from "next/link";
import { Tabs } from "@/components/backoffice/tabs";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { formFromItem } from "@/lib/inventory/form";
import { getBuyers, getInventory, getOrderedValueIds, getStockHistory } from "@/lib/inventory/data";
import type { InvItem } from "@/lib/inventory/types";
import { ItemEditor } from "@/components/backoffice/inventory/item-editor";
import { StockHistory, WhoBought } from "@/components/backoffice/inventory/item-extras";
import { ItemSizeGuide } from "@/components/backoffice/inventory/item-size-guide";
import { readSizeGuide } from "@/lib/storefront/size-guide";
import { getItemMenu, getRestaurantData, requestNow } from "@/lib/restaurant/data";
import { DealCard, ItemMenuCard } from "@/components/backoffice/restaurant/item-menu";
import { ItemSaleRules } from "@/components/backoffice/inventory/item-sale-rules";
import { readOrderTypes, shopOrderTypes } from "@/lib/restaurant/order-type";

const f = t.backoffice.inventory.form;
const tb = t.backoffice.inventory.tabs;

/** The browser tab shows the item's name (read with the member's own login: RLS). */
export async function generateMetadata({ params }: PageProps<"/dashboard/inventory/[id]">): Promise<Metadata> {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { title: f.editTitle };
  const supabase = await createClient();
  const { data } = await supabase.from("products").select("name").eq("id", id).maybeSingle();
  return { title: (data?.name as string | undefined) ?? f.editTitle };
}

/** Short fingerprint of an item (without photos): when it changes after a
 *  save, the editor starts again from the saved data. */
function version(item: InvItem): string {
  const text = JSON.stringify({ ...item, photos: undefined });
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export default function ItemPage({ params, searchParams }: PageProps<"/dashboard/inventory/[id]">) {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <ItemLoader params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ItemLoader({
  params,
  searchParams,
}: {
  params: PageProps<"/dashboard/inventory/[id]">["params"];
  searchParams: PageProps<"/dashboard/inventory/[id]">["searchParams"];
}) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const data = await getInventory(ctx.current.id, ctx.current.role === "owner");
  const item = data.items.find((it) => it.id === id);
  if (!item) notFound();

  const isOwner = ctx.current.role === "owner";
  const [buyers, history, orderedValueIds, guideRow, menu, rest] = await Promise.all([
    getBuyers(item.id),
    getStockHistory(item.id, ctx.user.id),
    getOrderedValueIds(item.id),
    (await createClient()).from("products").select("size_guide, order_types, tva_exempt, shops (tva_on)").eq("id", item.id).maybeSingle(),
    getItemMenu(item.id),
    getRestaurantData(ctx.current.id, isOwner),
  ]);
  const rs = rest.settings;
  const sale = guideRow.data as { order_types?: string[]; tva_exempt?: boolean; shops?: { tva_on?: boolean } | null } | null;
  const menuOn = rs.restaurantOn || rs.addonsOn || rs.badgesOn || rs.upsellsOn;
  const products = rest.products.map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
  const now = requestNow();
  const orderCount = new Set(buyers.map((b) => b.orderId)).size;

  const showMenu = !!menu && menuOn;
  const showDeal = !!menu && (rs.dealsOn || menu.kind === "deal");
  const tab = typeof sp.tab === "string" ? sp.tab : undefined;
  // "Available for" + TVA exempt: on the Menu / Meal deal tab when there is
  // one (restaurants), otherwise on the Item tab (every other shop type).
  const hasMenuTab = !!menu && (showMenu || showDeal);
  const saleRules = (
    <ItemSaleRules
      productId={item.id}
      initialTypes={readOrderTypes(sale?.order_types)}
      initialExempt={sale?.tva_exempt === true}
      offered={shopOrderTypes({ deliveryOn: true, pickupOn: true }, rs.restaurantOn && rs.dineInOn)}
      tvaOn={sale?.shops?.tva_on === true}
      isOwner={isOwner}
    />
  );

  const tabs = [
    {
      id: "item",
      label: tb.item,
      content: (
        <>
          <ItemEditor
            key={version(item)}
            bare
            data={data}
            item={item}
            initial={formFromItem(item)}
            orderedValueIds={orderedValueIds}
            orderCount={orderCount}
            duplicated={false}
            flash={typeof sp.saved === "string" ? f.saved : null}
            warning={sp.photos === "failed" ? f.photosUploadFailed : null}
          />
          <ItemSizeGuide
            shopId={ctx.current.id}
            productId={item.id}
            initial={readSizeGuide((guideRow.data as { size_guide?: unknown } | null)?.size_guide)}
            options={item.types.map((x) => x.name).filter(Boolean)}
          />
          {!hasMenuTab && saleRules}
        </>
      ),
    },
    ...(menu && (showMenu || showDeal)
      ? [
          {
            id: "menu",
            // A meal deal's page: its steps are the main thing here.
            label: menu.kind === "deal" ? tb.deal : tb.menu,
            content: (
              <>
                {menu.kind === "deal" && showDeal && (
                  <DealCard productId={item.id} initial={rest.deals[item.id] ?? []} isDeal hasOptions={item.types.length > 0} products={products} isOwner={isOwner} />
                )}
                {showMenu && (
                  <ItemMenuCard productId={item.id} initial={menu} groups={rest.groups} products={products} settings={rs} now={now} />
                )}
                {menu.kind !== "deal" && showDeal && (
                  <DealCard productId={item.id} initial={rest.deals[item.id] ?? []} isDeal={false} hasOptions={item.types.length > 0} products={products} isOwner={isOwner} />
                )}
                {saleRules}
              </>
            ),
          },
        ]
      : []),
    {
      id: "history",
      label: tb.history,
      count: orderCount,
      content: (
        <>
          <WhoBought buyers={buyers} />
          <StockHistory changes={history} />
        </>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <Link href="/dashboard/inventory" className="inline-flex min-h-11 w-fit items-center font-semibold text-bo-accent">
        ← {f.back}
      </Link>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 font-bo-heading text-2xl font-semibold [overflow-wrap:anywhere] md:text-3xl">{item.name}</h1>
        {!item.isActive && <span className="rounded-full bg-bo-page px-2.5 py-1 text-xs font-semibold text-bo-muted">{t.backoffice.inventory.hidden}</span>}
      </div>
      <Tabs idBase="item" label={tb.label} tabs={tabs} initial={tab} urlKey="tab" />
    </div>
  );
}
