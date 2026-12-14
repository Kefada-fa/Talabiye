import { fill, plural, t } from "@/lib/i18n";

/**
 * Loyalty rules (stamp card or points) — the SAME rules as the database
 * (migration 20261230100000: private.loyalty_points / loyalty_base /
 * loyalty_settle / loyalty_save_settings). Unit-tested in tests/loyalty.test.ts.
 */

export type LoyaltyKind = "off" | "stamps" | "points";
export type RewardKind = "free_item" | "amount" | "percent";
export type OrderType = "delivery" | "pickup" | "dine_in";
export const ORDER_TYPES: OrderType[] = ["delivery", "pickup", "dine_in"];

export type LoyaltySettings = {
  kind: LoyaltyKind;
  stampMin: number;
  stampsPerCard: number;
  cardRewardKind: RewardKind;
  cardRewardValue: number | null;
  cardRewardProductId: string | null;
  cardRewardVariantId: string | null;
  cardRewardDays: number | null;
  pointsPerUsd: number;
  earnTypes: OrderType[];
  useTypes: OrderType[];
  expiryMonths: number | null;
};

export type PointsReward = {
  id: string | null;
  name: string;
  kind: RewardKind;
  value: number | null;
  productId: string | null;
  variantId: string | null;
  cost: number;
  minOrder: number;
  active: boolean;
};

export const MAX_POINTS_REWARDS = 20;

/** Products after discounts and rewards (never the delivery fee, TVA or service charge). */
export const earnBase = (subtotal: number, discount: number) => Math.max((subtotal || 0) - (discount || 0), 0);

/** floor(base x points per $1), worked out on cents (no float surprises). */
export function pointsFor(base: number, perUsd: number): number {
  const cents = Math.round((base || 0) * 100);
  return Math.max(Math.floor((cents * perUsd) / 100), 0);
}

export type EarnResult = { unit: "stamp" | "point"; qty: number } | { skip: "type_off" | "below_min" | "zero" } | null;

/** What a DONE order earns (null = loyalty off). */
export function earnFor(s: Pick<LoyaltySettings, "kind" | "stampMin" | "pointsPerUsd" | "earnTypes">, o: { method: OrderType; subtotal: number; discount: number }): EarnResult {
  if (s.kind === "off") return null;
  const base = earnBase(o.subtotal, o.discount);
  if (!s.earnTypes.includes(o.method)) return { skip: "type_off" };
  if (s.kind === "stamps") return base < s.stampMin ? { skip: "below_min" } : { unit: "stamp", qty: 1 };
  const qty = pointsFor(base, s.pointsPerUsd);
  return qty <= 0 ? { skip: "zero" } : { unit: "point", qty };
}

/** "$10" / "$12.50" for customer texts. */
/**
 * A loyalty / game date in Lebanon time: "Jan 12" this year, "Dec 13, 2027" another year
 * (withTime: "Jan 12, 3:05 PM"). ONE helper for every loyalty and game date.
 */
export function loyaltyDate(iso: string, opts: { withTime?: boolean; now?: Date } = {}): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const year = (x: Date) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Asia/Beirut" }).format(x);
  const other = year(d) !== year(opts.now ?? new Date());
  return new Intl.DateTimeFormat(t.locale, {
    day: "numeric", month: "short", timeZone: "Asia/Beirut",
    ...(other ? { year: "numeric" as const } : {}),
    ...(opts.withTime ? { hour: "numeric" as const, minute: "2-digit" as const } : {}),
  }).format(d);
}

/** A free item reward's default option: the cheapest one ("" = the item has no options). */
export function cheapestVariant(p: { variants: { id: string; price: number }[] } | undefined): string {
  if (!p || p.variants.length === 0) return "";
  return p.variants.reduce((a, b) => (b.price < a.price ? b : a)).id;
}

/** "Customers can pick any size, up to $25" — shown when the owner keeps "Any option" (null = nothing to say). */
export function anyOptionWarning(p: { optionName: string | null; variants: { price: number }[] } | undefined, variantId: string): string | null {
  if (!p || variantId || p.variants.length === 0) return null;
  const max = Math.max(...p.variants.map((v) => v.price));
  return fill(t.backoffice.loyalty.anyWarning, { option: (p.optionName ?? t.backoffice.loyalty.option).toLowerCase(), max: money(max) });
}

export function money(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

const T = () => t.backoffice.loyalty;

/** "a free Mixed grill plate" / "$5 off" / "10% off". */
export function rewardText(r: { kind: RewardKind; value: number | null; itemName?: string | null; option?: string | null }): string {
  const x = T().rewardText;
  if (r.kind === "free_item") {
    const item = r.itemName ? (r.option ? `${r.itemName} (${r.option})` : r.itemName) : x.anItem;
    return fill(x.free_item, { item });
  }
  if (r.kind === "amount") return fill(x.amount, { amount: money(r.value ?? 0) });
  return fill(x.percent, { n: r.value ?? 0 });
}

/** The customer text: "Every order from $10 = 1 stamp. 8 stamps = a free Mixed grill plate." */
export function programText(s: LoyaltySettings, itemName?: string | null, option?: string | null): string {
  const x = T().text;
  if (s.kind === "stamps") {
    const every = s.stampMin > 0 ? fill(x.cardEvery, { min: money(s.stampMin) }) : x.cardEveryAny;
    const reward = rewardText({ kind: s.cardRewardKind, value: s.cardRewardValue, itemName, option });
    return `${every} ${fill(x.cardReward, { n: s.stampsPerCard, reward })}`;
  }
  if (s.kind === "points") return fill(x.pointsEvery, { n: s.pointsPerUsd });
  return "";
}

/** The Live panel line after the name: "stamp card 7/8 · 1 reward ready" / "340 points". */
export function loyaltyLine(b: { kind: LoyaltyKind; stamps: number; perCard: number; points: number; ready: number }): string {
  const x = T().live;
  const parts: string[] = [];
  if (b.kind === "stamps") parts.push(fill(x.stamps, { n: b.stamps, of: b.perCard }));
  if (b.kind === "points") parts.push(plural(b.points, x.points));
  if (b.ready > 0) parts.push(plural(b.ready, x.ready));
  return parts.join(" · ");
}

/** Order types this shop has (dine-in only for restaurants with dine-in). */
export const shopOrderTypes = (dineIn: boolean): OrderType[] => (dineIn ? ORDER_TYPES : ["delivery", "pickup"]);

/** The form's values as strings (inputs). */
export type LoyaltyForm = {
  kind: LoyaltyKind;
  stampMin: string;
  stampsPerCard: string;
  cardRewardKind: RewardKind;
  cardRewardValue: string;
  cardRewardProductId: string;
  cardRewardVariantId: string;
  cardRewardDays: string;
  pointsPerUsd: string;
  earnTypes: OrderType[];
  useTypes: OrderType[];
  expiryMonths: string;
  rewards: RewardRow[];
};
export type RewardRow = {
  key: string;
  id: string | null;
  name: string;
  kind: RewardKind;
  value: string;
  productId: string;
  variantId: string;
  cost: string;
  minOrder: string;
  active: boolean;
};

const num = (x: string) => (x.trim() === "" ? null : Number(x.trim().replace(",", ".")));
const isInt = (n: number | null) => n !== null && Number.isInteger(n);

/** Checks the reward of a stamp card / points reward; null = fine. */
function rewardProblem(kind: RewardKind, value: string, productId: string, productIds: Set<string>): string | null {
  const e = T().errors;
  if (kind === "free_item") return productId && productIds.has(productId) ? null : e.item;
  const v = num(value);
  if (kind === "amount") return v !== null && Number.isFinite(v) && v > 0 && v <= 10000 ? null : e.amount;
  return v !== null && Number.isFinite(v) && v >= 1 && v <= 100 ? null : e.percent;
}

export type LoyaltyErrors = Partial<Record<string, string>>;

/**
 * Same checks as loyalty_save_settings (the server checks again). Returns field
 * errors (keys = form fields; "rewards.<i>" for a points reward) and, when fine,
 * the values to save.
 */
export function validateLoyalty(f: LoyaltyForm, ctx: { productIds: Set<string>; types: OrderType[] }):
  { errors: LoyaltyErrors; value?: { settings: Record<string, unknown>; rewards: Record<string, unknown>[] } } {
  const e = T().errors;
  const errors: LoyaltyErrors = {};
  const earn = f.earnTypes.filter((x) => ctx.types.includes(x));
  const use = f.useTypes.filter((x) => ctx.types.includes(x));
  if (earn.length === 0) errors.earnTypes = e.earn;
  if (use.length === 0) errors.useTypes = e.use;
  const months = num(f.expiryMonths);
  if (months !== null && (!isInt(months) || months < 1 || months > 120)) errors.expiryMonths = e.months;

  const min = num(f.stampMin) ?? 0;
  const perCard = num(f.stampsPerCard);
  const days = num(f.cardRewardDays);
  const rate = num(f.pointsPerUsd);
  if (f.kind === "stamps") {
    if (!Number.isFinite(min) || min < 0 || min > 100000) errors.stampMin = e.min;
    if (!isInt(perCard) || (perCard as number) < 2 || (perCard as number) > 30) errors.stampsPerCard = e.perCard;
    if (days !== null && (!isInt(days) || days < 1 || days > 3650)) errors.cardRewardDays = e.days;
    const p = rewardProblem(f.cardRewardKind, f.cardRewardValue, f.cardRewardProductId, ctx.productIds);
    if (p) errors.cardReward = p;
  }
  if (f.kind === "points" && (!isInt(rate) || (rate as number) < 1 || (rate as number) > 1000)) errors.pointsPerUsd = e.rate;

  if (f.rewards.length > MAX_POINTS_REWARDS) errors.rewards = e.tooMany;
  f.rewards.forEach((r, i) => {
    const name = r.name.trim();
    const cost = num(r.cost);
    const minOrder = num(r.minOrder) ?? 0;
    const p = !name || name.length > 60 ? e.name
      : /<\s*\/?\s*[a-z!]/i.test(name) ? e.html
      : rewardProblem(r.kind, r.value, r.productId, ctx.productIds)
      ?? (!isInt(cost) || (cost as number) < 1 || (cost as number) > 1000000 ? e.cost
        : !Number.isFinite(minOrder) || minOrder < 0 || minOrder > 100000 ? e.minOrder : null);
    if (p) errors[`rewards.${i}`] = p;
  });
  if (Object.keys(errors).length > 0) return { errors };

  return {
    errors,
    value: {
      settings: {
        kind: f.kind,
        stamp_min: min,
        stamps_per_card: perCard ?? 8,
        card_reward_kind: f.cardRewardKind,
        card_reward_value: f.cardRewardKind === "free_item" ? null : num(f.cardRewardValue),
        card_reward_product_id: f.cardRewardKind === "free_item" ? f.cardRewardProductId || null : null,
        card_reward_variant_id: f.cardRewardKind === "free_item" ? f.cardRewardVariantId || null : null,
        card_reward_days: days,
        points_per_usd: rate ?? 10,
        earn_types: earn,
        use_types: use,
        expiry_months: months,
      },
      rewards: f.rewards.map((r) => ({
        id: r.id,
        name: { en: r.name.trim() },
        kind: r.kind,
        value: r.kind === "free_item" ? null : num(r.value),
        product_id: r.kind === "free_item" ? r.productId : null,
        variant_id: r.kind === "free_item" ? r.variantId || null : null,
        cost: num(r.cost),
        min_order: num(r.minOrder) ?? 0,
        active: r.active,
      })),
    },
  };
}

/** Warnings shown before saving (the owner confirms). */
export function saveWarnings(saved: Pick<LoyaltyForm, "kind" | "stampsPerCard">, next: Pick<LoyaltyForm, "kind" | "stampsPerCard">): string[] {
  const w = T().warn;
  const k = T().kinds;
  const out: string[] = [];
  if (saved.kind !== next.kind && saved.kind !== "off") {
    out.push(next.kind === "off" ? fill(w.off, { from: k[saved.kind] }) : fill(w.kind, { from: k[saved.kind], to: k[next.kind] }));
  }
  if (next.kind === "stamps" && saved.kind === "stamps" && saved.stampsPerCard !== next.stampsPerCard) {
    out.push(fill(w.perCard, { n: next.stampsPerCard }));
  }
  return out;
}
