"use client";

import { useEffect, useRef, useState } from "react";
import { formatPrice, sumMoney } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { choicesTotal, hasChoices, lineKey, NO_CHOICES, type LineChoices, type StoreMenu } from "@/lib/restaurant/choices";
import { dishData } from "@/lib/restaurant/dish-view";
import { findVariant, maxQuantity, optionText, priceRange, unitPrice } from "@/lib/storefront/pricing";
import { productText, type Reader } from "@/lib/storefront/view";
import type { StoreProduct } from "@/lib/storefront/types";
import { piecesOf, type NewLine } from "@/lib/orders/new-order";
import { choiceLines, DishChoices, missingChoice } from "@/components/storefront/dish-choices";
import { FocusedPhoto } from "@/components/photo/focused-photo";

const N = t.backoffice.newOrder.items;

/**
 * Tap a photo → this sheet: options (sold out crossed), the restaurant picks (the storefront's own DishChoices:
 * add-on groups with min / max, leave-outs, kitchen note, meal deal steps), quantity (never above stock) → Add.
 * Prices = the storefront's rules (unitPrice + choicesTotal); the database checks them again.
 */
export function ItemSheet({
  product,
  all,
  menu,
  reader,
  lines,
  onAdd,
  onClose,
}: {
  product: StoreProduct;
  all: StoreProduct[];
  menu: StoreMenu | null;
  reader: Reader;
  lines: NewLine[];
  onAdd: (line: NewLine) => void;
  onClose: () => void;
}) {
  const [now] = useState(() => Date.now());
  const dish = dishData(product, all, menu, reader, now, 99);
  // A type with one value is chosen already.
  const [chosen, setChosen] = useState<Record<string, string>>(() =>
    Object.fromEntries(product.optionTypes.filter((x) => x.values.length === 1).map((x) => [x.id, x.values[0].id])),
  );
  const [picks, setPicks] = useState<LineChoices>(NO_CHOICES);
  const [qty, setQty] = useState(1);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const variant = findVariant(product, chosen);
  const hasOptions = product.optionTypes.length > 0;
  const groups = dish?.groups ?? [];
  const steps = dish?.steps ?? [];
  const left = Math.max(0, maxQuantity(product, variant, null) - piecesOf(lines, product.id, variant?.id ?? null));
  const count = Math.min(qty, Math.max(left, 1));
  const firstMissingType = product.optionTypes.find((x) => !chosen[x.id]);
  const missing = hasOptions && !variant
    ? fill(N.choose, { name: firstMissingType?.name ?? "" })
    : dish ? missingChoice(groups, steps, picks, dish.dealItems, reader, now) : null;
  const price = hasOptions && !variant ? priceRange(product).min : sumMoney([unitPrice(product, variant), choicesTotal(groups, steps, picks)]);
  const name = productText(product, "name", reader);

  /** A value nobody can order (every combination with it is out of stock) is crossed out. */
  const valueOut = (typeId: string, valueId: string) => {
    const type = product.optionTypes.find((x) => x.id === typeId)!;
    const other = product.optionTypes.find((x) => x.id !== typeId);
    const otherChosen = other ? chosen[other.id] : undefined;
    return !product.variants.some((v) => {
      const mine = type.position === 1 ? v.value1Id : v.value2Id;
      const theirs = other ? (other.position === 1 ? v.value1Id : v.value2Id) : null;
      return mine === valueId && (!otherChosen || theirs === otherChosen) && (v.stock === null || v.stock > 0);
    });
  };

  function add() {
    if (missing || left < 1) return;
    const c = hasChoices(picks) ? picks : null;
    onAdd({
      key: lineKey(product.id, variant?.id ?? null, c),
      productId: product.id,
      variantId: variant?.id ?? null,
      quantity: count,
      unitPrice: price,
      name,
      optionText: optionText(product, variant),
      choices: c,
      choiceLines: c && dish ? choiceLines(groups, steps, product.leaveOut, c, dish.dealItems, reader) : [],
      maxQuantity: maxQuantity(product, variant, null),
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-bo-card outline-none sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 border-b border-bo-border p-4">
          {product.photos[0] ? (
            <FocusedPhoto src={product.photos[0]} alt="" focus={product.photoFocus[0]} className="h-16 w-14 shrink-0 rounded-lg" />
          ) : null}
          <div className="min-w-0 flex-1">
            <h2 className="font-bo-heading text-lg font-semibold">{name}</h2>
            <p className="text-sm text-bo-muted">{formatPrice(price)}</p>
          </div>
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl px-3 text-sm font-semibold underline">{N.close}</button>
        </div>

        <div className="bo-sf flex flex-col gap-5 overflow-y-auto p-4">
          {product.optionTypes.map((type) => (
            <fieldset key={type.id} className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">{type.name}</legend>
              <div className="flex flex-wrap gap-2">
                {type.values.map((v) => {
                  const out = valueOut(type.id, v.id);
                  const on = chosen[type.id] === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      aria-pressed={on}
                      disabled={out}
                      onClick={() => { setChosen((c) => ({ ...c, [type.id]: v.id })); setQty(1); }}
                      className={`min-h-11 rounded-xl border px-4 text-sm font-semibold ${on ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-bo-card"} ${out ? "line-through opacity-40" : ""}`}
                    >
                      {v.value}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ))}

          {dish && (groups.length > 0 || steps.length > 0 || product.leaveOut.length > 0 || product.kitchenNoteOn) && (
            <DishChoices
              groups={groups}
              steps={steps}
              dealItems={dish.dealItems}
              leaveOut={product.leaveOut}
              kitchenNoteOn={product.kitchenNoteOn}
              reader={reader}
              value={picks}
              onChange={setPicks}
              now={now}
              idBase={`new-${product.id}`}
            />
          )}

          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold">{N.quantity}</span>
            <button type="button" aria-label={N.less} disabled={count <= 1} onClick={() => setQty(Math.max(1, count - 1))}
              className="h-11 w-11 rounded-xl border border-bo-border text-lg font-bold disabled:opacity-40">−</button>
            <span className="w-8 text-center text-lg font-semibold" aria-live="polite">{count}</span>
            <button type="button" aria-label={N.more} disabled={count >= left} onClick={() => setQty(Math.min(left, count + 1))}
              className="h-11 w-11 rounded-xl border border-bo-border text-lg font-bold disabled:opacity-40">+</button>
            {(!hasOptions || variant) && (
              <span className="text-sm text-bo-muted">{left < 1 ? N.noStock : left < 99 ? fill(N.left, { n: left }) : ""}</span>
            )}
          </div>
        </div>

        <div className="border-t border-bo-border p-4">
          {missing && <p className="mb-2 text-sm font-semibold text-bo-muted">{missing}</p>}
          <button
            type="button"
            onClick={add}
            disabled={!!missing || left < 1}
            className="min-h-12 w-full rounded-xl bg-bo-accent px-4 font-semibold text-white disabled:opacity-40"
          >
            {fill(N.addPrice, { price: formatPrice(sumMoney([price * count])) })}
          </button>
        </div>
      </div>
    </div>
  );
}
