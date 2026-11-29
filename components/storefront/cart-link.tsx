"use client";

import Link from "next/link";
import { useCart } from "@/lib/cart/cart";
import { fill, t } from "@/lib/i18n";

/** Cart button with item count, shown in the shop header (theme colours). */
export function CartLink({ slug }: { slug: string }) {
  const { count, hydrated } = useCart(slug);
  const shown = hydrated ? count : 0;

  return (
    <Link
      href={`/${slug}/cart`}
      className="relative flex min-h-11 items-center gap-2 rounded-full border border-sf-border bg-sf-surface px-4 text-sm font-semibold text-sf-text hover:border-sf-text"
      aria-label={`${t.cart.open} (${fill(t.cart.itemsCount, { count: shown })})`}
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
        <path d="M6 8h12l-1 12H7L6 8Z" strokeLinejoin="round" />
        <path d="M9 8V6a3 3 0 0 1 6 0v2" strokeLinecap="round" />
      </svg>
      <span className="hidden sm:inline">{t.cart.open}</span>
      {shown > 0 && (
        <span className="min-w-5 rounded-full bg-sf-accent px-1.5 text-center text-xs font-bold leading-5 text-sf-on-accent">
          {shown}
        </span>
      )}
    </Link>
  );
}
