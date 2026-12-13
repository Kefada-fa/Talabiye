import { fill, t } from "@/lib/i18n";
import { money, type OrderType, type RewardKind } from "./rules";

/**
 * Using rewards (Step 10b++ Part 2) — the SAME rules as the database
 * (migration 20261231100000: private.reward_amount_for / free_unit /
 * order_tva_recalc / reward_take). The page only shows estimates; place_order
 * decides. Unit-tested in tests/loyalty.test.ts.
 */

export type RewardPick = { wallet: string } | { points: string };

/** One reward the customer can choose (a wallet reward, or a points reward to buy). */
export type RewardOption = {
  key: string; // "w:<id>" | "p:<id>"
  pick: RewardPick;
  source: "card" | "points" | "game";
  kind: RewardKind;
  value: number | null;
  productId: string | null;
  variantId: string | null;
  item: string | null;
  option: string | null;
  name: string | null; // a points reward's own name
  cost: number | null; // points it costs (points rewards)
  minOrder: number;
  expiresAt: string | null;
  /** Free item right now: fine / sold out / not for some order types / removed. */
  itemState: "ok" | "sold_out" | "gone" | null;
  itemTypes: OrderType[];
  /** The item's own price (options as set), for the estimate. */
  basePrice: number | null;
};

/** "Free Mixed grill plate (Large)" / "$5 off" / "10% off" — or the points reward's own name. */
export function rewardTitle(o: Pick<RewardOption, "kind" | "value" | "item" | "option" | "name">): string {
  if (o.name) return o.name;
  const x = t.loyalty.title;
  if (o.kind === "free_item") return fill(x.free, { item: o.option ? `${o.item} (${o.option})` : o.item ?? "" });
  if (o.kind === "amount") return fill(x.amount, { amount: money(o.value ?? 0) });
  return fill(x.percent, { n: o.value ?? 0 });
}

/** What a reward takes off (= private.reward_amount_for), cents half up. */
export function rewardAmount(kind: RewardKind, value: number | null, base: number, freeUnit: number | null): number {
  const b = Math.max(base, 0);
  if (kind === "free_item") return Math.min(freeUnit ?? 0, b);
  if (kind === "amount") return Math.min(value ?? 0, b);
  return Math.min(Math.round(b * (value ?? 0) + 1e-9) / 100, b);
}

type CartLineLite = { productId: string; variantId: string | null; unitPrice: number; hasAddons: boolean };

/** One unit of the most expensive matching cart line (without add-ons); null = the item isn't in the cart. */
export function freeUnitIn(o: Pick<RewardOption, "productId" | "variantId" | "basePrice">, lines: CartLineLite[]): number | null {
  const hits = lines.filter((l) => l.productId === o.productId && (!o.variantId || l.variantId === o.variantId));
  if (hits.length === 0) return null;
  return Math.max(...hits.map((l) => (l.hasAddons && o.basePrice !== null ? Math.min(l.unitPrice, o.basePrice) : l.unitPrice)));
}

export type RewardBlock = "type" | "min" | "points" | "sold_out" | "not_for_type" | "gone" | "not_in_cart";

/** Why this reward can't be used on this order (null = it can). */
export function rewardBlock(
  o: RewardOption,
  ctx: { method: OrderType; useTypes: OrderType[]; base: number; points: number; freeUnit: number | null },
): RewardBlock | null {
  if (!ctx.useTypes.includes(ctx.method)) return "type";
  if (o.kind === "free_item") {
    if (o.itemState === "gone") return "gone";
    if (o.itemState === "sold_out") return "sold_out";
    if (!o.itemTypes.includes(ctx.method)) return "not_for_type";
  }
  if (o.cost !== null && ctx.points < o.cost) return "points";
  if (ctx.base < o.minOrder) return "min";
  if (o.kind === "free_item" && ctx.freeUnit === null) return "not_in_cart";
  return null;
}

/** The short reason under a reward that can't be used. */
export function blockText(b: RewardBlock, o: RewardOption, method: OrderType): string {
  const x = t.loyalty.block;
  const types = t.dish.types;
  switch (b) {
    case "type": return fill(x.type, { type: types[method] });
    case "not_for_type": return fill(x.notForType, { item: o.item ?? "", type: types[method] });
    case "min": return fill(x.min, { min: money(o.minOrder) });
    case "points": return fill(x.points, { n: o.cost ?? 0 });
    case "sold_out": return fill(x.soldOut, { item: o.item ?? "" });
    case "gone": return x.gone;
    case "not_in_cart": return fill(x.notInCart, { item: o.item ?? "" });
  }
}

/**
 * The discount spread over the lines (= private.order_tva_recalc): the free line takes
 * `freeShare` first, the rest is spread by line totals (cents, the remainder on the biggest line).
 */
export function allocateDiscount(lines: number[], discount: number, free: { index: number; share: number } | null): number[] {
  const share = lines.map((_, i) => (free && i === free.index ? Math.min(free.share, lines[i]) : 0));
  const left = Math.max(discount - share.reduce((a, b) => a + b, 0), 0);
  const base = lines.reduce((a, l, i) => a + l - share[i], 0);
  if (left > 0 && base > 0) {
    const cents = Math.round(Math.min(left, base) * 100);
    let big = 0;
    lines.forEach((l, i) => { if (l - share[i] > lines[big] - share[big]) big = i; });
    let given = 0;
    lines.forEach((l, i) => {
      if (i === big) return;
      const c = Math.floor((cents * (l - share[i])) / base);
      share[i] += c / 100;
      given += c;
    });
    share[big] += (cents - given) / 100;
  }
  return share.map((x) => Math.round(x * 100) / 100);
}
