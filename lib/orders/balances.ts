/*
 * Delivery balances (Step 11 B3): what a delivery company owes the shop.
 * The same rules as private.balance_line / company_collect in the database
 * (which has the final say). Pure, unit-tested.
 */
/** "none" in addresses = orders handed to a company that wasn't on the list. */
export const NO_COMPANY = "none";

export type BalanceOrder = {
  stage: string | null;
  status: string;
  total: number;
  deposit: { status: string; amount: number };
  companyFee: number | null;
  returnFee: number | null;
  /**
   * Items-only Whish order (delivery company shops): the company collects only the delivery fee
   * (courierFee — its own, "keep it"); Due to you = that fee − the company's fee (normally $0;
   * free delivery = a minus line, the shop owes the company's fee).
   */
  itemsOnlyWhish?: boolean;
  courierFee?: number | null;
  /** Money already paid before an edit raised the total (orders.paid_amount): never collected again. */
  paidBefore?: number | null;
};
export type BalanceLine = { kind: "delivered" | "returned"; collect: number; fee: number; due: number };

const cents = (n: number) => Math.round(n * 100) / 100 || 0; // never -0

/** Collect from the customer (0 when already paid; minus a paid deposit). */
export function toCollectFromCustomer(o: Pick<BalanceOrder, "status" | "total" | "deposit" | "itemsOnlyWhish" | "courierFee" | "paidBefore">): number {
  if (o.itemsOnlyWhish) return cents(Math.max(0, o.courierFee ?? 0));
  if (o.status === "paid") return 0;
  const dep = o.deposit.status === "paid" ? o.deposit.amount : 0;
  return cents(Math.max(0, o.total - dep - (o.paidBefore ?? 0)));
}

/**
 * One order's line: delivered = collect − company fee (negative when the
 * customer paid by Whish = "You owe $X"); returned = minus the return fee.
 */
export function balanceLine(o: BalanceOrder): BalanceLine | null {
  if (o.stage === "returned") {
    const fee = cents(o.returnFee ?? 0);
    return { kind: "returned", collect: 0, fee, due: cents(-fee) };
  }
  if (o.stage === "delivered") {
    const collect = toCollectFromCustomer(o);
    const fee = cents(o.companyFee ?? 0);
    return { kind: "delivered", collect, fee, due: cents(collect - fee) };
  }
  return null;
}

export function balanceTotals(lines: BalanceLine[]): { collect: number; fee: number; due: number } {
  let collect = 0, fee = 0, due = 0;
  for (const l of lines) { collect += l.collect; fee += l.fee; due += l.due; }
  return { collect: cents(collect), fee: cents(fee), due: cents(due) };
}

/** A received amount different from the expected total needs a note. */
export const needsNote = (expected: number, received: number): boolean => cents(expected) !== cents(received);

/** "", "3", "3.5" → a fee (0–1000, cents) or null (empty); undefined = not valid. */
export function parseFee(raw: string): number | null | undefined {
  const s = raw.trim().replace(",", ".");
  if (s === "") return null;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 1000 ? n : undefined;
}

/** Only an owner, the same Beirut day, not yet in the cash box, not already undone. */
export function canUndoCollection(
  k: { createdAt: string; deletedAt: string | null; posted: boolean },
  isOwner: boolean,
  now: Date = new Date(),
): boolean {
  if (!isOwner || k.deletedAt || k.posted) return false;
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Beirut" });
  return day(new Date(k.createdAt)) === day(now);
}
