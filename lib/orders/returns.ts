/*
 * Returned / failed deliveries (Step 11 B2): the reasons and what each one
 * does — the database (order_return) has the final say. Pure, unit-tested.
 */
export const RETURN_REASONS = ["refused_door", "no_answer", "wrong_address", "damaged", "other"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export const isReturnReason = (x: unknown): x is ReturnReason => typeof x === "string" && (RETURN_REASONS as readonly string[]).includes(x);

/** "Put items back in stock" starts ticked — except for damaged items. */
export const restockDefault = (r: ReturnReason): boolean => r !== "damaged";

/** Refused at the door and No answer go on the phone's refusal record. */
export const countsAsRefusal = (r: ReturnReason): boolean => r === "refused_door" || r === "no_answer";

/** Which orders can come back: delivery orders on their way or delivered, not cancelled / refused. */
export const canReturn = (o: { method: string; stage: string | null; status: string }): boolean =>
  o.method === "delivery" && ["in_transit", "out_for_delivery", "delivered"].includes(o.stage ?? "") && (o.status === "pending" || o.status === "paid");

/**
 * What happens to the money: a paid order stays paid and the shop owes a
 * refund (Step 12); an unpaid one becomes refused / cancelled and a paid
 * deposit stays with the shop.
 */
export function returnOutcome(
  o: { status: string; total: number; deposit: { status: string; amount: number } },
  r: ReturnReason,
): { status: "paid" | "refused" | "cancelled"; refundOwed: number | null; depositKept: number | null } {
  if (o.status === "paid") return { status: "paid", refundOwed: o.total, depositKept: null };
  return {
    status: countsAsRefusal(r) ? "refused" : "cancelled",
    refundOwed: null,
    depositKept: o.deposit.status === "paid" && o.deposit.amount > 0 ? o.deposit.amount : null,
  };
}
