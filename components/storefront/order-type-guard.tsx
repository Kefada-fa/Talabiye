"use client";

import { useCallback, useState } from "react";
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
