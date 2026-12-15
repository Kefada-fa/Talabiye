import { whishDue } from "./whish-split";

/**
 * Step 12 Part 5: editing an open order (Live → order → "Edit order"). The SAME rules as public.order_edit
 * (migration 20270103140000); the database decides, this only shows them on screen.
 */

/** Stages before the order leaves the shop. */
export const EDIT_STAGES = ["new", "confirmed", "preparing", "ready"] as const;

/** Only before the hand-over: not finished, not a table round, not handed to a driver / company. */
export function canEditOrder(o: {
  status: string;
  stage: string | null;
  tableRound: boolean;
  handedOver: boolean;
  balanceOpen: boolean;
  /** An exchange order keeps its credit as it was made (Step 12 Part 7). */
  exchange?: boolean;
}): boolean {
  return (
    !o.tableRound &&
    !o.exchange &&
    !o.handedOver &&
    !o.balanceOpen &&
    ["unconfirmed", "pending", "paid"].includes(o.status) &&
    o.stage !== null &&
    (EDIT_STAGES as readonly string[]).includes(o.stage)
  );
}

const cents = (n: number) => Math.round(n * 100);

/**
 * Money already received and the new total → what the customer still owes / what the shop owes back.
 * Received = a PAID order's total (+ a refund already owed), or what was paid before an earlier edit (+ a paid
 * deposit). Nothing received (cash on delivery not paid yet) = nothing to show.
 */
export function editMoney(
  o: { status: string; total: number; refundOwed: number | null; paidBefore: number | null; depositPaid: number },
  newTotal: number,
): { owes: number; refund: number } | null {
  const received =
    o.status === "paid" ? cents(o.total) + cents(o.refundOwed ?? 0)
    : o.paidBefore !== null ? cents(o.paidBefore) + cents(o.depositPaid)
    : null;
  if (received === null) return null;
  const diff = cents(newTotal) - received;
  return diff > 0 ? { owes: diff / 100, refund: 0 } : { owes: 0, refund: diff === 0 ? 0 : -diff / 100 };
}

/**
 * Edit Review (S12-2): the SHOP's new total and what the customer owes, with the SAME Whish helper as the order panel.
 * Items-only Whish: the delivery fee is the driver's (cash), so it is neither in the shop total nor in the Whish amount.
 */
export function editReview(
  o: { status: string; total: number; refundOwed: number | null; paidBefore: number | null; depositPaid: number; courier: boolean },
  screenTotal: number,
  fee: number,
): { shopTotal: number; owes: number; refund: number; whish: number; cashFee: number } | null {
  const shopTotal = o.courier ? Math.round((screenTotal - fee) * 100) / 100 : screenTotal;
  const m = editMoney(o, shopTotal);
  if (!m) return null;
  const due = m.owes > 0
    ? whishDue({ payment: "whish", itemsOnly: o.courier, shopTotal, courierFee: o.courier ? fee : null, deliveryFee: fee,
        depositPaid: Math.round((shopTotal - m.owes) * 100) / 100 })
    : null;
  return { shopTotal, owes: m.owes, refund: m.refund, whish: due ? due.amount : 0, cashFee: due ? due.cashFee : 0 };
}

/** "Customer owes $X" on an order that went back to pending after an edit (null = nothing owed that way). */
export function owedAfterEdit(o: { status: string; total: number; paidBefore: number | null; depositPaid: number }): number | null {
  if (o.status === "paid" || o.paidBefore === null) return null;
  const left = cents(o.total) - cents(o.paidBefore) - cents(o.depositPaid);
  return left > 0 ? left / 100 : null;
}
