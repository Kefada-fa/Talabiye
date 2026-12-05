import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getRestaurantData, requestNow } from "@/lib/restaurant/data";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { MenuBoard } from "@/components/backoffice/restaurant/menu-board";

const m = t.backoffice.restaurant.menu;

export const metadata: Metadata = { title: m.title };

/** Menu fast mode (restaurant mode): prices, sold out today and order, all on one page. */
export default function MenuPage() {
  return (
    <div className="flex flex-col gap-5">
      <PageTitle title={m.title} subtitle={m.intro} />
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <MenuLoader />
      </Suspense>
    </div>
  );
}

async function MenuLoader() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const data = await getRestaurantData(ctx.current.id, ctx.current.role === "owner");
  if (!data.settings.restaurantOn) {
    return (
      <Card>
        <p className="text-bo-muted">
          {m.off}{" "}
          <Link href="/dashboard/settings/restaurant" className="font-semibold text-bo-accent underline">{t.backoffice.restaurant.title}</Link>
        </p>
      </Card>
    );
  }
  return <MenuBoard products={data.products} categories={data.categories} isOwner={ctx.current.role === "owner"} now={requestNow()} />;
}
