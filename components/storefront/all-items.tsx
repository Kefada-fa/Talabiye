"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useState } from "react";
import { fill, t } from "@/lib/i18n";
import { matchesSearch } from "@/lib/i18n/search";
import { priceRange } from "@/lib/storefront/pricing";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreProduct } from "@/lib/storefront/types";
import { productText, type Reader } from "@/lib/storefront/view";
import { ProductCard, type CardData } from "./kit";

type Filter = { kind: "all" } | { kind: "collection"; name: string } | { kind: "category"; name: string };

/**
 * All the shop's items with search (Arabic + Latin, accents ignored),
 * filters from the shop's OWN collections and categories, and sort.
 * Tiles / chips elsewhere on the page link here (?collection= / ?category=).
 * Menu theme: sticky category tabs + the items grouped by collection.
 */
export function AllItems({
  products,
  cards,
  theme,
  reader,
  shopName,
}: {
  products: StoreProduct[];
  cards: Record<string, CardData>;
  theme: ThemeId;
  reader: Reader;
  shopName: string;
}) {
  const skin = SKINS[theme];
  const params = useSearchParams();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"new" | "low" | "high">("new");
  const [filter, setFilter] = useState<Filter>({ kind: "all" });

  // A tile / chip link (?collection=Boys) chooses the filter.
  useEffect(() => {
    const c = params.get("collection");
    const cat = params.get("category");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the address bar
    setFilter(c ? { kind: "collection", name: c } : cat ? { kind: "category", name: cat } : { kind: "all" });
  }, [params]);

  const collections = useMemo(() => [...new Set(products.map((p) => p.collection).filter((c): c is string => !!c))], [products]);
  const categories = useMemo(() => [...new Set(products.flatMap((p) => p.categories))], [products]);

  const shown = useMemo(() => {
    const list = products.filter((p) => {
      if (filter.kind === "collection" && p.collection !== filter.name) return false;
      if (filter.kind === "category" && !p.categories.includes(filter.name)) return false;
      if (!query.trim()) return true;
      const opts = p.optionTypes.flatMap((o) => o.values.map((v) => v.value));
      return matchesSearch(query, productText(p, "name", reader), p.name, p.brand, p.code, p.collection, ...p.categories, ...opts);
    });
    if (sort === "low") list.sort((a, b) => priceRange(a).min - priceRange(b).min);
    if (sort === "high") list.sort((a, b) => priceRange(b).min - priceRange(a).min);
    return list;
  }, [products, filter, query, sort, reader]);

  const chip = (on: boolean) => `${on ? skin.chipOn : skin.chip} shrink-0`;
  const grid = (list: StoreProduct[]) => (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {list.map((p, i) => (
        <li key={p.id}>
          <ProductCard product={p} data={cards[p.id]} preload={i < 2 && theme === "menu"} />
        </li>
      ))}
    </ul>
  );

  // ---- Menu: sticky tabs + one block per collection
  if (theme === "menu" && collections.length > 0 && !query.trim()) {
    const groups = [...collections.map((c) => ({ id: `menu-${c}`, name: c, items: products.filter((p) => p.collection === c) }))];
    const other = products.filter((p) => !p.collection);
    if (other.length) groups.push({ id: "menu-other", name: t.shop.all, items: other });
    return (
      <div className="flex flex-col gap-6">
        <div className="sticky top-16 z-10 -mx-4 border-b border-sf-border bg-sf-bg/95 px-4 py-2 backdrop-blur">
          <nav aria-label={t.shop.menuJump} className="sf-scroller flex gap-2 overflow-x-auto">
            {groups.map((g) => (
              <a key={g.id} href={`#${encodeURIComponent(g.id)}`} className={chip(false)}>
                {g.name}
              </a>
            ))}
          </nav>
        </div>
        <SearchBox id={searchId} value={query} onChange={setQuery} shopName={shopName} />
        {groups.map((g) => (
          <section key={g.id} id={g.id} className="flex scroll-mt-32 flex-col gap-4">
            <h3 className={`${skin.heading} text-2xl`}>{g.name}</h3>
            {grid(g.items)}
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="md:flex-1">
          <SearchBox id={searchId} value={query} onChange={setQuery} shopName={shopName} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-sf-muted">{t.shop.sortLabel}</span>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            className="min-h-11 rounded-full border border-sf-border bg-sf-surface px-3 text-sm text-sf-text"
          >
            <option value="new">{t.shop.sortNew}</option>
            <option value="low">{t.shop.sortLow}</option>
            <option value="high">{t.shop.sortHigh}</option>
          </select>
        </label>
      </div>
      {(collections.length > 0 || categories.length > 0) && (
        <div className="sf-scroller -mx-4 scroll-px-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label={t.shop.allItems}>
          <button type="button" aria-pressed={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })} className={chip(filter.kind === "all")}>
            {t.shop.all}
          </button>
          {collections.map((c) => {
            const on = filter.kind === "collection" && filter.name === c;
            return (
              <button key={`c-${c}`} type="button" aria-pressed={on} onClick={() => setFilter(on ? { kind: "all" } : { kind: "collection", name: c })} className={chip(on)}>
                {c}
              </button>
            );
          })}
          {categories.map((c) => {
            const on = filter.kind === "category" && filter.name === c;
            return (
              <button key={`k-${c}`} type="button" aria-pressed={on} onClick={() => setFilter(on ? { kind: "all" } : { kind: "category", name: c })} className={chip(on)}>
                {c}
              </button>
            );
          })}
        </div>
      )}
      <p className="text-sm text-sf-muted" aria-live="polite">{fill(t.shop.itemsCount, { count: shown.length })}</p>
      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-sf-muted">{t.shop.noMatch}</p>
          <button type="button" className={skin.ghost} onClick={() => { setQuery(""); setFilter({ kind: "all" }); }}>
            {t.shop.clearFilters}
          </button>
        </div>
      ) : (
        grid(shown)
      )}
    </div>
  );
}

function SearchBox({ id, value, onChange, shopName }: { id: string; value: string; onChange: (v: string) => void; shopName: string }) {
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">{t.shop.search}</label>
      <svg aria-hidden viewBox="0 0 24 24" className="pointer-events-none absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-sf-muted" fill="none" stroke="currentColor" strokeWidth={2}>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" strokeLinecap="round" />
      </svg>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={fill(t.shop.searchPlaceholder, { shop: shopName })}
        className="min-h-12 w-full rounded-full border border-sf-border bg-sf-surface ps-12 pe-4 text-base text-sf-text placeholder:text-sf-muted focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30"
      />
    </div>
  );
}
