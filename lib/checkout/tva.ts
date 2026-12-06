/**
 * TVA (Lebanese VAT), every shop type. The SAME rule as the database
 * (private.tva_part + place_order v5, migration 20261209100000), which
 * decides the real amounts; this is for display (cart, checkout) and is
 * unit-tested with the same cases.
 *   - each line rounded to the cent (half up), then added up;
 *   - included in the price: amount × rate ÷ (100 + rate);
 *   - added on top:          amount × rate ÷ 100;
 *   - exempt items: 0; the delivery fee only when the shop says so;
 *     extra fees (gift wrap) and the table service charge are taxed.
 * Step 12b: with discount codes, TVA is worked out AFTER the discount.
 */
import { formatPrice, sumMoney } from "../format";
import { fill, t } from "../i18n";

export type ShopTva = {
  rate: number; // 0–30
  included: boolean; // prices already include TVA (default)
  onDelivery: boolean;
  number: string | null; // shop TVA number (receipts / checks)
};

/** The TVA part of one amount (rounded to the cent, half up). */
export function tvaPart(amount: number, rate: number, included: boolean): number {
  if (!(amount > 0) || !(rate > 0)) return 0;
  const cents = Math.round(amount * 100);
  // Small nudge so 2.5 cents (float 2.4999…) rounds up like Postgres.
  const part = included ? (cents * rate) / (100 + rate) : (cents * rate) / 100;
  return Math.round(part + 1e-9) / 100;
}

export type TvaResult = {
  amount: number; // all TVA in the order
  items: number; // TVA of the item lines only (never sales / profit)
  added: number; // added to the total (0 when the prices include it)
};

/** The order's TVA: lines (exempt = 0) + delivery fee (if taxed) + extra fees. */
export function orderTva(
  tva: ShopTva | null,
  o: { lines: { total: number; exempt: boolean }[]; delivery?: number; fees?: number[] },
): TvaResult | null {
  if (!tva) return null;
  const items = sumMoney(o.lines.map((l) => (l.exempt ? 0 : tvaPart(l.total, tva.rate, tva.included))));
  const other = [tva.onDelivery ? tvaPart(o.delivery ?? 0, tva.rate, tva.included) : 0, ...(o.fees ?? []).map((f) => tvaPart(f, tva.rate, tva.included))];
  const amount = sumMoney([items, ...other]);
  return { amount, items, added: tva.included ? 0 : amount };
}

/** "11" / "5.5" (no trailing zeros). */
const pct = (rate: number) => String(Math.round(rate * 100) / 100);

/** The label: "TVA 11% (included)" / "TVA 11%". */
export function tvaLabel(rate: number, included: boolean): string {
  return fill(included ? t.tva.lineIncluded : t.tva.line, { rate: pct(rate) });
}

/** The amount: "$2.78" (included) / "+$3.08" (on top). */
export function tvaValue(amount: number, included: boolean): string {
  return included ? formatPrice(amount) : `+${formatPrice(amount)}`;
}
