"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { keyOf, useCart } from "@/lib/cart/cart";
import { flyToCart } from "@/lib/cart/ui";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { choicesTotal, hasChoices, NO_CHOICES, type LineChoices, type StoreMenu } from "@/lib/restaurant/choices";
import { availLabel, dishData } from "@/lib/restaurant/dish-view";
import { findVariant, inStock, listPrice, maxQuantity, optionText, unitPrice } from "@/lib/storefront/pricing";
import type { StoreProduct } from "@/lib/storefront/types";
import { productText, type Reader } from "@/lib/storefront/view";
import { choiceLines, DishChoices, missingChoice } from "../dish-choices";
import { DishBadges } from "../dish-badges";
import { GoesWith } from "../goes-with";
import { QuantityPicker } from "../quantity-picker";
import { ShopImage } from "../shop-image";

const d = t.dish;

/**
 * A dish in a sheet (Menu home): photo, badges, description, options,
 * add-ons / leave out / note / meal deal steps, Goes well with, quantity,
 * "Add to order $total" (off with a short reason until everything needed is
 * chosen). Bottom sheet on phones, a centred window on computers. Esc, the
 * ✕ or a tap outside closes it; focus stays inside and goes back after.
 */
export function DishSheet({
  slug,
  base,
  product,
  all,
  menu,
  reader,
  maxPieces,
  now,
  showDescription,
  onClose,
  reward = null,
}: {
  slug: string;
  base: string;
  product: StoreProduct;
  all: StoreProduct[];
  menu: StoreMenu;
  reader: Reader;
  maxPieces: number;
  now: number;
  showDescription: boolean;
  onClose: () => void;
  /** Checkout "Add free <item>" (a free item reward): one piece, picks only, then the reward is chosen. */
  reward?: { variantId: string | null; onAdded: (lineKey: string) => void } | null;
}) {
  const { add } = useCart(slug);
  const dish = useMemo(() => dishData(product, all, menu, reader, now, maxPieces)!, [product, all, menu, reader, now, maxPieces]);
  const name = productText(product, "name", reader);
  const description = showDescription ? productText(product, "description", reader) : "";
  const types = product.optionTypes;
  const [chosen, setChosen] = useState<Record<string, string | undefined>>(() => {
    // A reward for one option (e.g. Size: M) starts on it.
    const v = reward?.variantId ? product.variants.find((x) => x.id === reward.variantId) : null;
    if (v) return Object.fromEntries(types.map((tp) => [tp.id, (tp.position === 1 ? v.value1Id : v.value2Id) ?? undefined]));
    return Object.fromEntries(types.filter((tp) => tp.values.length === 1).map((tp) => [tp.id, tp.values[0].id]));
  });
  const [picks, setPicks] = useState<LineChoices>(NO_CHOICES);
  const [qty, setQty] = useState(1);
  const panel = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // Open: remember who opened it, lock the page behind, Esc closes, Tab stays inside.
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key !== "Tab" || !panel.current) return;
      const list = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), textarea, select, [tabindex]:not([tabindex='-1'])")];
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const back = opener.current;
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener("keydown", onKey);
      back?.focus?.();
    };
  }, [onClose]);

  const variant = types.length > 0 ? findVariant(product, chosen) : null;
  const missingOption = types.find((tp) => !chosen[tp.id]);
  const max = maxQuantity(product, variant, maxPieces);
  const comboOut = types.length > 0 && !missingOption && (!variant || !inStock(variant.stock));
  const extra = choicesTotal(dish.groups, dish.steps, picks);
  const unit = Math.round((unitPrice(product, variant) + extra) * 100) / 100;
  const list = Math.round((listPrice(product, variant) + extra) * 100) / 100;
  const needs = missingOption ? fill(d.needGroup, { name: missingOption.name }) : missingChoice(dish.groups, dish.steps, picks, dish.dealItems, reader, now);
  const state = dish.state;
  const canAdd = state === "ok" && !needs && !comboOut && max > 0;
  const n = reward ? 1 : Math.min(qty, Math.max(1, max));

  function addToOrder() {
    if (!canAdd) return;
    const item = {
        productId: product.id,
        variantId: variant?.id ?? null,
        name: product.name,
        optionText: optionText(product, variant),
        unitPrice: unit,
        listPrice: list,
        maxQuantity: max,
        imageUrl: product.photos[0] ?? null,
        ...(hasChoices(picks) ? { choices: picks, choiceLines: choiceLines(dish.groups, dish.steps, product.leaveOut, picks, dish.dealItems, reader) } : {}),
    };
    const ok = add(item, n);
    if (ok) {
      if (reward) reward.onAdded(keyOf(item));
      else flyToCart(photo.current, product.photos[0] ?? null);
      onClose();
    }
  }

  const freeLabel = extra > 0 ? fill(t.loyalty.checkout.addFreeExtra, { item: name, price: formatPrice(extra) }) : fill(t.loyalty.checkout.addFree, { item: name });
  const label = reward && canAdd ? freeLabel : state === "soldOut" ? d.soldOutToday : state === "later" ? availLabel(product.avail, now) : needs ? needs : comboOut ? t.product.combinationSoldOut : fill(product.kind === "deal" ? d.addMeal : d.addToOrder, { price: formatPrice(Math.round(unit * n * 100) / 100) });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center" role="presentation">
      <button type="button" aria-label={d.close} tabIndex={-1} onClick={onClose} className="sf-fade absolute inset-0 h-full w-full cursor-default bg-black/50" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dish-sheet-title"
        className="sf-sheet relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-sf-bg text-sf-text shadow-2xl md:max-h-[85vh] md:max-w-xl md:rounded-3xl"
      >
        <div className="flex-1 overflow-y-auto overscroll-contain">
          <div ref={photo} className="relative">
            {product.photos[0] ? (
              <ShopImage src={product.photos[0]} focus={product.photoFocus[0]} alt={name} sizes="(min-width: 768px) 576px, 100vw" className="aspect-[16/10] w-full" />
            ) : (
              <div className="h-14" />
            )}
            <button
              type="button"
              data-autofocus
              onClick={onClose}
              aria-label={d.close}
              className="absolute end-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-sf-surface/95 text-2xl shadow"
            >
              ×
            </button>
          </div>
          <div className="flex flex-col gap-4 p-4 pb-6">
            <div className="flex flex-col gap-2">
              <h2 id="dish-sheet-title" className="font-sf-heading text-2xl font-semibold leading-tight [overflow-wrap:anywhere]">{name}</h2>
              <p className="text-lg font-bold">
                {formatPrice(unitPrice(product, variant))}
                {listPrice(product, variant) > unitPrice(product, variant) && <s className="ms-2 text-base font-normal text-sf-muted">{formatPrice(listPrice(product, variant))}</s>}
              </p>
              {dish.badges && <DishBadges product={product} facts />}
              {description && <p className="whitespace-pre-line leading-relaxed text-sf-muted">{description}</p>}
            </div>

            {types.map((type) => (
              <fieldset key={type.id} className="flex flex-col gap-2">
                <legend className="mb-1 flex w-full flex-wrap items-center gap-2">
                  <span className="text-base font-semibold">{type.name}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${chosen[type.id] ? "bg-sf-surface text-sf-muted" : "bg-sf-accent text-sf-on-accent"}`}>{d.required}</span>
                </legend>
                <div className="flex flex-wrap gap-2">
                  {type.values.map((v) => {
                    const on = chosen[type.id] === v.id;
                    const gone = !product.variants.some((x) => (type.position === 1 ? x.value1Id : x.value2Id) === v.id && inStock(x.stock));
                    const priceOf = product.variants.find((x) => (type.position === 1 ? x.value1Id : x.value2Id) === v.id)?.priceOverride;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        aria-pressed={on}
                        disabled={gone}
                        onClick={() => setChosen({ ...chosen, [type.id]: v.id })}
                        className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${on ? "border-sf-accent bg-sf-accent text-sf-on-accent" : "border-sf-border bg-sf-surface"} ${gone ? "cursor-not-allowed line-through opacity-50" : ""}`}
                      >
                        {v.value}
                        {types.length === 1 && priceOf !== null && priceOf !== undefined && <span className="font-normal opacity-80">{formatPrice(priceOf)}</span>}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}

            {state !== "soldOut" && (
              <DishChoices
                idBase={`sheet-${product.id}`}
                groups={dish.groups}
                steps={dish.steps}
                dealItems={dish.dealItems}
                leaveOut={product.leaveOut}
                kitchenNoteOn={product.kitchenNoteOn}
                reader={reader}
                value={picks}
                onChange={setPicks}
                now={now}
              />
            )}

            {!reward && dish.goesWith.length > 0 && <GoesWith slug={slug} base={base} items={dish.goesWith} />}
          </div>
        </div>

        <div className="flex items-center gap-3 border-t border-sf-border bg-sf-bg px-4 py-3" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}>
          {state === "ok" && !reward && <QuantityPicker tone="theme" size="sm" value={n} max={Math.max(1, max)} onChange={setQty} />}
          <button
            type="button"
            onClick={addToOrder}
            disabled={!canAdd}
            className="min-h-12 flex-1 rounded-full bg-sf-accent px-4 text-base font-semibold text-sf-on-accent disabled:opacity-50"
          >
            {label}
          </button>
        </div>
      </div>
    </div>
  );
}
