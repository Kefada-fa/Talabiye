/**
 * place_order's clear refusals (Restaurant mode, migration 20261207100000):
 * the database raises SQLSTATE P0010 with a CODE as the message and the
 * details as JSON ({"item": "Burger", "group": "Bread"}). This turns them
 * into the customer's words (en.ts). Unknown codes → null (generic error).
 */
import { fill, t } from "../i18n";
import { money } from "../loyalty/rules";

export const ORDER_ERROR_STATE = "P0010";

const CODES = [
  "paused", "closed_now", "no_later", "slot_invalid", "slot_full", "dine_in_off", "table_number",
  "item_sold_out", "item_not_now", "addon_required", "addon_max", "addon_sold_out", "choices_changed",
  "deal_incomplete", "deal_item_unavailable", "deals_off", "area_choose", "area_invalid", "location_invalid", "dine_in_qr", "item_not_for_type", "whish_off",
  // Table rounds (10b+ Part B)
  "table_code_invalid", "table_paused", "device_blocked", "table_session_ended", "table_rounds_limit", "table_waiting_limit",
  // Loyalty rewards (10b++ Part 2)
  "reward_type", "reward_gone", "reward_points", "reward_min", "reward_item", "reward_signin", "reward_email", "reward_bill_taken", "email_bad",
  // Counter sale (Step 12 Part 4)
  "cash_short",
  // Blocked customer (Step 14.3) — neutral words, never says "blocked"
  "customer_blocked",
  // Editing an order (Step 12 Part 5)
  "edit_locked", "edit_empty", "edit_not_covered",
  // Exchange (Step 12 Part 7)
  "exchange_restaurant", "exchange_locked", "exchange_too_late", "exchange_no_returns", "exchange_no_items", "exchange_too_many", "exchange_open", "refund_none",
] as const;
export type OrderErrorCode = (typeof CODES)[number];

const when = new Intl.DateTimeFormat(t.locale, { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

/** "07:00" → "7:00". */
const short = (x: unknown) => (typeof x === "string" ? x.replace(/^0(\d)/, "$1") : "");

export function orderErrorText(code: string | undefined, details: string | null | undefined): string | null {
  if (!code || !(CODES as readonly string[]).includes(code)) return null;
  let p: Record<string, unknown> = {};
  try {
    const parsed: unknown = details ? JSON.parse(details) : {};
    if (parsed && typeof parsed === "object") p = parsed as Record<string, unknown>;
  } catch {
    // no details
  }
  const s = (k: string) => (typeof p[k] === "string" || typeof p[k] === "number" ? String(p[k]) : "");
  const e = t.checkout.orderErrors;
  switch (code as OrderErrorCode) {
    case "closed_now": {
      const opens = typeof p.opens === "string" ? Date.parse(p.opens) : NaN;
      const base = Number.isFinite(opens) ? fill(e.closedOpens, { when: when.format(opens) }) : e.closed;
      return p.later === true ? `${base} ${e.closedLater}` : base;
    }
    case "item_not_for_type":
      return fill(e.item_not_for_type, { item: s("item"), type: t.dish.types[p.type as "delivery" | "pickup" | "dine_in"] ?? s("type") });
    case "reward_min":
      return fill(e.reward_min, { min: money(Number(p.min ?? 0)) });
    case "cash_short":
      return fill(e.cash_short, { missing: money(Number(p.missing ?? 0)) });
    case "item_not_now":
      return fill(e.item_not_now, { item: s("item"), from: short(p.from), to: short(p.to) });
    default:
      return fill(e[code as Exclude<OrderErrorCode, "closed_now" | "item_not_now" | "item_not_for_type" | "reward_min" | "cash_short">], {
        item: s("item"), group: s("group"), max: s("max"), option: s("option"), step: s("step"), choice: s("choice"), place: s("place"),
        days: s("days"), name: s("name"), left: s("left"), number: s("number"),
      });
  }
}
