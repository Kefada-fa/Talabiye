import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { CartView } from "@/components/storefront/cart-view";

export const metadata: Metadata = { title: t.cart.title };

/** Cart page. The cart itself lives in the browser (localStorage). */
export default function CartPage({ params }: PageProps<"/[slug]/cart">) {
  return (
    <div className="mx-auto my-4 flex w-full max-w-3xl flex-col gap-4 rounded-3xl bg-white px-4 py-6 text-zinc-900 shadow-sm sm:px-6">
      <h1 className="text-2xl font-semibold">{t.cart.title}</h1>
      <Suspense fallback={<p className="py-10 text-center text-zinc-500">{t.common.loading}</p>}>
        <CartLoader params={params} />
      </Suspense>
    </div>
  );
}

async function CartLoader({ params }: { params: PageProps<"/[slug]/cart">["params"] }) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) notFound();
  return <CartView slug={shop.slug} shop={shop} />;
}
