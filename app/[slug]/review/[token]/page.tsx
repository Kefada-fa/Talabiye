import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getReviewOrder, reviewHit } from "@/lib/storefront/review-order";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { shopText } from "@/lib/storefront/view";
import { shopHref } from "@/lib/storefront/shop-url";
import { ReviewForm, ThankYou } from "@/components/storefront/review-form";
import { firstNameOf } from "@/lib/reviews/review";

// A private link: never in search engines, never passed on to other sites.
export const metadata: Metadata = { title: t.reviews.form.title, robots: { index: false, follow: false }, referrer: "no-referrer" };

/** <shop>/review/<secret>: the customer reviews their delivered / picked-up order (one review per order). */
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
  const skin = SKINS[theme];
  const F = t.reviews.form;
  const shopName = shopText(shop, "name", reader);
  const homeHref = shopHref(shop.base, "/");

  const allowed = await reviewHit("review");
  const order = allowed ? await getReviewOrder(token) : null;
  const valid = order && order.shopSlug === shop.slug;
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className={skin.heading}>{F.title}</h1>
        {valid && <p className="text-sm text-sf-muted">{fill(F.order, { number: order.orderNumber })}</p>}
      </div>
      {!allowed ? (
        <p role="status" className="sf-notice">{F.slow}</p>
      ) : !valid ? (
        <p role="status" className="sf-notice">{F.invalid}</p>
      ) : order.review ? (
        <ThankYou review={order.review} firstName={firstNameOf(order.nameShort)} shopName={shopName} homeHref={homeHref} card={skin.card} button={skin.button} />
      ) : (
        <>
          <p>{fill(F.intro, { shop: shopName })}</p>
          <ReviewForm slug={shop.slug} token={token} items={order.items} nameShort={order.nameShort} needApproval={order.needApproval}
            shopName={shopName} homeHref={homeHref} card={skin.card} button={skin.button} />
        </>
      )}
    </div>
  );
}
