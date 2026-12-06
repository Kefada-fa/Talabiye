import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getRestaurantSettings } from "@/lib/restaurant/data";
import { getShopBySlug } from "@/lib/storefront/data";
import { getTablePicker, getTableQrs, getTablesBoard } from "@/lib/backoffice/tables";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { TablesBoardView } from "@/components/backoffice/tables/tables-board";

const tt = t.backoffice.tables;

export const metadata: Metadata = { title: tt.title };

/** Tables board (Restaurant + Dine-in, every member): states, bills, first-order OKs, QR codes. */
export default function TablesPage() {
  return (
    <div className="flex flex-col gap-5">
      <PageTitle title={tt.title} subtitle={tt.intro} />
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <TablesLoader />
      </Suspense>
    </div>
  );
}

async function TablesLoader() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const { settings } = await getRestaurantSettings(ctx.current.id);
  if (!settings.restaurantOn || !settings.dineInOn) {
    return (
      <Card>
        <p className="text-bo-muted">
          {tt.off}{" "}
          <Link href="/dashboard/settings/restaurant" className="font-semibold text-bo-accent underline">{t.backoffice.restaurant.title}</Link>
        </p>
      </Card>
    );
  }
  const shop = await getShopBySlug(ctx.current.slug);
  const [board, picker, qrs] = await Promise.all([
    getTablesBoard(ctx.current.id, ctx.current.role === "owner"),
    getTablePicker(ctx.current.id, shop?.defaultLanguage ?? "en"),
    getTableQrs(ctx.current.id, ctx.current.slug),
  ]);
  if (!board) return <Card><p className="text-bo-muted">{tt.errors.generic}</p></Card>;
  return <TablesBoardView initial={board} picker={picker} qrs={qrs} />;
}
