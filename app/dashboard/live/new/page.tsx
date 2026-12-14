import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getDeliveryAreas, getDeliveryPrices, getProducts, getShopBySlug } from "@/lib/storefront/data";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { createClient } from "@/lib/supabase/server";
import { getCompanyReach, getDeliveryPartners } from "@/lib/orders/delivery";
import { activeListOwner } from "@/lib/delivery/price-lists";
import { Card } from "@/components/backoffice/ui";
import { NewOrder } from "@/components/backoffice/new-order/new-order";

const N = t.backoffice.newOrder;

export const metadata: Metadata = { title: N.title };

/** Live → "+ New order" (every member; order_create checks the rights and every rule again). */
export default function NewOrderPage() {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <NewOrderLoader />
    </Suspense>
  );
}

async function NewOrderLoader() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  // The catalogue as customers see it (active items, today's prices); a suspended shop has none.
  const shop = await getShopBySlug(ctx.current.slug);
  if (!shop) return <Card><p className="text-bo-muted">{N.errors.generic}</p></Card>;
  const supabase = await createClient();
  const [products, menu, prices, governorates, partners, reach, row] = await Promise.all([
    getProducts(shop.id),
    getStoreMenu(shop.id),
    getDeliveryPrices(shop.id),
    shop.deliveryMode === "areas" ? Promise.resolve([]) : getDeliveryAreas(shop),
    getDeliveryPartners(shop.id),
    getCompanyReach(shop.id),
    supabase.from("shops").select("delivery_by, main_company_id").eq("id", shop.id).maybeSingle(),
  ]);
  // Who delivers with the prices customers pay (= private.active_list): own drivers or the Main company.
  const by = row.data?.delivery_by === "own" || row.data?.delivery_by === "both" ? row.data.delivery_by : "company";
  const main = partners.companies.find((c) => c.id === row.data?.main_company_id) ?? null;
  const owner = activeListOwner(by, main);
  const carrier = owner === "own" ? null : (main?.name ?? null);
  const others = partners.companies
    .filter((c) => c.active && c.id !== owner && reach[c.id])
    .map((c) => ({ name: c.name, reach: reach[c.id] }));
  return (
    <NewOrder
      setup={{
        role: ctx.current.role,
        lang: shop.defaultLanguage,
        deliveryOn: shop.deliveryOn,
        whishOn: !!shop.whish,
        minOrder: shop.minOrder,
        products,
        menu,
        prices,
        governorates,
        carrier,
        others,
        lbpRate: shop.lbpRate,
        restaurant: !!menu?.settings.restaurantOn,
      }}
    />
  );
}
