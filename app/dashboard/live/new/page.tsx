import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getShopBySlug } from "@/lib/storefront/data";
import { loadNewOrderSetup } from "@/lib/orders/new-order-setup";
import { Card } from "@/components/backoffice/ui";
import { normalizeLebanesePhone } from "@/lib/phone";
import { NewOrder } from "@/components/backoffice/new-order/new-order";

const N = t.backoffice.newOrder;

export const metadata: Metadata = { title: N.title };

/** Live → "+ New order" (every member; order_create checks the rights and every rule again). */
export default function NewOrderPage({ searchParams }: PageProps<"/dashboard/live/new">) {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <NewOrderLoader searchParams={searchParams} />
    </Suspense>
  );
}

async function NewOrderLoader({ searchParams }: { searchParams: PageProps<"/dashboard/live/new">["searchParams"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  // The catalogue as customers see it (active items, today's prices); a suspended shop has none.
  const shop = await getShopBySlug(ctx.current.slug);
  if (!shop) return <Card><p className="text-bo-muted">{N.errors.generic}</p></Card>;
  // ?phone= from a customer page: a Lebanese mobile only (anything else is ignored).
  const sp = await searchParams;
  const startPhone = normalizeLebanesePhone(typeof sp.phone === "string" ? sp.phone : "") ?? undefined;
  return <NewOrder setup={await loadNewOrderSetup(shop, ctx.current.role)} startPhone={startPhone} />;
}
