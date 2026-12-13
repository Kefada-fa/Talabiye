"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { useCart } from "@/lib/cart/cart";
import { MAX_QTY_PER_ITEM } from "@/lib/storefront/types";

/* Tracking page (Step 11 C2): auto refresh + "Order again". */

/** Reads the order again every 30 s while it still moves (and when the tab comes back). */
export function TrackRefresh() {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 30_000);
    const back = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", back);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", back);
    };
  }, [router]);
  return null;
}

export type { ReorderLine } from "@/lib/storefront/reorder";
import type { ReorderLine } from "@/lib/storefront/reorder";

/**
 * Puts the same items in the cart WITH their picks (add-ons, leave-out, note, meal deal items).
 * Prices and stock are refreshed as soon as the cart opens (freshenCart), and place_order checks again.
 */
export function ReorderButton({ slug, lines, cartHref, className }: { slug: string; lines: ReorderLine[]; cartHref: string; className: string }) {
  const router = useRouter();
  const { add } = useCart(slug);
  const [done, setDone] = useState(false);
  if (lines.length === 0) return null;
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        if (done) return router.push(cartHref);
        for (const l of lines) {
          add({ productId: l.productId, variantId: l.variantId, name: l.name, optionText: l.option, unitPrice: l.unitPrice, listPrice: l.unitPrice, maxQuantity: MAX_QTY_PER_ITEM, imageUrl: l.photo, ...(l.choices ? { choices: l.choices, choiceLines: l.choiceLines ?? [] } : {}) }, l.quantity);
        }
        setDone(true);
      }}
    >
      {done ? t.track.inCart : t.track.again}
    </button>
  );
}
