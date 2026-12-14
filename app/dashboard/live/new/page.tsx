import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getDeliveryAreas, getDeliveryPrices, getProducts, getShopBySlug } from "@/lib/storefront/data";
import { getStoreMenu } from "@/lib/restaurant/store-data";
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
  const [products, menu, prices, governorates] = await Promise.all([
    getProducts(shop.id),
    getStoreMenu(shop.id),
    getDeliveryPrices(shop.id),
    shop.deliveryMode === "areas" ? Promise.resolve([]) : getDeliveryAreas(shop),
  ]);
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
      }}
    />
  );
}
