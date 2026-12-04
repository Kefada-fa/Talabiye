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
import { filterChoices, filterKey, passes, type FilterDef, type FilterState } from "@/lib/storefront/filters";
import { isOnSale } from "@/lib/storefront/pricing";
import { pageSlice } from "@/lib/storefront/paging";
import { ProductCard, type CardData } from "./kit";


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
  filters,
  perLoad = 24,
}: {
  products: StoreProduct[];
  cards: Record<string, CardData>;
  theme: ThemeId;
  reader: Reader;
  shopName: string;
  filters: FilterDef[]; // the owner's filters, in order (Settings → Filters)
  perLoad?: number; // items per "Load more" (the All items section: 12 / 24 / 48)
}) {
  const skin = SKINS[theme];
  const params = useSearchParams();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"new" | "low" | "high">("new");
  const [state, setState] = useState<FilterState>({});
  const [show, setShow] = useState<"new" | "sale" | null>(null); // "New in" / "Sale" circles

  // Links from tiles / chips / circles (?collection=Boys, ?category=…, ?show=new) choose the filters.
  useEffect(() => {
    const c = params.get("collection");
    const cat = params.get("category");
    const sh = params.get("show");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the address bar
    setState({ ...(c ? { collection: c } : {}), ...(cat ? { category: cat } : {}) });
    setShow(sh === "new" || sh === "sale" ? sh : null);
  }, [params]);

  const collections = useMemo(() => [...new Set(products.map((p) => p.collection).filter((c): c is string => !!c))], [products]);
  // Only the owner's filters that have data; a link may also choose a
  // collection / category even when that filter isn't shown.
  const shownFilters = useMemo(() => filters.map((fd) => ({ def: fd, choices: filterChoices(fd, products) })).filter((x) => x.choices.length > 0), [filters, products]);
  const active = useMemo(() => {
    const extra: FilterDef[] = [];
    if (state.collection && !filters.some((x) => x.kind === "collection")) extra.push({ kind: "collection" });
    if (state.category && !filters.some((x) => x.kind === "category")) extra.push({ kind: "category" });
    return [...filters, ...extra];
  }, [filters, state]);
  const anyOn = Object.values(state).some(Boolean) || show !== null;

  const shown = useMemo(() => {
    const list = products.filter((p) => {
      if (!passes(p, active, state)) return false;
      if (show === "new" && !p.isNew) return false;
      if (show === "sale" && !isOnSale(p)) return false;
      if (!query.trim()) return true;
      const opts = p.optionTypes.flatMap((o) => o.values.map((v) => v.value));
      return matchesSearch(query, productText(p, "name", reader), p.name, p.brand, p.code, p.collection, ...p.categories, ...opts);
    });
    if (sort === "low") list.sort((a, b) => priceRange(a).min - priceRange(b).min);
    if (sort === "high") list.sort((a, b) => priceRange(b).min - priceRange(a).min);
    return list;
  }, [products, active, state, show, query, sort, reader]);

  // Load more: a new search / filter / sort starts again at one batch.
  const listKey = JSON.stringify([query, sort, state, show]);
  const [loads, setLoads] = useState({ key: listKey, n: 1 });
  const page = pageSlice(shown, perLoad, loads.key === listKey ? loads.n : 1);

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
  if (theme === "menu" && collections.length > 0 && !query.trim() && !anyOn) {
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
      {(shownFilters.length > 0 || show) && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t.shop.filters}>
          {show && (
            <button type="button" aria-pressed onClick={() => setShow(null)} className={chip(true)}>
              {show === "new" ? t.shop.newIn : t.shop.onSale} <span aria-hidden className="ms-1">×</span>
            </button>
          )}
          {shownFilters.map(({ def, choices }) => {
            const key = filterKey(def);
            const label = def.kind === "option" ? def.name : t.shop.filterLabels[def.kind];
            if (def.kind === "in_stock" || def.kind === "on_sale") {
              const on = state[key] === "yes";
              return (
                <button key={key} type="button" aria-pressed={on} onClick={() => setState({ ...state, [key]: on ? "" : "yes" })} className={chip(on)}>
                  {label}
                </button>
              );
            }
            const on = !!state[key];
            return (
              <label key={key} className={`${chip(on)} relative gap-1 pe-8`}>
                <span className="sr-only">{label}</span>
                <select
                  value={state[key] ?? ""}
                  onChange={(e) => setState({ ...state, [key]: e.target.value })}
                  className="max-w-48 cursor-pointer appearance-none truncate bg-transparent pe-1 text-inherit outline-none"
                >
                  <option value="">{label}: {t.shop.filterAll}</option>
                  {choices.map((c) => (
                    <option key={c} value={c}>
                      {label}: {def.kind === "price" ? t.shop.priceBands[c as keyof typeof t.shop.priceBands] : c}
                    </option>
                  ))}
                </select>
                <span aria-hidden className="pointer-events-none absolute end-3 text-xs">▾</span>
              </label>
            );
          })}
          {anyOn && (
            <button type="button" onClick={() => { setState({}); setShow(null); }} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline underline-offset-4">
              {t.shop.clearFilters}
            </button>
          )}
        </div>
      )}
      <p className="text-sm text-sf-muted" aria-live="polite">
        {page.shown < page.total ? fill(t.shop.showingOf, { shown: page.shown, total: page.total }) : fill(t.shop.itemsCount, { count: shown.length })}
      </p>
      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-sf-muted">{t.shop.noMatch}</p>
          <button type="button" className={skin.ghost} onClick={() => { setQuery(""); setState({}); setShow(null); }}>
            {t.shop.clearFilters}
          </button>
        </div>
      ) : (
        <>
          {grid(page.items)}
          {page.more > 0 && (
            <button
              type="button"
              onClick={() => setLoads({ key: listKey, n: (loads.key === listKey ? loads.n : 1) + 1 })}
              className={`${skin.ghost} mx-auto min-h-12 px-8`}
            >
              {fill(t.shop.loadMore, { count: page.more })}
            </button>
          )}
        </>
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
