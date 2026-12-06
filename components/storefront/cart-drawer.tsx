"use client";

import { tvaLabel, tvaValue, type ShopTva } from "@/lib/checkout/tva";
import { cartTva } from "./cart-view";

import Link from "next/link";
import { freeOverFor, readArea } from "@/lib/storefront/areas";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { keyOf, useCart } from "@/lib/cart/cart";
import { CART_CLOSE, CART_OPEN } from "@/lib/cart/ui";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { QuantityPicker } from "./quantity-picker";
import { CartChanges, useFreshCart } from "./fresh-cart";
import { shopHref } from "@/lib/storefront/shop-url";
import { ChoiceLines } from "./choice-lines";
import { GoesWith, type GoesWithItem } from "./goes-with";
import { sumMoney } from "@/lib/format";

/** "Add $6.00 more for free delivery" with a progress bar, or "Free delivery unlocked". */
function FreeDeliveryBar({ subtotal, freeAbove }: { subtotal: number; freeAbove: number }) {
  const done = subtotal >= freeAbove;
  const pct = Math.min(100, Math.round((subtotal / Math.max(freeAbove, 0.01)) * 100));
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-3">
      <p className="text-sm font-semibold" aria-live="polite">
        {done ? t.dish.freeDeliveryYes : fill(t.dish.freeDeliveryLeft, { amount: formatPrice(sumMoney([freeAbove, -subtotal])) })}
      </p>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t.dish.freeDeliveryProgress} className="h-2 overflow-hidden rounded-full bg-sf-border">
        <div className="h-full rounded-full bg-sf-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

const d = () => t.shop.cartDrawer;

/**
 * The cart as a drawer: slides in from the END side (right; left in
 * Arabic). Full screen on phones, a ~420px panel on computers, dimmed
 * background. Closes with X, Esc, a tap outside or a swipe; focus stays
 * inside while it's open and goes back to the cart button after.
 * The cart PAGE (/<shop>/cart) still works for direct links.
 */
export function CartDrawer({
  slug,
  base,
  dir,
  closedMessage,
  minOrder,
  button,
  restaurant = false,
  freeAbove = null,
  areaFree = null,
  upsell = [],
  tva = null,
  table = null,
}: {
  slug: string;
  base: string;
  dir: "ltr" | "rtl";
  closedMessage: string | null; // shop not taking orders → its message
  minOrder: number | null;
  button: string; // theme's main button classes
  /** Restaurant mode: free-delivery bar, "Complete your meal", the (coming soon) discount code. */
  restaurant?: boolean;
  freeAbove?: number | null;
  /** Own delivery areas: each area's "free over" (null = the shop's setting). The bar uses the area chosen last time. */
  areaFree?: { id: string; freeOver: number | null }[] | null;
  upsell?: GoesWithItem[];
  /** The shop's TVA (null = off): a TVA line under the subtotal (items only). */
  tva?: ShopTva | null;
  /** Table mode: the button reads "Review this round" (the checkout = send a round). */
  table?: string | null;
}) {
  const { items, hydrated, subtotal, setQuantity, remove } = useCart(slug);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const path = usePathname();
  const fresh = useFreshCart(slug, open); // current prices + stock each time it opens
  // Free delivery: the chosen area's own "free over" wins, else the shop's setting.
  const chosenArea = areaFree && open ? areaFree.find((a) => a.id === readArea(slug, areaFree)) ?? null : null;
  const barAt = !restaurant ? null : chosenArea ? freeOverFor({ freeDeliveryOn: freeAbove !== null, freeDeliveryAbove: freeAbove }, chosenArea) : freeAbove;

  const close = useCallback(() => {
    setOpen(false);
    opener.current?.focus?.();
  }, []);

  // Open on request (cart button); close when the page changes.
  useEffect(() => {
    const on = () => {
      opener.current = document.activeElement as HTMLElement | null;
      setOpen(true);
    };
    window.addEventListener(CART_OPEN, on);
    // A suggestion opened in the menu's dish sheet closes the drawer.
    const off = () => setOpen(false);
    window.addEventListener(CART_CLOSE, off);
    return () => {
      window.removeEventListener(CART_OPEN, on);
      window.removeEventListener(CART_CLOSE, off);
    };
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new page closes the drawer
    setOpen(false);
  }, [path]);

  // While open: no page scroll behind, Esc closes, Tab stays inside.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close();
      if (e.key !== "Tab" || !panel.current) return;
      const f = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, [tabindex]:not([tabindex="-1"])')];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  if (!open) return null;
  const belowMin = minOrder !== null && subtotal < minOrder;
  const tvaNow = cartTva({ tva }, items);
  const canCheckout = hydrated && items.length > 0 && !closedMessage && !belowMin;
  const closeSign = dir === "rtl" ? -1 : 1; // swipe towards the END closes

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <button type="button" aria-label={d().close} tabIndex={-1} onClick={close} className="sf-fade absolute inset-0 h-full w-full cursor-default bg-black/45" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-drawer-title"
        dir={dir}
        onPointerDown={(e) => (swipe.current = { x: e.clientX, y: e.clientY })}
        onPointerUp={(e) => {
          const s = swipe.current;
          swipe.current = null;
          if (s && (e.clientX - s.x) * closeSign > 80 && Math.abs(e.clientY - s.y) < 60) close();
        }}
        className="sf-drawer absolute inset-y-0 end-0 flex w-full flex-col bg-sf-bg text-sf-text shadow-2xl sm:w-[420px]"
      >
        <div className="flex items-center justify-between border-b border-sf-border px-4 py-3">
          <h2 id="cart-drawer-title" className="font-sf-heading text-xl font-semibold">{d().title}</h2>
          <button type="button" data-autofocus onClick={close} aria-label={d().close} className="flex h-11 w-11 items-center justify-center rounded-full text-2xl hover:bg-sf-surface">
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          <CartChanges changes={fresh.changes} onDismiss={fresh.dismiss} />
          {!hydrated ? null : items.length === 0 ? (
            <div className="flex flex-col items-center gap-4 py-16 text-center">
              <p className="text-sf-muted">{d().empty}</p>
              <button type="button" onClick={close} className={button}>{d().keepShopping}</button>
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-sf-border">
              {items.map((item) => (
                <li key={keyOf(item)} className="flex gap-3 py-3">
                  {item.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- small cart thumbnail
                    <img src={item.imageUrl} alt="" className="h-20 w-16 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="h-20 w-16 shrink-0 rounded-lg bg-sf-border" />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="font-semibold leading-snug [overflow-wrap:anywhere]">{item.name}</p>
                    {item.optionText && <p className="text-sm text-sf-muted [overflow-wrap:anywhere]">{item.optionText}</p>}
                    <ChoiceLines lines={item.choiceLines} />
                    <p className="text-sm font-semibold">
                      {formatPrice(item.unitPrice)}
                      {item.listPrice > item.unitPrice && <s className="ms-2 font-normal text-sf-muted">{formatPrice(item.listPrice)}</s>}
                    </p>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <QuantityPicker tone="theme" size="sm" value={item.quantity} max={item.maxQuantity} onChange={(n) => setQuantity(keyOf(item), n)} />
                      <button type="button" onClick={() => remove(keyOf(item))} aria-label={fill(d().remove, { name: item.name })}
                        className="inline-flex min-h-11 items-center px-2 text-sm text-sf-muted underline underline-offset-4 hover:text-sf-text">
                        {t.cart.remove}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {hydrated && items.length > 0 && restaurant && (
            <div className="mt-4 flex flex-col gap-5">
              {barAt !== null && <FreeDeliveryBar subtotal={subtotal} freeAbove={barAt} />}
              <GoesWith slug={slug} base={base} title={t.dish.completeMeal} items={upsell.filter((u) => !items.some((i) => i.productId === u.id))} />
              <div className="flex flex-col gap-1.5">
                <label htmlFor="cart-discount" className="text-sm font-semibold">{t.dish.discount}</label>
                <div className="flex gap-2">
                  <input id="cart-discount" disabled aria-describedby="cart-discount-soon" className="min-h-11 min-w-0 flex-1 rounded-full border border-sf-border bg-sf-surface px-4 text-sf-text opacity-60" />
                  <button type="button" disabled className="min-h-11 rounded-full border border-sf-border px-4 text-sm font-semibold opacity-50">{t.dish.discountApply}</button>
                </div>
                <p id="cart-discount-soon" className="text-xs text-sf-muted">{t.dish.discountSoon}</p>
              </div>
            </div>
          )}
        </div>

        {hydrated && items.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-sf-border px-4 py-4" style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))" }}>
            {closedMessage && <p role="status" className="sf-notice">{closedMessage}</p>}
            {!closedMessage && belowMin && <p role="status" className="sf-notice">{fill(t.shop.minOrder, { amount: formatPrice(minOrder!) })}</p>}
            <div className="flex items-baseline justify-between">
              <span className="font-semibold">{d().subtotal}</span>
              <span className="text-xl font-bold">{formatPrice(subtotal)}</span>
            </div>
            {tvaNow && tvaNow.amount > 0 && (
              <div className="flex items-baseline justify-between text-sm text-sf-muted">
                <span>{tvaLabel(tvaNow.rate, tvaNow.included)}</span>
                <span className="tabular-nums">{tvaValue(tvaNow.amount, tvaNow.included)}</span>
              </div>
            )}
            {!table && <p className="text-xs text-sf-muted">{d().deliveryNote}</p>}
            {canCheckout ? (
              <Link href={shopHref(base, "/checkout")} className={`${button} min-h-12 w-full text-base`}>{table ? t.table.reviewRound : d().checkout}</Link>
            ) : (
              <span aria-disabled="true" className={`${button} min-h-12 w-full text-base opacity-45`}>{d().checkout}</span>
            )}
            <Link href={shopHref(base, "/cart")} className="inline-flex min-h-11 items-center justify-center text-sm font-semibold underline underline-offset-4">{d().viewCart}</Link>
          </div>
        )}
      </div>
    </div>
  );
}
