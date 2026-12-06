import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { CartView } from "@/components/storefront/cart-view";
import { getTableMode } from "@/lib/restaurant/table-session";

export const metadata: Metadata = { title: t.cart.title };

/** Cart page. The cart itself lives in the browser (localStorage). */
export default function CartPage({ params }: PageProps<"/[slug]/cart">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      <Suspense fallback={<p className="py-10 text-center text-sf-muted">{t.common.loading}</p>}>
        <CartLoader params={params} />
      </Suspense>
    </div>
  );
}

async function CartLoader({ params }: { params: PageProps<"/[slug]/cart">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  // Table mode: this cart is the next round for the table (no delivery, no minimum).
  const table = (await getTableMode(shop))?.state === "on";
  return (
    <>
      <h1 className="font-sf-heading text-3xl font-semibold">{table ? t.table.thisRound : t.cart.title}</h1>
      <CartView slug={shop.slug} shop={shop} table={table} />
    </>
  );
}
