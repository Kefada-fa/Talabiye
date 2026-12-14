import "server-only";
import { createClient } from "@/lib/supabase/server";
import { shopUrl } from "@/lib/storefront/shop-url";
import type { LoyaltyKind, LoyaltySettings, OrderType, PointsReward, RewardKind } from "./rules";
import type { GameKind, PrizeKind } from "./game";

export type LoyaltyProduct = {
  id: string; name: string;
  /** The option type name(s) ("Size", "Size / Color"); null = no options. */
  optionName: string | null;
  /** Each option with today's price (own price, else the sale price while it runs, else the price). */
  variants: { id: string; label: string; price: number }[];
};
export type LoyaltyMonth = {
  rewardsUsed: number; rewardsValue: number; prizes: number; prizesValue: number; customers: number; cameBackPct: number | null;
};
export type GamePrizeData = {
  id: string; label: string; kind: PrizeKind; value: number | null; productId: string | null; variantId: string | null;
  chance: number; monthMax: number | null; active: boolean;
};
export type GameData = {
  kind: GameKind; types: OrderType[]; min: number; days: number; budget: number | null; prizeDays: number | null; prizeMin: number;
  prizes: GamePrizeData[];
};
export type LoyaltyData = {
  settings: LoyaltySettings | null;   // null for staff (owners only)
  rewards: PointsReward[];
  products: LoyaltyProduct[];
  dineIn: boolean;
  month: LoyaltyMonth | null;
  /** The game after an order (owners only; null for staff). */
  game: GameData | null;
  /** For the Customers tab's WhatsApp message: the shop's name + its My account address. */
  shop: { name: string; accountLink: string };
};

type Row = Record<string, unknown>;
const n = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const types = (x: unknown) => (Array.isArray(x) ? x : []).filter((v): v is OrderType => v === "delivery" || v === "pickup" || v === "dine_in");

export function readLoyaltySettings(r: Row): LoyaltySettings {
  return {
    kind: (r.kind as LoyaltyKind) ?? "off",
    stampMin: Number(r.stamp_min ?? 0),
    stampsPerCard: Number(r.stamps_per_card ?? 8),
    cardRewardKind: (r.card_reward_kind as RewardKind) ?? "free_item",
    cardRewardValue: n(r.card_reward_value),
    cardRewardProductId: (r.card_reward_product_id as string | null) ?? null,
    cardRewardVariantId: (r.card_reward_variant_id as string | null) ?? null,
    cardRewardDays: n(r.card_reward_days),
    pointsPerUsd: Number(r.points_per_usd ?? 10),
    earnTypes: types(r.earn_types),
    useTypes: types(r.use_types),
    expiryMonths: n(r.expiry_months),
  };
}

/** Settings → Loyalty. Owners get everything; staff only what the Customers tab needs (Part 3). */
export async function getLoyaltyData(shopId: string, isOwner: boolean, shopInfo: { name: string; slug: string }): Promise<LoyaltyData> {
  const supabase = await createClient();
  const shop = { name: shopInfo.name, accountLink: shopUrl(shopInfo.slug, "/account") };
  const rest = supabase.from("shop_restaurant_settings").select("restaurant_on, dine_in_on").eq("shop_id", shopId).maybeSingle();
  if (!isOwner) {
    const { data: r } = await rest;
    return { settings: null, rewards: [], products: [], dineIn: !!(r?.restaurant_on && r?.dine_in_on), month: null, shop, game: null };
  }
  const [s, rw, pr, r, m, gp] = await Promise.all([
    supabase.from("shop_loyalty_settings").select("*").eq("shop_id", shopId).maybeSingle(),
    supabase.from("loyalty_rewards").select("id, name, kind, value, product_id, variant_id, cost, min_order, active").eq("shop_id", shopId).order("position"),
    supabase.from("products").select("id, name, kind, price, sale_price, sale_ends_at, product_variants (id, label, sort_order, price_override), product_option_types (name, position)").eq("shop_id", shopId).order("name"),
    rest,
    supabase.rpc("loyalty_month", { p_shop_id: shopId }),
    supabase.from("game_prizes").select("id, label, kind, value, product_id, variant_id, chance, month_max, active").eq("shop_id", shopId).order("position"),
  ]);
  const st = (s.data ?? {}) as Row;
  const month = m.data as Row | null;
  return {
    settings: s.data ? readLoyaltySettings(s.data as Row) : null,
    rewards: ((rw.data ?? []) as Row[]).map((x) => ({
      id: x.id as string,
      name: ((x.name as Record<string, string> | null)?.en ?? "") as string,
      kind: x.kind as RewardKind,
      value: n(x.value),
      productId: (x.product_id as string | null) ?? null,
      variantId: (x.variant_id as string | null) ?? null,
      cost: Number(x.cost),
      minOrder: Number(x.min_order ?? 0),
      active: x.active !== false,
    })),
    products: ((pr.data ?? []) as Row[])
      .filter((p) => p.kind !== "deal")
      .map((p) => {
        const onSale = p.sale_price !== null && Number(p.sale_price) > 0 && Number(p.sale_price) < Number(p.price)
          && (!p.sale_ends_at || new Date(p.sale_ends_at as string).getTime() > Date.now());
        const base = Number(onSale ? p.sale_price : p.price);
        const types = ((p.product_option_types ?? []) as Row[]).sort((a, b) => Number(a.position) - Number(b.position));
        return {
          id: p.id as string,
          name: p.name as string,
          optionName: types.length ? types.map((x) => x.name as string).join(" / ") : null,
          variants: ((p.product_variants ?? []) as Row[])
            .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
            .map((v) => ({ id: v.id as string, label: v.label as string, price: v.price_override === null ? base : Number(v.price_override) })),
        };
      }),
    dineIn: !!(r.data?.restaurant_on && r.data?.dine_in_on),
    month: month ? {
      rewardsUsed: Number(month.rewards_used ?? 0), rewardsValue: Number(month.rewards_value ?? 0),
      prizes: Number(month.prizes ?? 0), prizesValue: Number(month.prizes_value ?? 0),
      customers: Number(month.customers ?? 0), cameBackPct: n(month.came_back_pct),
    } : null,
    shop,
    game: {
      kind: (st.game_kind as GameKind) ?? "off",
      types: types(st.game_types ?? ["delivery", "pickup", "dine_in"]),
      min: Number(st.game_min ?? 0),
      days: Number(st.game_days ?? 3),
      budget: n(st.game_budget === undefined ? 150 : st.game_budget),
      prizeDays: n(st.prize_days === undefined ? 30 : st.prize_days),
      prizeMin: Number(st.prize_min ?? 0),
      prizes: ((gp.data ?? []) as Row[]).map((x) => ({
        id: x.id as string,
        label: ((x.label as Record<string, string> | null)?.en ?? "") as string,
        kind: x.kind as PrizeKind,
        value: n(x.value),
        productId: (x.product_id as string | null) ?? null,
        variantId: (x.variant_id as string | null) ?? null,
        chance: Number(x.chance ?? 0),
        monthMax: n(x.month_max),
        active: x.active !== false,
      })),
    },
  };
}

/** The Live panel's line: "stamp card 7/8 · 1 reward ready" (members). */
export type LoyaltyBrief = { kind: LoyaltyKind; stamps: number; perCard: number; points: number; ready: number };
export async function getLoyaltyBrief(orderId: string): Promise<LoyaltyBrief | null> {
  const { data } = await (await createClient()).rpc("loyalty_brief", { p_order_id: orderId });
  const b = data as Row | null;
  if (!b) return null;
  return { kind: b.kind as LoyaltyKind, stamps: Number(b.stamps ?? 0), perCard: Number(b.per_card ?? 8), points: Number(b.points ?? 0), ready: Number(b.ready ?? 0) };
}
