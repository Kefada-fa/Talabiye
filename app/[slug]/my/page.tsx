import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getShopBySlug } from "@/lib/storefront/data";
import { shopHref } from "@/lib/storefront/shop-url";

/** The old phone "My orders" page: customers now sign in with their email at <shop>/account. */
export default function OldMyOrders({ params }: PageProps<"/[slug]/my">) {
  return (
    <Suspense fallback={null}>
      <Go params={params} />
    </Suspense>
  );
}

async function Go({ params }: Pick<PageProps<"/[slug]/my">, "params">) {
  const { slug } = await params;
  const shop = await getShopBySlug(slug);
  return redirect(shop ? shopHref(shop.base, "/account") : "/");
}
