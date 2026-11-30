import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getReviewOrder } from "@/lib/storefront/review-order";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { shopText } from "@/lib/storefront/view";
import { ReviewForm } from "@/components/storefront/review-form";

// A private link: never in search engines.
export const metadata: Metadata = { title: t.shop.review.title, robots: { index: false, follow: false } };

/** <shop>/review/<secret>: the customer reviews the items of their paid order. */
export default function ReviewPage({ params }: { params: Promise<{ slug: string; token: string }> }) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Review params={params} />
    </Suspense>
  );
}

async function Review({ params }: { params: Promise<{ slug: string; token: string }> }) {
  const { slug, token } = await params;
  const view = await getShopView(slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const order = await getReviewOrder(token);
  const skin = SKINS[theme];
  const valid = order && order.shopSlug === shop.slug;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8">
      <h1 className={`${skin.heading}`}>{t.shop.review.title}</h1>
      {!valid ? (
        <p role="status" className="sf-notice">{t.shop.review.invalid}</p>
      ) : (
        <>
          <p>{fill(t.shop.review.intro, { shop: shopText(shop, "name", reader) })}</p>
          <p className="text-sm text-sf-muted">{fill(t.shop.review.order, { number: order.orderNumber })}</p>
          <ReviewForm slug={shop.slug} token={token} items={order.items} card={skin.card} button={skin.button} />
        </>
      )}
    </div>
  );
}
