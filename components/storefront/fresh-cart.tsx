"use client";

import { useEffect, useRef, useState } from "react";
import { refreshCartAction } from "@/app/[slug]/cart/actions";
import { useCart } from "@/lib/cart/cart";
import type { CartChange } from "@/lib/cart/fresh";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";

/**
 * Refreshes the cart's prices + stock from the shop when `active` becomes
 * true (the drawer opens / the cart page loads). Changes are applied at
 * once and listed for the customer. Checkout still checks again.
 */
export function useFreshCart(slug: string, active: boolean) {
  const { items, hydrated, replaceAll } = useCart(slug);
  const [changes, setChanges] = useState<CartChange[]>([]);
  const busy = useRef(false);
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    if (!active || !hydrated || busy.current || itemsRef.current.length === 0) return;
    busy.current = true;
    const sent = itemsRef.current;
    refreshCartAction(slug, sent)
      .then((res) => {
        if (!res) return;
        // Only apply if the cart didn't change while we were asking.
        if (JSON.stringify(itemsRef.current) === JSON.stringify(sent)) replaceAll(res.lines);
        setChanges(res.changes);
      })
      .catch(() => {
        /* offline: the cart keeps its saved prices; checkout checks again */
      })
      .finally(() => {
        busy.current = false;
      });
  }, [active, hydrated, slug, replaceAll]);

  return { changes, dismiss: () => setChanges([]) };
}

/** "Some things changed since you added them" — prices, stock, removed items. */
export function CartChanges({ changes, onDismiss }: { changes: CartChange[]; onDismiss: () => void }) {
  if (changes.length === 0) return null;
  const c = t.cart.fresh;
  return (
    <div role="status" className="sf-notice gap-2">
      <p className="font-semibold">{c.title}</p>
      <ul className="flex list-disc flex-col gap-1 ps-5">
        {changes.map((x, i) => (
          <li key={i} className="[overflow-wrap:anywhere]">
            {x.kind === "price"
              ? fill(c.price, { name: x.name, old: formatPrice(x.oldPrice), new: formatPrice(x.newPrice) })
              : x.kind === "stock"
                ? fill(c.stock, { name: x.name, count: x.available })
                : fill(c.gone, { name: x.name })}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onDismiss} className="inline-flex min-h-11 w-fit items-center font-semibold underline underline-offset-4">
        {c.ok}
      </button>
    </div>
  );
}
