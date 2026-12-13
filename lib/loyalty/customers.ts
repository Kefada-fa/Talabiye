import { fill, plural, t } from "@/lib/i18n";
import type { Localized } from "@/lib/i18n/owner-text";
import { msgLang, type MsgLang } from "@/lib/whatsapp-messages";
import { money, type LoyaltyKind, type RewardKind } from "./rules";

/*
 * Settings → Loyalty → "Customers with rewards" (Part 3): the rows (from loyalty_customers), the
 * history (loyalty_customer_history) and the WhatsApp message in the CUSTOMER's language (EN / AR,
 * like the order messages). Pure: unit-tested.
 */
export type LoyaltyRewardLabel = { kind: RewardKind; value: number | null; item: string | null; option: string | null; name: string | null; expiresAt: string | null };
export type LoyaltyCustomer = {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  lang: MsgLang;
  stamps: number;
  points: number;
  ready: number;
  readyValue: number;
  rewards: LoyaltyRewardLabel[];
  lastOrderAt: string | null;
  orders: number;
};
export type LoyaltyCustomers = { kind: LoyaltyKind; perCard: number; customers: LoyaltyCustomer[] };

export type HistoryLine = { at: string; kind: string; unit: "stamp" | "point"; qty: number; balance: number; reason: string | null; by: string | null; order: string | null; table: boolean };
export type HistoryReward = LoyaltyRewardLabel & { at: string; state: string; source: string; usedAt: string | null; usedAmount: number | null; order: string | null };
export type LoyaltyHistory = { lines: HistoryLine[]; rewards: HistoryReward[] };

type Row = Record<string, unknown>;
const str = (x: unknown) => (typeof x === "string" && x !== "" ? x : null);
const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const rows = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);
const localName = (x: unknown): string | null => {
  if (!x || typeof x !== "object") return str(x);
  const l = x as Localized;
  return str(l.en) ?? str(l.ar) ?? str(l.fr);
};

function readLabel(r: Row): LoyaltyRewardLabel {
  return {
    kind: (r.kind as RewardKind) ?? "amount",
    value: num(r.value),
    item: str(r.item),
    option: str(r.option),
    name: localName(r.name),
    expiresAt: str(r.expires_at),
  };
}

export function readCustomers(v: unknown): LoyaltyCustomers {
  const o = (v ?? {}) as Row;
  const kind = o.kind === "stamps" || o.kind === "points" ? o.kind : "off";
  return {
    kind,
    perCard: Number(o.per_card ?? 8),
    customers: rows(o.customers).map((c) => ({
      id: String(c.id),
      email: String(c.email ?? ""),
      name: str(c.name),
      phone: str(c.phone),
      lang: msgLang(c.language),
      stamps: Number(c.stamps ?? 0),
      points: Number(c.points ?? 0),
      ready: Number(c.ready ?? 0),
      readyValue: Number(c.ready_value ?? 0),
      rewards: rows(c.ready_labels).map(readLabel),
      lastOrderAt: str(c.last_order_at),
      orders: Number(c.orders ?? 0),
    })),
  };
}

export function readHistory(v: unknown): LoyaltyHistory {
  const o = (v ?? {}) as Row;
  return {
    lines: rows(o.lines).map((l) => ({
      at: String(l.at),
      kind: String(l.kind),
      unit: l.unit === "point" ? "point" : "stamp",
      qty: Number(l.qty ?? 0),
      balance: Number(l.balance ?? 0),
      reason: str(l.reason),
      by: str(l.by),
      order: str(l.order),
      table: l.table === true,
    })),
    rewards: rows(o.rewards).map((r) => ({
      ...readLabel(r),
      at: String(r.at),
      state: String(r.state),
      source: String(r.source),
      usedAt: str(r.used_at),
      usedAmount: num(r.used_amount),
      order: str(r.order),
    })),
  };
}

/** "Free Fries", "$5.00 off", "10% off" — in English (back office) or Arabic (the customer's message). */
export function rewardLabel(r: Pick<LoyaltyRewardLabel, "kind" | "value" | "item" | "option" | "name">, lang: MsgLang = "en"): string {
  if (r.name) return r.name;
  const item = r.option ? `${r.item ?? ""} (${r.option})` : r.item ?? "";
  if (lang === "ar") {
    if (r.kind === "free_item") return `${item} مجاناً`;
    if (r.kind === "amount") return `خصم ${money(r.value ?? 0)}`;
    return `خصم ${r.value ?? 0}%`;
  }
  const x = t.loyalty.title;
  if (r.kind === "free_item") return fill(x.free, { item });
  if (r.kind === "amount") return fill(x.amount, { amount: money(r.value ?? 0) });
  return fill(x.percent, { n: r.value ?? 0 });
}

/** "2 rewards ready · 5 of 8 stamps" / "120 points" (back office list). */
export function progressText(c: Pick<LoyaltyCustomer, "stamps" | "points">, kind: LoyaltyKind, perCard: number): string | null {
  const L = t.backoffice.loyalty.customers;
  if (kind === "stamps") return fill(L.stamps, { n: c.stamps, of: perCard });
  if (kind === "points") return plural(c.points, L.points);
  return null;
}

/**
 * The WhatsApp message to the customer, in THEIR language (the latest order's): ready rewards first,
 * otherwise how far they are; always ends with the shop's My account link (they sign in there).
 */
export function rewardsMessage(c: Pick<LoyaltyCustomer, "name" | "lang" | "stamps" | "points" | "rewards">, p: { shop: string; kind: LoyaltyKind; perCard: number; link: string }): string {
  const name = c.name?.trim() || null;
  const list = c.rewards.map((r) => rewardLabel(r, c.lang)).join(c.lang === "ar" ? "، " : ", ");
  if (c.lang === "ar") {
    const hi = name ? `مرحباً ${name}!` : "مرحباً!";
    if (c.rewards.length > 0) return `${hi} لديك ${c.rewards.length === 1 ? "مكافأة جاهزة" : `${c.rewards.length} مكافآت جاهزة`} في ${p.shop}: ${list}. استخدمها في طلبك القادم: ${p.link}`;
    if (p.kind === "stamps") return `${hi} لديك ${c.stamps} من ${p.perCard} طوابع في ${p.shop}. بقي ${Math.max(p.perCard - c.stamps, 0)} للحصول على مكافأتك: ${p.link}`;
    return `${hi} لديك ${c.points} نقطة في ${p.shop}: ${p.link}`;
  }
  const M = t.backoffice.loyalty.customers.msg;
  const hi = name ? fill(M.hiName, { name }) : M.hi;
  if (c.rewards.length > 0) return `${hi} ${plural(c.rewards.length, M.ready, { shop: p.shop, list })} ${plural(c.rewards.length, M.use, { link: p.link })}`;
  if (p.kind === "stamps") return `${hi} ${fill(M.stamps, { n: c.stamps, of: p.perCard, shop: p.shop, left: Math.max(p.perCard - c.stamps, 0) })} ${p.link}`;
  return `${hi} ${plural(c.points, M.points, { shop: p.shop })} ${p.link}`;
}
