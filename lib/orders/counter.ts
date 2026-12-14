/**
 * Counter sale (Step 12 Part 4): the cash the customer hands over, in $ and / or LBP at the shop's rate, and the
 * change. The database (order_create) checks it again (P0010 cash_short) and keeps received / change / rate.
 */

/** "1,342,500" / "1 342 500" / "25.5" → a number; "" → null; anything else → NaN. */
export function readAmount(text: string): number | null {
  const s = text.trim().replace(/[\s,']/g, "");
  if (s === "") return null;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

export type CashResult = {
  paid: number | null; // in $ (null = nothing typed: the exact amount)
  change: number | null; // $ to give back
  changeLbp: number | null; // the same in LBP, rounded to the nearest 1,000
  missing: number; // $ still to pay
  problem: "number" | "noRate" | null;
};

const cents = (n: number) => Math.round(n * 100);

export function cashChange(total: number, usdText: string, lbpText: string, rate: number | null): CashResult {
  const usd = readAmount(usdText);
  const lbp = readAmount(lbpText);
  const bad = (problem: CashResult["problem"]): CashResult => ({ paid: null, change: null, changeLbp: null, missing: 0, problem });
  if (Number.isNaN(usd) || Number.isNaN(lbp)) return bad("number");
  if (lbp !== null && lbp > 0 && !(rate && rate > 0)) return bad("noRate");
  if ((usd ?? 0) === 0 && (lbp ?? 0) === 0) return { paid: null, change: null, changeLbp: null, missing: 0, problem: null };
  const paidCents = cents(usd ?? 0) + (lbp && rate ? cents(lbp / rate) : 0);
  const diff = paidCents - cents(total);
  if (diff < 0) return { paid: paidCents / 100, change: null, changeLbp: null, missing: -diff / 100, problem: null };
  const change = diff / 100;
  return { paid: paidCents / 100, change, changeLbp: rate ? Math.round((change * rate) / 1000) * 1000 : null, missing: 0, problem: null };
}

/** "1,342,500 LBP". */
export function formatLbp(n: number): string {
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n)} LBP`;
}
