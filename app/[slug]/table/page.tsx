import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";
import { getTableMode } from "@/lib/restaurant/table-session";
import { TableBill } from "@/components/storefront/table/table-bill";

export const metadata: Metadata = { title: t.table.billTitle, robots: { index: false } };

/** "Your table's bill" — only for a phone in table mode (signed cookie). */
export default function TableBillPage({ params }: PageProps<"/[slug]/table">) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-6">
      <h1 className="font-sf-heading text-3xl font-semibold">{t.table.billTitle}</h1>
      <Suspense fallback={<p className="py-10 text-center text-sf-muted">{t.common.loading}</p>}>
        <Bill params={params} />
      </Suspense>
    </div>
  );
}

async function Bill({ params }: { params: PageProps<"/[slug]/table">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  const mode = await getTableMode(shop);
  if (mode?.state !== "on") {
    return (
      <div className="sf-notice flex flex-col items-start gap-3">
        <p className="font-semibold">{t.table.ended}</p>
        <Link href={shopHref(shop.base)} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{t.common.backToShop}</Link>
      </div>
    );
  }
  return <TableBill slug={shop.slug} base={shop.base} table={mode.table} lbpRate={shop.lbpRate} />;
}
