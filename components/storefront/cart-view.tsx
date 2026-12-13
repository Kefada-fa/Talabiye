"use client";

import Link from "next/link";
import { keyOf, useCart } from "@/lib/cart/cart";
import { formatPrice, sumMoney } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { orderTva, tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { lbpAmount } from "@/lib/storefront/view";
import { checkoutBlock } from "@/lib/storefront/ordering";
import type { StoreShop } from "@/lib/storefront/types";
import { ProductImage } from "./product-image";
import { QuantityPicker } from "./quantity-picker";
import { shopHref } from "@/lib/storefront/shop-url";
import { CartChanges, useFreshCart } from "./fresh-cart";
import { ChoiceLines } from "./choice-lines";

/**
 * The cart page: items, quantities and subtotal. The delivery fee depends
 * on pickup/delivery and the address, so it's calculated at checkout.
 */
export function CartView({ slug, shop, table = false }: { slug: string; shop: StoreShop; table?: boolean }) {
  const { items, hydrated, subtotal, setQuantity, remove } = useCart(slug);
  const base = shop.base;
  const fresh = useFreshCart(slug, true); // current prices + stock when the page opens

  if (!hydrated) {
    return <p className="py-10 text-center text-sf-muted">{t.common.loading}</p>;
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-center">
        <CartChanges changes={fresh.changes} onDismiss={fresh.dismiss} />
        <p className="text-sf-muted">{t.cart.empty}</p>
        <Link
          href={shopHref(base)}
          className="rounded-full bg-sf-accent px-6 py-3 font-semibold text-sf-on-accent"
        >
          {t.cart.continueShopping}
        </Link>
      </div>
    );
  }

  const blocked = checkoutBlock(shop, subtotal, table ? null : shop.minOrder);
  const next = table ? t.table.sendTitle : t.cart.checkout;

  return (
    <div className="flex flex-col gap-6">
      <CartChanges changes={fresh.changes} onDismiss={fresh.dismiss} />
      <ul className="divide-y divide-sf-border rounded-2xl border border-sf-border bg-sf-surface">
        {items.map((item) => (
          <li key={keyOf(item)} className="flex gap-3 p-3">
            <ProductImage src={item.imageUrl} alt={item.name} className="h-20 w-20 shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-sf-text">{item.name}</p>
                  {item.optionText && <p className="text-sm text-sf-muted">{item.optionText}</p>}
                  <ChoiceLines lines={item.choiceLines} />
                </div>
                <div className="shrink-0 text-end">
                  <p className="font-medium tabular-nums">{formatPrice(item.unitPrice * item.quantity)}</p>
                  {item.listPrice > item.unitPrice && (
                    <p className="text-xs text-sf-muted line-through tabular-nums">
                      {formatPrice(item.listPrice * item.quantity)}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <QuantityPicker
                  size="sm"
                  value={item.quantity}
                  max={item.maxQuantity}
                  onChange={(n) => setQuantity(keyOf(item), n)}
                />
                <button
                  type="button"
                  onClick={() => remove(keyOf(item))}
                  className="text-sm text-sf-muted underline underline-offset-4 hover:text-sf-text"
                >
                  {t.cart.remove}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <OrderTotals subtotal={subtotal} deliveryFee={null} hideDelivery={table} tva={cartTva(shop, items)} />
      {shop.tva && !shop.tva.included && <p className="text-xs text-sf-muted">{t.tva.estimate}</p>}

      {blocked ? (
        <>
          <p role="status" className="sf-notice">{blocked}</p>
          <span aria-disabled="true" className="flex h-12 items-center justify-center rounded-full bg-sf-border text-base font-semibold text-sf-muted">
            {next}
          </span>
        </>
      ) : (
        <Link
          href={shopHref(base, "/checkout")}
          className="flex h-12 items-center justify-center rounded-full bg-sf-accent text-base font-semibold text-sf-on-accent"
        >
          {next}
        </Link>
      )}
      <p className="text-center text-xs text-sf-muted">{t.cart.pricesNote}</p>
    </div>
  );
}

/**
 * Subtotal / delivery / total box.
 * deliveryFee: a number, 0 with `free` → "Free", or null → pendingText
 * ("Calculated at checkout" on the cart; "Choose your area" at checkout).
 */
export function OrderTotals({
  subtotal,
  deliveryFee,
  free = false,
  hideDelivery = false,
  pendingText = t.cart.deliveryAtCheckout,
  extras = [],
  tva = null,
  lbpRate = null,
  split = null,
  reward = null,
}: {
  subtotal: number;
  deliveryFee: number | null;
  free?: boolean;
  hideDelivery?: boolean;
  pendingText?: string;
  /** TVA line: "TVA 11% (included) $2.78" or "TVA 11% +$3.08" (added to the total). */
  tva?: { rate: number; included: boolean; amount: number; added: number } | null;
  /** ≈ LBP under the total (receipts; the shop's rate). */
  lbpRate?: number | null;
  /** Extra lines like gift wrap (in the total; 0 = "Free"). */
  extras?: { label: string; amount: number }[];
  /**
   * Whish = items only: never one "Total" that mixes the two — "On Whish $14" (+ "Paid ✓") and
   * "Cash to the driver (delivery fee) $4" replace the Delivery and Total lines.
   */
  split?: { whish: number; cash: number; paid?: boolean } | null;
  /** Loyalty reward (a discount): "Reward: Free Mixed grill plate −$12.50". */
  reward?: { label: string; amount: number } | null;
}) {
  const off = reward && reward.amount > 0 ? reward.amount : 0;
  return (
    <dl className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4 text-sm">
      <div className="flex justify-between">
        <dt className="text-sf-muted">{t.cart.subtotal}</dt>
        <dd className="tabular-nums">{formatPrice(subtotal)}</dd>
      </div>
      {reward && (
        <div className="flex justify-between gap-3">
          <dt className="min-w-0 font-semibold text-sf-accent-text">{fill(t.loyalty.checkout.line, { label: reward.label })}</dt>
          <dd className="shrink-0 font-semibold tabular-nums text-sf-accent-text">−{formatPrice(reward.amount)}</dd>
        </div>
      )}
      {!hideDelivery && !split && (
        <div className="flex justify-between">
          <dt className="text-sf-muted">{t.cart.delivery}</dt>
          <dd className="tabular-nums">
            {deliveryFee === null ? pendingText : free ? t.cart.free : formatPrice(deliveryFee)}
          </dd>
        </div>
      )}
      {extras.map((x) => (
        <div key={x.label} className="flex justify-between">
          <dt className="text-sf-muted">{x.label}</dt>
          <dd className="tabular-nums">{x.amount === 0 ? t.cart.free : formatPrice(x.amount)}</dd>
        </div>
      ))}
      {tva && tva.amount > 0 && (
        <div className="flex justify-between">
          <dt className="text-sf-muted">{tvaLabel(tva.rate, tva.included)}</dt>
          <dd className="tabular-nums">{tvaValue(tva.amount, tva.included)}</dd>
        </div>
      )}
      {split ? (
        <>
          <div className="flex justify-between gap-3 border-t border-sf-border pt-2 text-base font-semibold">
            <dt>{t.cart.split.whish}</dt>
            <dd className="flex items-center gap-2 tabular-nums">
              {split.paid && <span className="text-sm font-semibold text-sf-accent-text">{t.cart.split.paid}</span>}
              {formatPrice(split.whish)}
            </dd>
          </div>
          <div className="flex justify-between gap-3 text-base font-semibold">
            <dt>{t.cart.split.cash}</dt>
            <dd className="tabular-nums">{formatPrice(split.cash)}</dd>
          </div>
          {/* The driver is paid in cash: the same amount in LBP (shop rate, rounded to 1,000). */}
          {lbpRate && split.cash > 0 && (
            <p className="-mt-1 text-end text-xs text-sf-muted tabular-nums">{fill(t.tva.lbp, { amount: lbpAmount(split.cash, lbpRate) ?? "" })}</p>
          )}
        </>
      ) : (
      <div className="flex justify-between border-t border-sf-border pt-2 text-base font-semibold">
        <dt>{t.cart.total}</dt>
        <dd className="tabular-nums">{formatPrice(sumMoney([subtotal, -off, deliveryFee ?? 0, ...extras.map((x) => x.amount), tva?.added ?? 0]))}</dd>
      </div>
      )}
      {lbpRate && !split && (
        <p className="text-end text-xs text-sf-muted tabular-nums">
          {fill(t.tva.lbp, { amount: lbpAmount(sumMoney([subtotal, -off, deliveryFee ?? 0, ...extras.map((x) => x.amount), tva?.added ?? 0]), lbpRate) ?? "" })}
        </p>
      )}
    </dl>
  );
}

/** The cart's TVA (items only; delivery is added at checkout). */
export function cartTva(
  shop: Pick<StoreShop, "tva">,
  items: { productId: string; unitPrice: number; quantity: number; tvaExempt?: boolean }[],
  more: { exemptIds?: string[]; delivery?: number; fees?: number[] } = {},
) {
  if (!shop.tva) return null;
  const r = orderTva(shop.tva, {
    lines: items.map((i) => ({ total: i.unitPrice * i.quantity, exempt: more.exemptIds ? more.exemptIds.includes(i.productId) : !!i.tvaExempt })),
    delivery: more.delivery,
    fees: more.fees,
  });
  return r ? { rate: shop.tva.rate, included: shop.tva.included, amount: r.amount, added: r.added } : null;
}
