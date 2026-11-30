"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useCart } from "@/lib/cart/cart";
import { CART_BUMP, openCart } from "@/lib/cart/ui";
import { fill, t } from "@/lib/i18n";
import { shopHref } from "@/lib/storefront/shop-url";

/**
 * Cart button in the shop header: opens the cart DRAWER (a real link to
 * the cart page underneath, for direct links / no JavaScript). It's the
 * target of the "fly to cart" photo and bounces when an item lands.
 */
export function CartLink({ slug, base }: { slug: string; base: string }) {
  const { count, hydrated } = useCart(slug);
  const shown = hydrated ? count : 0;
  const [bump, setBump] = useState(0);
  useEffect(() => {
    const on = () => setBump((n) => n + 1);
    window.addEventListener(CART_BUMP, on);
    return () => window.removeEventListener(CART_BUMP, on);
  }, []);

  return (
    <Link
      href={shopHref(base, "/cart")}
      data-cart-target
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openCart();
      }}
      className="relative flex min-h-11 items-center gap-2 rounded-full border border-sf-border bg-sf-surface px-4 text-sm font-semibold text-sf-text hover:border-sf-text"
      aria-label={`${t.cart.open} (${fill(t.cart.itemsCount, { count: shown })})`}
      aria-haspopup="dialog"
    >
      <svg key={bump} viewBox="0 0 24 24" className={`h-5 w-5 ${bump ? "sf-bounce" : ""}`} fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
        <path d="M6 8h12l-1 12H7L6 8Z" strokeLinejoin="round" />
        <path d="M9 8V6a3 3 0 0 1 6 0v2" strokeLinecap="round" />
      </svg>
      <span className="hidden sm:inline">{t.cart.open}</span>
      {shown > 0 && (
        <span key={`n${bump}`} className={`min-w-5 rounded-full bg-sf-accent px-1.5 text-center text-xs font-bold leading-5 text-sf-on-accent ${bump ? "sf-bounce" : ""}`}>
          {shown}
        </span>
      )}
    </Link>
  );
}
