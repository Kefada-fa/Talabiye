"use client";

import Link from "next/link";
import { useState } from "react";
import { useCart } from "@/lib/cart/cart";
import { flyToCart } from "@/lib/cart/ui";
import { fill, t } from "@/lib/i18n";
import { isAvailable, listPrice, maxQuantity, unitPrice } from "@/lib/storefront/pricing";
import type { StoreProduct } from "@/lib/storefront/types";
import { shopHref } from "@/lib/storefront/shop-url";

/**
 * The round "+" (Menu theme): adds one item straight to the cart when it
 * has no options; items with options open their page to choose.
 */
export function QuickAdd({ slug, base, maxPieces, product, name, needsPage = false, className = "" }: { slug: string; base: string; maxPieces: number; product: StoreProduct; name: string; needsPage?: boolean; className?: string }) {
  const { add } = useCart(slug);
  const [done, setDone] = useState(false);
  if (!isAvailable(product)) return null;
  const round = `flex h-11 w-11 items-center justify-center rounded-full bg-sf-accent text-2xl font-bold leading-none text-sf-on-accent shadow-md ${className}`;

  // Options, a meal deal or a required choice: open the item to choose.
  if (product.optionTypes.length > 0 || needsPage) {
    return (
      <Link href={shopHref(base, `/p/${product.id}`)} aria-label={`${t.shop.chooseOptions}: ${name}`} className={round}>
        +
      </Link>
    );
  }
  return (
    <>
      <button
        type="button"
        aria-label={fill(t.shop.addNamed, { name })}
        className={round}
        onClick={(e) => {
          const ok = add(
            {
              productId: product.id,
              variantId: null,
              name: product.name,
              optionText: null,
              unitPrice: unitPrice(product, null),
              listPrice: listPrice(product, null),
              maxQuantity: maxQuantity(product, null, maxPieces),
              imageUrl: product.photos[0] ?? null,
            },
            1,
          );
          setDone(ok);
          if (ok) flyToCart((e.currentTarget.closest(".group") as HTMLElement | null) ?? e.currentTarget, product.photos[0] ?? null);
          window.setTimeout(() => setDone(false), 1600);
        }}
      >
        {done ? "✓" : "+"}
      </button>
      <span aria-live="polite" className="sr-only">{done ? fill(t.shop.addedNamed, { name }) : ""}</span>
    </>
  );
}
