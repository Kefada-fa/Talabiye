import type { Metadata } from "next";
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

const f = t.backoffice.inventory.form;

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
    (await createClient()).from("products").select("size_guide").eq("id", item.id).maybeSingle(),
    getItemMenu(item.id),
    getRestaurantData(ctx.current.id, isOwner),
  ]);
  const rs = rest.settings;
  const menuOn = rs.restaurantOn || rs.addonsOn || rs.badgesOn || rs.upsellsOn;
  const products = rest.products.map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
  const now = requestNow();
  const orderCount = new Set(buyers.map((b) => b.orderId)).size;

  return (
    <div className="flex flex-col gap-5">
      <ItemEditor
        key={version(item)}
        data={data}
        item={item}
        initial={formFromItem(item)}
        orderedValueIds={orderedValueIds}
        orderCount={orderCount}
        duplicated={false}
        flash={typeof sp.saved === "string" ? f.saved : null}
        warning={sp.photos === "failed" ? f.photosUploadFailed : null}
      />
      {menu && menuOn && (
        <ItemMenuCard productId={item.id} initial={menu} groups={rest.groups} products={products} settings={rs} now={now} />
      )}
      {menu && (rs.dealsOn || menu.kind === "deal") && (
        <DealCard
          productId={item.id}
          initial={rest.deals[item.id] ?? []}
          isDeal={menu.kind === "deal"}
          hasOptions={item.types.length > 0}
          products={products}
          isOwner={isOwner}
        />
      )}
      <ItemSizeGuide
        shopId={ctx.current.id}
        productId={item.id}
        initial={readSizeGuide((guideRow.data as { size_guide?: unknown } | null)?.size_guide)}
        options={item.types.map((x) => x.name).filter(Boolean)}
      />
      <WhoBought buyers={buyers} />
      <StockHistory changes={history} />
    </div>
  );
}
