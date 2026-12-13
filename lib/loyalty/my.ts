import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { ip, myDevice } from "@/lib/storefront/my-orders";
import type { StoreProduct } from "@/lib/storefront/types";
import { unitPrice } from "@/lib/storefront/pricing";
import type { LoyaltyKind, LoyaltySettings, OrderType, RewardKind } from "./rules";
import type { RewardOption } from "./reward";

/** The customer's own loyalty (My orders → Rewards, checkout, table page). Server only, from the My orders cookie. */
export type MyHistoryRow = {
  at: string; kind: string; unit: "stamp" | "point"; qty: number; reason: string | null; order: string | null; table: boolean;
};
export type MyLoyalty = {
  kind: LoyaltyKind;
  settings: LoyaltySettings & { cardItem: string | null; cardOption: string | null };
  stamps: number;
  points: number;
  expiresAt: string | null;
  ready: RewardOption[];
  pointsRewards: RewardOption[];
  history: MyHistoryRow[];
  coming: string[];
};

type Row = Record<string, unknown>;
const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const types = (x: unknown) => (Array.isArray(x) ? x : []).filter((v): v is OrderType => v === "delivery" || v === "pickup" || v === "dine_in");
const ALL: OrderType[] = ["delivery", "pickup", "dine_in"];

function option(r: Row, points: boolean, products: StoreProduct[] | null): RewardOption {
  const productId = (r.product_id as string | null) ?? null;
  const variantId = (r.variant_id as string | null) ?? null;
  const p = productId && products ? products.find((x) => x.id === productId) ?? null : null;
  const v = p && variantId ? p.variants.find((x) => x.id === variantId) ?? null : null;
  const soldOut = !!p && (!!p.soldOutUntil || (variantId
    ? v?.stock === 0
    : p.variants.length > 0 ? p.variants.every((x) => x.stock === 0) : p.stock === 0));
  return {
    key: `${points ? "p" : "w"}:${r.id as string}`,
    pick: points ? { points: r.id as string } : { wallet: r.id as string },
    source: points ? "points" : ((r.source as RewardOption["source"]) ?? "card"),
    kind: r.kind as RewardKind,
    value: num(r.value),
    productId,
    variantId,
    item: (r.item as string | null) ?? null,
    option: (r.option as string | null) ?? null,
    name: ((r.name as Record<string, string> | null)?.en ?? null) || null,
    cost: points ? Number(r.cost) : null,
    minOrder: Number(r.min_order ?? 0),
    expiresAt: (r.expires_at as string | null) ?? null,
    itemState: r.kind !== "free_item" ? null : products === null ? "ok" : !p || (variantId && !v) ? "gone" : soldOut ? "sold_out" : "ok",
    itemTypes: p ? p.orderTypes : ALL,
    basePrice: p ? unitPrice(p, v) : null,
  };
}

/** Null = this phone did not open the My orders link (or the database said no). */
export async function getMyLoyalty(shopId: string, products: StoreProduct[] | null = null): Promise<MyLoyalty | null> {
  const device = await myDevice();
  const admin = createAdminClient();
  if (!device || !admin) return null;
  const { data, error } = await admin.rpc("loyalty_my", { p_shop_id: shopId, p_device: device, p_ip: await ip() });
  if (error || !data) return null;
  const d = data as Row;
  const s = (d.settings ?? {}) as Row;
  return {
    kind: (d.kind as LoyaltyKind) ?? "off",
    settings: {
      kind: (d.kind as LoyaltyKind) ?? "off",
      stampMin: Number(s.stamp_min ?? 0),
      stampsPerCard: Number(s.stamps_per_card ?? 8),
      cardRewardKind: (s.card_reward_kind as RewardKind) ?? "free_item",
      cardRewardValue: num(s.card_reward_value),
      cardRewardProductId: null,
      cardRewardVariantId: null,
      cardRewardDays: null,
      pointsPerUsd: Number(s.points_per_usd ?? 10),
      earnTypes: types(s.earn_types),
      useTypes: types(s.use_types),
      expiryMonths: null,
      cardItem: (s.card_item as string | null) ?? null,
      cardOption: (s.card_option as string | null) ?? null,
    },
    stamps: Number(d.stamps ?? 0),
    points: Number(d.points ?? 0),
    expiresAt: (d.expires_at as string | null) ?? null,
    ready: ((d.ready ?? []) as Row[]).map((r) => option(r, false, products)),
    pointsRewards: ((d.points_rewards ?? []) as Row[]).map((r) => option(r, true, products)),
    history: ((d.history ?? []) as Row[]).map((h) => ({
      at: h.at as string, kind: h.kind as string, unit: h.unit as "stamp" | "point", qty: Number(h.qty),
      reason: (h.reason as string | null) ?? null, order: (h.order as string | null) ?? null, table: h.table === true,
    })),
    coming: ((d.coming ?? []) as string[]).map(String),
  };
}

/** Is loyalty on for this shop (for the "open your link" box)? Server only. */
export async function loyaltyOn(shopId: string): Promise<boolean> {
  const admin = createAdminClient();
  if (!admin) return false;
  const { data } = await admin.from("shop_loyalty_settings").select("kind").eq("shop_id", shopId).maybeSingle();
  return !!data && data.kind !== "off";
}
