"use client";

import Link from "next/link";
import { useState } from "react";
import { useCart } from "@/lib/cart/cart";
import { askOpenDish, closeCart, flyToCart } from "@/lib/cart/ui";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { shopHref } from "@/lib/storefront/shop-url";
import type { PhotoFocus } from "@/components/photo/focused-photo";
import { ShopImage } from "./shop-image";

/** An item to suggest. `quick` = no options and no required choices: one tap adds it. */
export type GoesWithItem = {
  id: string;
  name: string;
  photo: string | null;
  focus?: PhotoFocus;
  unitPrice: number;
  listPrice: number;
  maxQuantity: number;
  quick: boolean;
};

/** "Goes well with" (item page) / "Complete your meal" (cart): a swipe row of small cards. */
export function GoesWith({ slug, base, items, title = t.dish.goesWith }: { slug: string; base: string; items: GoesWithItem[]; title?: string }) {
  const { add } = useCart(slug);
  // On the Menu home the dish opens in its sheet (choose the sauce there); elsewhere = the item page.
  const sheet = (id: string) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    if (askOpenDish(id)) {
      e.preventDefault();
      closeCart();
    }
  };
  const [done, setDone] = useState<string | null>(null);
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <h2 className="font-sf-heading text-lg font-semibold">{title}</h2>
      <ul className="sf-scroller -mx-4 flex scroll-px-4 gap-3 overflow-x-auto px-4 pb-1">
        {items.map((it) => (
          <li key={it.id} className="flex w-36 shrink-0 flex-col overflow-hidden rounded-2xl border border-sf-border bg-sf-surface">
            <Link href={shopHref(base, `/p/${it.id}`)} onClick={sheet(it.id)} className="block">
              <ShopImage src={it.photo} focus={it.focus} alt="" sizes="144px" className="aspect-square w-full" />
            </Link>
            <div className="flex flex-1 flex-col gap-1 p-2">
              <Link href={shopHref(base, `/p/${it.id}`)} onClick={sheet(it.id)} className="line-clamp-2 text-sm font-semibold leading-snug [overflow-wrap:anywhere]">
                {it.name}
              </Link>
              <div className="mt-auto flex items-center justify-between gap-1">
                <span className="text-sm tabular-nums">{formatPrice(it.unitPrice)}</span>
                {it.quick ? (
                  <button
                    type="button"
                    aria-label={fill(t.dish.addNamed, { name: it.name })}
                    onClick={(e) => {
                      const ok = add(
                        { productId: it.id, variantId: null, name: it.name, optionText: null, unitPrice: it.unitPrice, listPrice: it.listPrice, maxQuantity: it.maxQuantity, imageUrl: it.photo },
                        1,
                      );
                      if (ok) {
                        setDone(it.id);
                        flyToCart(e.currentTarget, it.photo);
                        window.setTimeout(() => setDone((x) => (x === it.id ? null : x)), 1600);
                      }
                    }}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sf-accent text-xl font-bold text-sf-on-accent"
                  >
                    {done === it.id ? "✓" : "+"}
                  </button>
                ) : (
                  <Link
                    href={shopHref(base, `/p/${it.id}`)}
                    onClick={sheet(it.id)}
                    aria-label={fill(t.dish.chooseOptions, { name: it.name })}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-sf-border text-xl font-bold"
                  >
                    +
                  </Link>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <span aria-live="polite" className="sr-only">
        {done ? fill(t.dish.addedNamed, { name: items.find((x) => x.id === done)?.name ?? "" }) : ""}
      </span>
    </section>
  );
}
