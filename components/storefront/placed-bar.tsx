import { barOrders } from "@/lib/storefront/placed-orders";
import { myPlaced, placedStates } from "@/lib/storefront/placed-data";
import { PlacedBarView } from "@/components/storefront/placed-bar-view";
import { shopHref } from "@/lib/storefront/shop-url";

/**
 * "Your order GLOD-0012 · Track" (Step 11 add-on): orders placed from THIS
 * browser (signed sf_placed cookie) that are still on their way. Never in
 * table mode, never a link to My orders.
 */
export async function PlacedBar({ shopId, base }: { shopId: string; base: string }) {
  const mine = await myPlaced(shopId);
  if (mine.length === 0) return null;
  const states = await placedStates(shopId, mine);
  if (!states) return null;
  const open = barOrders(mine, states);
  if (open.length === 0) return null;
  return <PlacedBarView orders={open.map((o) => ({ number: o.n, href: shopHref(base, `/track/${o.k}`) }))} />;
}
