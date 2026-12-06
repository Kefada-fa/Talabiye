"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { orderTypesAction } from "@/app/[slug]/cart/actions";
import { useCart } from "@/lib/cart/cart";
import { fill, t } from "@/lib/i18n";
import type { OrderType } from "@/lib/restaurant/order-type";

/**
 * When the customer picks another order type (menu switch, checkout), the
 * cart drops lines that aren't "Available for" it and says so.
 * place_order refuses them anyway (item_not_for_type).
 */
export function useOrderTypeGuard(slug: string) {
  const { items, replaceAll } = useCart(slug);
  const [notice, setNotice] = useState<string | null>(null);
  const check = useCallback(
    async (type: OrderType) => {
      if (items.length === 0) return;
      const map = await orderTypesAction(slug, [...new Set(items.map((i) => i.productId))]);
      if (!map) return;
      const gone = items.filter((i) => map[i.productId] && !map[i.productId].includes(type));
      if (gone.length === 0) return;
      replaceAll(items.filter((i) => !gone.includes(i)));
      setNotice(fill(t.orderTypes.removed, { type: t.dish.types[type], items: [...new Set(gone.map((i) => i.name))].join(", ") }));
    },
    [items, slug, replaceAll],
  );
  return { check, notice, clearNotice: () => setNotice(null) };
}

/**
 * Table mode starts (a table's QR link): the cart keeps only what's
 * "Available for" Dine-in, with the order-type message (not "no longer
 * available"). Once per page load, after the cart is read.
 */
export function TableTypeGuard({ slug }: { slug: string }) {
  const { hydrated } = useCart(slug);
  const guard = useOrderTypeGuard(slug);
  const done = useRef(false);
  const check = guard.check;
  useEffect(() => {
    if (!hydrated || done.current) return;
    done.current = true;
    void check("dine_in");
  }, [hydrated, check]);
  if (!guard.notice) return null;
  return (
    <div className="fixed inset-x-0 top-2 z-40 mx-auto w-full max-w-md px-4">
      <TypeNotice text={guard.notice} onClose={guard.clearNotice} />
    </div>
  );
}

export function TypeNotice({ text, onClose }: { text: string | null; onClose: () => void }) {
  if (!text) return null;
  return (
    <div role="status" className="sf-notice flex items-start justify-between gap-3">
      <p className="text-sm">{text}</p>
      <button type="button" onClick={onClose} className="min-h-11 shrink-0 px-2 text-sm font-semibold underline underline-offset-4">
        {t.cart.fresh.ok}
      </button>
    </div>
  );
}
