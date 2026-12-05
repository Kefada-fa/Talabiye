import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getRestaurantSettings } from "@/lib/restaurant/data";
import { getKitchenOrders } from "@/lib/restaurant/kitchen";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { KitchenBoard } from "@/components/backoffice/restaurant/kitchen-board";

const k = t.backoffice.restaurant.kitchen;

export const metadata: Metadata = { title: k.title };

/** Kitchen screen (Restaurant mode, every member): new orders → preparing → ready. */
export default function KitchenPage() {
  return (
    <div className="flex flex-col gap-5">
      <PageTitle title={k.title} subtitle={k.intro} />
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <KitchenLoader />
      </Suspense>
    </div>
  );
}

async function KitchenLoader() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const [{ settings }, orders] = await Promise.all([getRestaurantSettings(ctx.current.id), getKitchenOrders(ctx.current.id)]);
  if (!settings.restaurantOn) {
    return (
      <Card>
        <p className="text-bo-muted">
          {k.off}{" "}
          <Link href="/dashboard/settings/restaurant" className="font-semibold text-bo-accent underline">{t.backoffice.restaurant.title}</Link>
        </p>
      </Card>
    );
  }
  return <KitchenBoard initial={orders ?? []} soundOn={settings.kitchenSoundOn} defaultPrep={settings.prepMax ?? settings.prepMin ?? 20} />;
}
