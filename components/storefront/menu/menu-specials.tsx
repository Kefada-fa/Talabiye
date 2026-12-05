"use client";

import { t } from "@/lib/i18n";
import type { StoreProduct } from "@/lib/storefront/types";
import { productText, type Reader } from "@/lib/storefront/view";
import { shopHref } from "@/lib/storefront/shop-url";
import { ShopImage } from "../shop-image";
import { OPEN_DISH, PriceLine } from "./menu-list";

const d = t.dish;

/**
 * "Today's specials" (a page section, Menu theme + Restaurant mode): items
 * on sale + meal deals in a swipe row. A tap opens the dish in the menu's
 * sheet; without the menu on the page it is a normal link to the item.
 */
export function MenuSpecials({
  title,
  items,
  base,
  reader,
  lbpRate,
}: {
  title: string;
  items: StoreProduct[];
  base: string;
  reader: Reader;
  lbpRate: number | null;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-3 px-4">
      <h2 className="font-sf-heading text-2xl font-semibold md:text-3xl">{title}</h2>
      <ul className="sf-scroller -mx-4 flex scroll-px-4 gap-3 overflow-x-auto px-4 pb-1">
        {items.map((p) => (
          <li key={p.id} className="w-40 shrink-0 md:w-48">
            <a
              href={shopHref(base, `/p/${p.id}`)}
              onClick={(e) => {
                const ask = new CustomEvent(OPEN_DISH, { detail: p.id, cancelable: true });
                window.dispatchEvent(ask);
                if (ask.defaultPrevented) e.preventDefault(); // the menu opened its sheet
              }}
              className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-sf-border bg-sf-surface text-start"
            >
              <span className="relative block">
                <ShopImage src={p.photos[0] ?? null} focus={p.photoFocus[0]} alt="" sizes="192px" className="aspect-square w-full" />
                <span className="absolute start-2 top-2 rounded-full bg-sf-accent px-2 py-0.5 text-[11px] font-bold text-sf-on-accent">
                  {p.kind === "deal" ? d.deal : t.product.sale}
                </span>
              </span>
              <span className="flex flex-col gap-0.5 p-2">
                <span className="line-clamp-2 text-sm font-semibold leading-snug">{productText(p, "name", reader)}</span>
                <PriceLine p={p} lbpRate={lbpRate} />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
