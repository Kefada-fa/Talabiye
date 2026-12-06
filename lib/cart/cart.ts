"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { sumMoney } from "@/lib/format";
import { MAX_CART_LINES, MAX_QTY_PER_ITEM } from "@/lib/storefront/types";
import { lineKey, readChoices, type LineChoices } from "@/lib/restaurant/choices";

/**
 * Shopping cart, saved in the browser (localStorage), one cart per shop.
 *
 * Prices here are only for display — the database recalculates real
 * prices, totals and stock when the order is placed.
 *
 * Every storage access is wrapped in try/catch: if the browser blocks
 * storage (private mode, full disk…), the cart keeps working in memory
 * for this visit instead of crashing the page.
 */

export type CartItem = {
  productId: string;
  variantId: string | null;
  name: string;
  optionText: string | null; // e.g. "Flavor: Chocolate" or "Color: Red / Size: M"
  unitPrice: number; // what the customer pays (sale / option price)
  listPrice: number; // price before any sale
  quantity: number;
  maxQuantity: number; // 1–20, lower if stock was low when added
  imageUrl: string | null;
  /** Restaurant picks (add-ons, removals, note, meal deal); unitPrice includes them. */
  choices?: LineChoices | null;
  /** How the picks read ("Bread: Saj", "No onions"), in the customer's language. */
  choiceLines?: string[];
  /** Filled when the cart refreshes (TVA line on the cart page). */
  tvaExempt?: boolean;
};

/** A line's identity (the same dish with other choices is another line). */
export const keyOf = (i: Pick<CartItem, "productId" | "variantId" | "choices">) => lineKey(i.productId, i.variantId, i.choices);

const STORAGE_PREFIX = "cart:v1:";
const EMPTY: CartItem[] = [];

const memoryFallback = new Map<string, string>();
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, { raw: string | null; items: CartItem[] }>();

function storageKey(slug: string) {
  return STORAGE_PREFIX + slug;
}

function readRaw(slug: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(slug));
  } catch {
    return memoryFallback.get(storageKey(slug)) ?? null;
  }
}

function writeRaw(slug: string, value: string) {
  memoryFallback.set(storageKey(slug), value);
  try {
    window.localStorage.setItem(storageKey(slug), value);
  } catch {
    // storage blocked or full — the in-memory copy keeps working
  }
}

function isCartItem(x: unknown): x is CartItem {
  if (!x || typeof x !== "object") return false;
  const i = x as Record<string, unknown>;
  return (
    typeof i.productId === "string" &&
    (i.variantId === null || typeof i.variantId === "string") &&
    typeof i.name === "string" &&
    typeof i.unitPrice === "number" &&
    Number.isInteger(i.quantity) &&
    (i.quantity as number) >= 1 &&
    Number.isInteger(i.maxQuantity)
  );
}

function parse(raw: string | null): CartItem[] {
  if (!raw) return EMPTY;
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return EMPTY;
    return data.filter(isCartItem).slice(0, MAX_CART_LINES).map((item) => {
      // Carts saved by the older version had optionLabel + variantLabel.
      const old = item as CartItem & { optionLabel?: string | null; variantLabel?: string | null };
      const optionText =
        old.optionText ??
        (old.variantLabel ? (old.optionLabel ? `${old.optionLabel}: ` : "") + old.variantLabel : null);
      return {
        productId: item.productId,
        variantId: item.variantId,
        name: item.name,
        optionText,
        unitPrice: item.unitPrice,
        listPrice: typeof item.listPrice === "number" ? item.listPrice : item.unitPrice,
        imageUrl: item.imageUrl ?? null,
        choices: readChoices(item.choices),
        choiceLines: Array.isArray(item.choiceLines)
          ? item.choiceLines.filter((x): x is string => typeof x === "string").slice(0, 20).map((x) => x.slice(0, 200))
          : undefined,
        maxQuantity: Math.max(1, Math.min(MAX_QTY_PER_ITEM, item.maxQuantity)),
        quantity: Math.max(1, Math.min(MAX_QTY_PER_ITEM, item.maxQuantity, item.quantity)),
      };
    });
  } catch {
    return EMPTY;
  }
}

/** Returns the SAME array object until the stored value changes (needed by React). */
function getItems(slug: string): CartItem[] {
  const raw = readRaw(slug);
  const cached = snapshotCache.get(slug);
  if (cached && cached.raw === raw) return cached.items;
  const items = parse(raw);
  snapshotCache.set(slug, { raw, items });
  return items;
}

function setItems(slug: string, items: CartItem[]) {
  writeRaw(slug, JSON.stringify(items));
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep carts in sync across browser tabs.
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(STORAGE_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** A line WITHOUT choices for this item + option (what place_order reports on). */
const plainLine = (a: CartItem, productId: string, variantId: string | null) =>
  !a.choices && a.productId === productId && a.variantId === variantId;

/** Cart for one shop. `hydrated` is false during the first server render. */
export function useCart(slug: string) {
  const items = useSyncExternalStore(
    subscribe,
    () => getItems(slug),
    () => EMPTY,
  );
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

  /** Adds an item (or more of it). Returns false if the cart is full. */
  const add = useCallback(
    (item: Omit<CartItem, "quantity">, quantity: number): boolean => {
      const current = getItems(slug);
      const key = keyOf(item);
      const existing = current.find((i) => keyOf(i) === key);
      if (existing) {
        const newQty = Math.min(existing.quantity + quantity, item.maxQuantity, MAX_QTY_PER_ITEM);
        setItems(
          slug,
          current.map((i) => (keyOf(i) === key ? { ...item, quantity: Math.max(1, newQty) } : i)),
        );
        return true;
      }
      if (current.length >= MAX_CART_LINES) return false;
      const qty = Math.max(1, Math.min(quantity, item.maxQuantity, MAX_QTY_PER_ITEM));
      setItems(slug, [...current, { ...item, quantity: qty }]);
      return true;
    },
    [slug],
  );

  const setQuantity = useCallback(
    (key: string, quantity: number) => {
      setItems(
        slug,
        getItems(slug).map((i) =>
          keyOf(i) === key ? { ...i, quantity: Math.max(1, Math.min(quantity, i.maxQuantity, MAX_QTY_PER_ITEM)) } : i,
        ),
      );
    },
    [slug],
  );

  const remove = useCallback(
    (key: string) => {
      setItems(
        slug,
        getItems(slug).filter((i) => keyOf(i) !== key),
      );
    },
    [slug],
  );

  const clear = useCallback(() => setItems(slug, []), [slug]);

  /**
   * Fixes the cart after the shop reported stock problems: lowers each
   * line to what is left, or removes it when it's sold out.
   */
  const applyStockProblems = useCallback(
    (problems: { productId: string; variantId: string | null; available: number }[]) => {
      const next: CartItem[] = [];
      for (const item of getItems(slug)) {
        const p = problems.find((x) => plainLine(item, x.productId, x.variantId));
        if (!p) {
          next.push(item);
        } else if (p.available > 0) {
          const max = Math.min(item.maxQuantity, p.available);
          next.push({ ...item, maxQuantity: max, quantity: Math.min(item.quantity, max) });
        }
      }
      setItems(slug, next);
    },
    [slug],
  );

  const { count, subtotal } = useMemo(
    () => ({
      count: items.reduce((n, i) => n + i.quantity, 0),
      subtotal: sumMoney(items.map((i) => i.unitPrice * i.quantity)),
    }),
    [items],
  );

  /** Prices that changed (checkout told us): the cart shows the real ones. */
  const applyPriceChanges = useCallback(
    (changes: { productId: string; variantId: string | null; newPrice: number; listPrice: number; key?: string | null }[]) => {
      setItems(
        slug,
        getItems(slug).map((item) => {
          // A line with picks is found by its key (the same dish with other picks is another line).
          const c = changes.find((x) => (x.key ? x.key === keyOf(item) : plainLine(item, x.productId, x.variantId)));
          return c ? { ...item, unitPrice: c.newPrice, listPrice: c.listPrice } : item;
        }),
      );
    },
    [slug],
  );

  /** Replaces the whole cart (after a fresh-price check). */
  const replaceAll = useCallback((next: CartItem[]) => setItems(slug, next), [slug]);

  return { items, hydrated, count, subtotal, add, setQuantity, remove, clear, applyStockProblems, applyPriceChanges, replaceAll };
}
