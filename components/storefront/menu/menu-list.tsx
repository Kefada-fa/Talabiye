"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useCart } from "@/lib/cart/cart";
import { flyToCart, openCart } from "@/lib/cart/ui";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { matchesSearch } from "@/lib/i18n/search";
import { groupsFor, type StoreMenu } from "@/lib/restaurant/choices";
import { dishState } from "@/lib/restaurant/dish";
import { dietaryFilters, shortTime, type DishBadge } from "@/lib/restaurant/menu";
import { groupMenu } from "@/lib/restaurant/menu-groups";
import { isOnSale, listPrice, maxQuantity, priceRange, unitPrice } from "@/lib/storefront/pricing";
import type { StoreProduct } from "@/lib/storefront/types";
import { lbpAmount, productText, type Reader } from "@/lib/storefront/view";
import { DishBadges } from "../dish-badges";
import { ShopImage } from "../shop-image";
import { DishSheet } from "./dish-sheet";

const d = t.dish;

type Section = { id: string; label: string; items: StoreProduct[] };

/**
 * The Menu home's dish list (Menu theme + Restaurant mode): category tabs
 * that follow the scroll (a side column on computers), search, dietary
 * chips (only badges the shop uses), Today's specials (sale items + meal
 * deals), dish rows (badges, short description, price, round photo with
 * "+" and ×qty, "Sold out today" / "Available from"), the dish sheet, and
 * a floating "View order" bar.
 */
export function MenuList({
  slug,
  base,
  products,
  all,
  menu,
  reader,
  maxPieces,
  lbpRate,
  now,
  showDescription,
  shopName,
}: {
  slug: string;
  base: string;
  products: StoreProduct[]; // what customers see (hidden ones already left out)
  all: StoreProduct[]; // every active item (meal deal steps)
  menu: StoreMenu;
  reader: Reader;
  maxPieces: number;
  lbpRate: number | null;
  now: number;
  showDescription: boolean;
  shopName: string;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [diet, setDiet] = useState<DishBadge[]>([]);
  const [open, setOpen] = useState<StoreProduct | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const { items, add } = useCart(slug);

  const inCart = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.productId, (m.get(i.productId) ?? 0) + i.quantity);
    return m;
  }, [items]);

  // The Menu page's order: sort_order, then oldest first.
  const ordered = useMemo(() => [...products].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)), [products]);
  const chips = menu.settings.badgesOn ? dietaryFilters(ordered.filter((p) => p.kind === "item")) : [];

  const shown = useMemo(
    () =>
      ordered.filter((p) => {
        if (diet.length && (p.kind === "deal" || !diet.every((b) => p.dishBadges.includes(b)))) return false;
        if (!query.trim()) return true;
        return matchesSearch(query, productText(p, "name", reader), p.name, productText(p, "description", reader), ...p.categories);
      }),
    [ordered, diet, query, reader],
  );

  const sections: Section[] = useMemo(() => {
    const cats = menu.categories.map((name) => ({ id: name, name }));
    return groupMenu(shown, cats).map((g, i) => ({
      id: `menu-sec-${i}`,
      // Items without a category / meal deals: the customer's words, not the back office's.
      label: g.labelId ? g.label : g.items[0]?.kind === "deal" ? d.deals : d.more,
      items: g.items,
    }));
  }, [shown, menu.categories]);

  const specials = useMemo(
    () => (query.trim() || diet.length ? [] : ordered.filter((p) => (p.kind === "deal" || isOnSale(p)) && dishState(p, menu, all, now) !== "soldOut").slice(0, 10)),
    [ordered, query, diet, menu, all, now],
  );

  // ---- category tabs follow the scroll
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = sections.map((s) => document.getElementById(s.id)).filter((x): x is HTMLElement => !!x);
    if (els.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      { rootMargin: "-130px 0px -55% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [sections]);
  useEffect(() => {
    // Keep the active tab visible in the phone strip.
    const el = active ? strip.current?.querySelector<HTMLElement>(`[data-tab="${active}"]`) : null;
    const box = strip.current;
    if (!el || !box) return;
    const left = el.getBoundingClientRect().left - box.getBoundingClientRect().left;
    if (left < 0 || left + el.offsetWidth > box.clientWidth) box.scrollBy({ left: left - 16, behavior: "auto" });
  }, [active]);

  const jump = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    setActive(id);
  };

  // "+": straight into the order when nothing has to be chosen; otherwise the sheet.
  const quickAdd = (p: StoreProduct, from: HTMLElement) => {
    const needsSheet = p.kind === "deal" || p.optionTypes.length > 0 || groupsFor(p.id, menu).some((g) => g.required);
    if (needsSheet) {
      setOpen(p);
      return;
    }
    const ok = add(
      { productId: p.id, variantId: null, name: p.name, optionText: null, unitPrice: unitPrice(p, null), listPrice: listPrice(p, null), maxQuantity: maxQuantity(p, null, maxPieces), imageUrl: p.photos[0] ?? null },
      1,
    );
    if (ok) flyToCart(from, p.photos[0] ?? null);
  };

  const close = useCallback(() => setOpen(null), []);
  const tabClass = (on: boolean) =>
    `inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold ${on ? "bg-sf-text text-sf-bg" : "bg-sf-surface text-sf-text"}`;

  return (
    <div className="flex flex-col gap-5 md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-8">
      {/* ---------- categories: a sticky strip on phones, a side column on computers ---------- */}
      <nav aria-label={d.categories} className="sticky top-16 z-10 -mx-4 bg-sf-bg/95 px-4 py-2 backdrop-blur md:top-24 md:mx-0 md:self-start md:bg-transparent md:p-0 md:backdrop-blur-none">
        <div ref={strip} className="sf-scroller flex gap-2 overflow-x-auto md:flex-col md:overflow-visible">
          {sections.map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              data-tab={s.id}
              aria-current={active === s.id ? "true" : undefined}
              onClick={(e) => {
                e.preventDefault();
                jump(s.id);
              }}
              className={`${tabClass(active === s.id)} md:justify-between`}
            >
              {s.label}
              <span className="ms-2 hidden text-xs opacity-70 md:inline">{s.items.length}</span>
            </a>
          ))}
        </div>
      </nav>

      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="relative">
            <label htmlFor={searchId} className="sr-only">{t.shop.search}</label>
            <svg aria-hidden viewBox="0 0 24 24" className="pointer-events-none absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-sf-muted" fill="none" stroke="currentColor" strokeWidth={2}>
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" strokeLinecap="round" />
            </svg>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={fill(t.shop.searchPlaceholder, { shop: shopName })}
              className="min-h-12 w-full rounded-full border border-sf-border bg-sf-surface ps-12 pe-4 text-base text-sf-text placeholder:text-sf-muted focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30"
            />
          </div>
          {chips.length > 0 && (
            <div role="group" aria-label={d.dietary} className="flex flex-wrap gap-2">
              {chips.map((b) => {
                const on = diet.includes(b);
                return (
                  <button key={b} type="button" aria-pressed={on} onClick={() => setDiet(on ? diet.filter((x) => x !== b) : [...diet, b])} className={tabClass(on)}>
                    {d.badges[b]}
                  </button>
                );
              })}
              {diet.length > 0 && (
                <button type="button" onClick={() => setDiet([])} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline underline-offset-4">
                  {d.clearDietary}
                </button>
              )}
            </div>
          )}
        </div>

        {/* ---------- Today's specials ---------- */}
        {specials.length > 0 && (
          <section aria-labelledby="menu-specials" className="flex flex-col gap-3">
            <h3 id="menu-specials" className="font-sf-heading text-2xl font-semibold">{d.specials}</h3>
            <ul className="sf-scroller -mx-4 flex scroll-px-4 gap-3 overflow-x-auto px-4 pb-1">
              {specials.map((p) => {
                const name = productText(p, "name", reader);
                return (
                  <li key={p.id} className="w-40 shrink-0">
                    <button type="button" onClick={() => setOpen(p)} className="flex w-full flex-col overflow-hidden rounded-2xl border border-sf-border bg-sf-surface text-start">
                      <span className="relative block">
                        <ShopImage src={p.photos[0] ?? null} focus={p.photoFocus[0]} alt="" sizes="160px" className="aspect-square w-full" />
                        <span className="absolute start-2 top-2 rounded-full bg-sf-accent px-2 py-0.5 text-[11px] font-bold text-sf-on-accent">
                          {p.kind === "deal" ? d.deal : t.product.sale}
                        </span>
                      </span>
                      <span className="flex flex-col gap-0.5 p-2">
                        <span className="line-clamp-2 text-sm font-semibold leading-snug">{name}</span>
                        <PriceLine p={p} lbpRate={lbpRate} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* ---------- the menu ---------- */}
        {sections.length === 0 ? (
          <p className="py-12 text-center text-sf-muted">{d.noDishes}</p>
        ) : (
          sections.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="flex scroll-mt-32 flex-col md:scroll-mt-24">
              <h3 id={`${s.id}-h`} className="font-sf-heading text-2xl font-semibold">{s.label}</h3>
              <ul className="grid divide-y divide-sf-border lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
                {s.items.map((p) => (
                  <DishRow
                    key={p.id}
                    p={p}
                    name={productText(p, "name", reader)}
                    description={showDescription ? productText(p, "description", reader) : ""}
                    state={dishState(p, menu, all, now)}
                    badges={menu.settings.badgesOn}
                    qty={inCart.get(p.id) ?? 0}
                    lbpRate={lbpRate}
                    onOpen={() => setOpen(p)}
                    onPlus={(el) => quickAdd(p, el)}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <ViewOrderBar slug={slug} />
      {open && (
        <DishSheet slug={slug} base={base} product={open} all={all} menu={menu} reader={reader} maxPieces={maxPieces} now={now} showDescription={showDescription} onClose={close} />
      )}
    </div>
  );
}

function PriceLine({ p, lbpRate }: { p: StoreProduct; lbpRate: number | null }) {
  const r = priceRange(p);
  const sale = isOnSale(p) && p.variants.every((v) => v.priceOverride === null);
  const text = r.min === r.max ? formatPrice(r.min) : fill(t.product.from, { price: formatPrice(r.min) });
  const lbp = lbpAmount(r.min, lbpRate);
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className={`${lbp ? "sf-cur-usd " : ""}font-semibold ${sale ? "text-sf-accent-text" : ""}`}>{text}</span>
      {lbp && <span className="sf-cur-lbp font-semibold">{fill(t.shop.lbp, { amount: lbp })}</span>}
      {sale && <s className="text-xs text-sf-muted">{formatPrice(p.price)}</s>}
    </span>
  );
}

function DishRow({
  p,
  name,
  description,
  state,
  badges,
  qty,
  lbpRate,
  onOpen,
  onPlus,
}: {
  p: StoreProduct;
  name: string;
  description: string;
  state: ReturnType<typeof dishState>;
  badges: boolean;
  qty: number;
  lbpRate: number | null;
  onOpen: () => void;
  onPlus: (from: HTMLElement) => void;
}) {
  const out = state === "soldOut";
  return (
    <li className="flex gap-3 py-4">
      <button type="button" onClick={onOpen} aria-label={fill(d.openDish, { name })} className="flex min-w-0 flex-1 flex-col items-start gap-1.5 text-start">
        <span className={`font-semibold leading-snug [overflow-wrap:anywhere] ${out ? "text-sf-muted" : ""}`}>{name}</span>
        {badges && <DishBadges product={p} size="sm" />}
        {description && <span className="line-clamp-2 text-sm text-sf-muted">{description}</span>}
        <PriceLine p={p} lbpRate={lbpRate} />
        {state === "later" && p.avail && <span className="text-xs font-semibold text-sf-accent-text">{fill(d.availableFrom, { time: shortTime(p.avail.from) })}</span>}
      </button>
      <div className="relative h-24 w-24 shrink-0">
        <button type="button" tabIndex={-1} aria-hidden onClick={onOpen} className="block h-24 w-24 overflow-hidden rounded-full bg-sf-surface">
          <ShopImage src={p.photos[0] ?? null} focus={p.photoFocus[0]} alt="" sizes="96px" className="h-full w-full" />
        </button>
        {out && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-black/60 p-2 text-center text-[11px] font-bold leading-tight text-white">
            {d.soldOutToday}
          </span>
        )}
        {state === "ok" && (
          <button
            type="button"
            aria-label={fill(d.addNamed, { name })}
            onClick={(e) => onPlus(e.currentTarget)}
            className="absolute -bottom-1 end-0 flex h-11 w-11 items-center justify-center rounded-full bg-sf-accent text-2xl font-bold leading-none text-sf-on-accent shadow-md"
          >
            +
          </button>
        )}
        {qty > 0 && (
          <span className="absolute -top-1 end-0 rounded-full bg-sf-text px-2 py-0.5 text-xs font-bold text-sf-bg" aria-label={fill(d.inOrder, { n: qty })}>
            ×{qty}
          </span>
        )}
      </div>
    </li>
  );
}

/** "View order · 3 items · $24.50" at the bottom while the order has items. */
function ViewOrderBar({ slug }: { slug: string }) {
  const { count, subtotal, hydrated } = useCart(slug);
  const show = hydrated && count > 0;
  useEffect(() => {
    // Lifts the floating WhatsApp button above the bar.
    document.documentElement.style.setProperty("--sf-bar", show ? "84px" : "0px");
    return () => {
      document.documentElement.style.removeProperty("--sf-bar");
    };
  }, [show]);
  if (!show) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 px-4 pb-3" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}>
      <button
        type="button"
        onClick={openCart}
        className="mx-auto flex min-h-14 w-full max-w-xl items-center justify-between gap-3 rounded-full bg-sf-accent px-6 text-sf-on-accent shadow-xl"
      >
        <span className="text-base font-bold">{d.viewOrder}</span>
        <span className="text-sm font-semibold tabular-nums">{count === 1 ? fill(d.viewOrderOne, { total: formatPrice(subtotal) }) : fill(d.viewOrderCount, { count, total: formatPrice(subtotal) })}</span>
      </button>
    </div>
  );
}
