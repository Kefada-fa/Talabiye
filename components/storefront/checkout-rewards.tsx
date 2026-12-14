"use client";

import Link from "next/link";
import { useEffect } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { blockText, freeUnitIn, rewardAmount, rewardBlock, rewardTitle, type RewardOption } from "@/lib/loyalty/reward";
import { loyaltyDate, type OrderType } from "@/lib/loyalty/rules";
import { shopHref } from "@/lib/storefront/shop-url";

/**
 * Checkout "Your rewards" (Step 10b++ Part 2). Only when signed in to My account on this device
 * (the server reads the httpOnly cookie) — typing an email never shows rewards. One reward per
 * order; place_order checks everything again (and that the order's email is the signed-in one).
 */
export type CheckoutLoyalty =
  | { linked: false }
  | { linked: true; useTypes: OrderType[]; points: number; ready: RewardOption[]; pointsRewards: RewardOption[] };

const L = t.loyalty.checkout;

export function CheckoutRewards({ data, method, base, lines, value, onChange, shopBase, onAddItem, addable = [] }: {
  data: CheckoutLoyalty;
  method: OrderType;
  base: number;
  lines: { productId: string; variantId: string | null; unitPrice: number; hasAddons: boolean }[];
  value: string | null;
  onChange: (key: string | null) => void;
  /** Opens the item's popup (choose its options / sauce), adds ONE free piece and chooses the reward. */
  onAddItem?: (o: RewardOption) => void;
  addable?: string[]; // items the popup can show (others: a link to the item page)
  shopBase: string;
}) {
  const options = data.linked ? [...data.ready, ...data.pointsRewards] : [];
  const rows = options.map((o) => {
    const free = o.kind === "free_item" ? freeUnitIn(o, lines) : null;
    const block = data.linked ? rewardBlock(o, { method, useTypes: data.useTypes, base, points: data.points, freeUnit: free }) : "type";
    return { o, free, block };
  });
  // A reward that stops fitting (order type changed, item removed…) is let go.
  const chosenBlocked = rows.some((r) => r.o.key === value && r.block !== null);
  useEffect(() => {
    if (chosenBlocked) onChange(null);
  }, [chosenBlocked, onChange]);

  if (!data.linked) {
    return (
      <p className="sf-notice flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-sm">
        <span>{L.notLinked}</span>
        <Link href={shopHref(shopBase, "/account")} className="inline-flex min-h-11 items-center font-semibold text-sf-accent-text underline underline-offset-4">{L.signIn}</Link>
      </p>
    );
  }
  // This order type can't use rewards: one line, only when the customer has something they could use.
  if (!data.useTypes.includes(method)) {
    const has = data.ready.length > 0 || data.pointsRewards.some((o) => o.cost !== null && o.cost <= data.points);
    return has ? <p role="status" className="sf-notice rounded-xl p-3 text-sm">{fill(L.typeOff, { type: t.dish.types[method].toLowerCase() })}</p> : null;
  }
  if (options.length === 0) return null;

  return (
    <section aria-labelledby="co-rewards" className="flex flex-col gap-3">
      <div>
        <h2 id="co-rewards" className="text-lg font-semibold">{L.title}</h2>
        <p className="text-sm text-sf-muted">
          {L.intro}
          {data.pointsRewards.length > 0 && <> {fill(L.have, { n: data.points })}</>}
        </p>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">{L.title}</legend>
        {rows.map(({ o, free, block }) => {
          const off = block ? 0 : rewardAmount(o.kind, o.value, base, free);
          return (
            <label
              key={o.key}
              className={`flex min-h-11 items-start gap-3 rounded-xl border px-4 py-3 ${block ? "border-sf-border bg-sf-surface opacity-80" : value === o.key ? "border-sf-accent bg-sf-surface ring-2 ring-sf-accent/25" : "border-sf-border bg-sf-surface"} ${block ? "" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name="reward_choice"
                className="mt-0.5 h-5 w-5 shrink-0 accent-sf-accent"
                checked={value === o.key}
                disabled={block !== null}
                onChange={() => onChange(o.key)}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-semibold">{rewardTitle(o)}</span>
                  {!block && off > 0 && <span className="font-semibold tabular-nums text-sf-accent-text">−{formatPrice(off)}</span>}
                </span>
                <span className="text-sm text-sf-muted">
                  {o.cost !== null ? fill(L.cost, { n: o.cost }) : null}
                  {o.cost !== null && o.expiresAt ? " · " : null}
                  {o.expiresAt ? fill(L.until, { date: loyaltyDate(o.expiresAt) }) : null}
                </span>
                {block && <span className="text-sm text-sf-muted">{blockText(block, o, method)}</span>}
                {block === "not_in_cart" && o.productId && onAddItem && addable.includes(o.productId) && (
                  <button type="button" onClick={(e) => { e.preventDefault(); onAddItem(o); }}
                    className="mt-1 inline-flex min-h-11 w-fit items-center rounded-full border border-sf-accent px-4 text-sm font-semibold text-sf-accent-text">
                    {fill(L.addFree, { item: o.item ?? "" })}
                  </button>
                )}
                {block === "not_in_cart" && o.productId && !(onAddItem && addable.includes(o.productId)) && (
                  <Link href={shopHref(shopBase, `/p/${o.productId}`)} className="mt-1 inline-flex min-h-11 w-fit items-center rounded-full border border-sf-accent px-4 text-sm font-semibold text-sf-accent-text">
                    {fill(L.addItem, { item: o.item ?? "" })}
                  </Link>
                )}
              </span>
            </label>
          );
        })}
        <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 ${value === null ? "border-sf-accent bg-sf-surface ring-2 ring-sf-accent/25" : "border-sf-border bg-sf-surface"}`}>
          <input type="radio" name="reward_choice" className="h-5 w-5 accent-sf-accent" checked={value === null} onChange={() => onChange(null)} />
          <span>{L.keep}</span>
        </label>
      </fieldset>
    </section>
  );
}
