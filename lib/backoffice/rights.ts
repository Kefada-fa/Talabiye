/**
 * What a shop member may do. SAME rule as private.can(shop, action) in the DB, which decides for real
 * (every function calls private.require_right). The app uses this copy only to hide buttons.
 * Temporary rule: prices, discounts and delivery fees = owners; everything else = owners + staff.
 * Later an owner setting per shop replaces the rule in BOTH places; callers don't change.
 */
export const RIGHT_ACTIONS = [
  "create_order", "edit_order", "change_price", "give_discount", "change_delivery_fee", "exchange", "refund",
  // Step 13: invoices. invoice_settings_edit follows the rest of Settings (owners) until the owner setting exists.
  "invoice_settings_view", "invoice_settings_edit", "invoice_share", "invoice_print", "invoice_download", "email_resend",
  "packing_print",
  // Step 14: customers, back in stock, settings search — each its own name (every member for now).
  "customers_view", "customers_contact_view", "customers_export", "customer_note_edit", "customer_link", "customer_block",
  "back_in_stock_view", "settings_search",
] as const;
export type RightAction = (typeof RIGHT_ACTIONS)[number];
export type MemberRole = "owner" | "staff";

const OWNERS_ONLY: readonly RightAction[] = ["change_price", "give_discount", "change_delivery_fee", "invoice_settings_edit"];

export function can(role: MemberRole | null | undefined, action: RightAction): boolean {
  if (role !== "owner" && role !== "staff") return false;
  return role === "owner" || !OWNERS_ONLY.includes(action);
}
