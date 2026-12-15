/**
 * The kitchen's "Changed" line = items only (S12-1). Same rule as private.kitchen_text: drops " @ $12.00" and the
 * money parts (Delivery fee, Discount, Total, Customer owes, Refund owed, Reward removed, Address, Notes) — also for
 * notes saved before the fix.
 */
export function kitchenChangeText(note: string): string {
  return note.split(" · ").map((block) => block.split("; ")
    .filter((p) => !/^(Changed: )?(Delivery fee|Discount|Total|Customer owes|Refund owed|Reward removed|Address|Notes changed)/i.test(p))
    .map((p) => p.replace(/ @ \$[0-9.,]+/g, "").trim())
    .join("; ")).filter((b) => b !== "" && b !== "Changed:").join(" · ");
}
