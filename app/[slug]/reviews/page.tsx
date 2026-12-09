import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getProducts, getShopBySlug, getShopReviews } from "@/lib/storefront/data";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { shopHref } from "@/lib/storefront/shop-url";
import { productText, shopText } from "@/lib/storefront/view";
import { shopAverage } from "@/lib/reviews/review";
import { Stars } from "@/components/storefront/kit";
import { ReviewCard } from "@/components/storefront/review-card";

export async function generateMetadata({ params }: PageProps<"/[slug]/reviews">): Promise<Metadata> {
  const shop = await getShopBySlug((await params).slug);
  return { title: shop ? `${t.reviews.page.title} · ${shop.name}` : t.shop.notFoundTitle };
}

/** <shop>/reviews: every approved review (one per delivered / picked-up order). Reviews off → 404. */
export default function ReviewsPage({ params }: PageProps<"/[slug]/reviews">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Reviews params={params} />
    </Suspense>
  );
}

async function Reviews({ params }: { params: PageProps<"/[slug]/reviews">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view || !view.shop.reviewsOn) notFound();
  const { shop, theme, reader } = view;
  const [reviews, products] = await Promise.all([getShopReviews(shop.id), getProducts(shop.id)]);
  const skin = SKINS[theme];
  const avg = shopAverage(reviews);
  const byId = new Map(products.map((p) => [p.id, p]));
  const shopName = shopText(shop, "name", reader);
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-2">
        <h1 className={`${skin.heading} text-4xl`}>{t.reviews.page.title}</h1>
        {avg && <Stars avg={avg.avg} count={avg.count} size="md" />}
        <p className="text-sf-muted">{t.reviews.page.intro}</p>
      </div>
      {reviews.length === 0 ? (
        <p className="sf-notice">{t.reviews.page.none}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {reviews.map((r) => {
            const liked = r.liked.map((id) => byId.get(id)).filter((p) => p !== undefined);
            return (
              <li key={r.id} className="flex flex-col gap-1">
                <ReviewCard review={r} shopName={shopName} card={skin.card} />
                {liked.length > 0 && (
                  <p className="px-1 text-sm text-sf-muted">
                    {fill(t.reviews.page.liked, { items: "" })}
                    {liked.map((p, i) => (
                      <span key={p.id}>
                        {i > 0 && ", "}
                        <Link href={shopHref(shop.base, `/p/${p.id}`)} className="font-semibold text-sf-accent-text underline">{productText(p, "name", reader)}</Link>
                      </span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
