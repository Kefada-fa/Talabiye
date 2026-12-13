"use server";

import { t } from "@/lib/i18n";
import { normalizeLebanesePhone } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug, isValidSlug } from "@/lib/storefront/data";
import { checkFormToken } from "@/lib/checkout/form-token";
import { parseCart } from "@/lib/checkout/cart-input";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";
import { clearTableCookie, getTableMode, saveTableCookie } from "@/lib/restaurant/table-session";
import type { TableBillView } from "@/lib/restaurant/table-bill";
import { readBillView } from "@/lib/restaurant/table-bill";
import { accountToken } from "@/lib/account/session";
import type { RewardPick } from "@/lib/loyalty/reward";

/**
 * Table mode (10b+ Part B). Everything here goes through the signed table
 * cookie (which phone, which table code, which bill) and server-only
 * database functions — the browser never names a table or a bill itself.
 */
export type RoundState = {
  error: string | null;
  ended?: boolean;
  done?: { orderId: string; round: number; held: boolean; table: string };
  stockProblems?: { productId: string; variantId: string | null; available: number }[];
  priceChanges?: { key: string | null; productId: string; variantId: string | null; newPrice: number; listPrice: number }[];
};

const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};

function friendly(error: { code?: string; message?: string; details?: string | null }): string {
  if (error.code === ORDER_ERROR_STATE) return orderErrorText(error.message, error.details) ?? t.table.errors.generic;
  if (error.code === "P0001" && error.message) return error.message;
  if (error.code === "22023") return t.table.errors.phone;
  console.error("[table] place_order failed:", error);
  return t.table.errors.generic;
}

type RoundReply =
  | { ok: true; order_id: string; table: { bill_id: string; round_no: number; held: boolean; table: string } }
  | {
      ok: false;
      message: string;
      stock_problems: { product_id: string; variant_id: string | null; available: number }[];
      price_changes?: { product_id: string; variant_id: string | null; new_price: number; list_price: number; line?: number }[];
    };

/** "Send to the kitchen": this round → place_order (table path). */
export async function sendRoundAction(_prev: RoundState, formData: FormData): Promise<RoundState> {
  const slug = text(formData, "slug");
  if (!isValidSlug(slug)) return { error: t.table.errors.generic };
  // Same spam checks as the checkout: honeypot + "page shown at least 4 s ago".
  if (text(formData, "website") !== "") return { error: t.table.errors.generic };
  const check = checkFormToken(text(formData, "form_token"), Date.now());
  if (check === "too_fast") return { error: t.checkout.errors.tooFast };
  if (check === "expired") return { error: t.checkout.errors.expired };
  if (check !== "ok") return { error: t.table.errors.generic };

  const shop = await getShopBySlug(slug);
  if (!shop) return { error: t.table.errors.generic };
  const mode = await getTableMode(shop);
  if (mode?.state !== "on") return { error: t.checkout.orderErrors.table_session_ended, ended: true };
  if (mode.paused) return { error: t.table.paused };

  const name = text(formData, "name");
  const rawPhone = text(formData, "phone");
  const phone = rawPhone ? normalizeLebanesePhone(rawPhone) : null;
  const notes = text(formData, "notes");
  const language = text(formData, "language");
  if (name.length > 40 || notes.length > 500) return { error: t.checkout.errors.tooLong };
  if (rawPhone && !phone) return { error: t.table.errors.phone };
  const cart = parseCart(formData.get("cart"));
  if (!cart) return { error: t.checkout.errors.emptyCart };

  const admin = createAdminClient();
  if (!admin) return { error: t.checkout.errors.notConfigured };
  const tok = mode.token;
  const { data, error } = await admin.rpc("place_order", {
    p_shop_slug: slug,
    p_customer_name: name,
    p_customer_phone: phone ?? "",
    p_method: "dine_in",
    p_governorate: null,
    p_district: null,
    p_city: null,
    p_neighbourhood: null,
    p_street: null,
    p_details: null,
    p_notes: notes || null,
    p_items: cart.items,
    p_policy_accepted: false,
    p_extras: {
      table_code: tok.code,
      device: tok.device,
      bill_id: tok.bill,
      language: ["en", "ar", "fr"].includes(language) ? language : "en",
    },
  });
  if (error) {
    const ended = error.code === ORDER_ERROR_STATE && (error.message === "table_session_ended" || error.message === "table_code_invalid");
    if (ended) await clearTableCookie(shop.base);
    return { error: friendly(error), ended };
  }
  const reply = data as RoundReply;
  if (!reply.ok) {
    return {
      error: reply.message,
      stockProblems: reply.stock_problems.map((p) => ({ productId: p.product_id, variantId: p.variant_id, available: p.available })),
      priceChanges: (reply.price_changes ?? []).map((p) => ({
        key: typeof p.line === "number" ? (cart.keys[p.line] ?? null) : null,
        productId: p.product_id,
        variantId: p.variant_id,
        newPrice: Number(p.new_price),
        listPrice: Number(p.list_price),
      })),
    };
  }
  // A customer signed in to My account on this phone joins the bill (it earns when the bill closes).
  const acct = await accountToken();
  if (acct) await admin.rpc("table_link_account", { p_bill: reply.table.bill_id, p_token: acct });
  // This phone now belongs to that bill (its session ends when the bill closes).
  await saveTableCookie(shop.base, { ...tok, bill: reply.table.bill_id, table: reply.table.table, at: Date.now() });
  return { error: null, done: { orderId: reply.order_id, round: reply.table.round_no, held: reply.table.held, table: reply.table.table } };
}

/** The table's bill for this phone (polled by the bill page / waiting screen). */
export async function tableBillAction(slug: string): Promise<{ ended: true } | { ended: false; bill: TableBillView | null }> {
  if (!isValidSlug(slug)) return { ended: true };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ended: true };
  const mode = await getTableMode(shop);
  if (mode?.state !== "on") {
    if (mode?.state === "ended") await clearTableCookie(shop.base);
    return { ended: true };
  }
  const tok = mode.token;
  if (!tok.bill) return { ended: false, bill: null };
  const admin = createAdminClient();
  if (!admin) return { ended: false, bill: null };
  const { data, error } = await admin.rpc("table_bill_view", { p_slug: slug, p_bill: tok.bill, p_device: tok.device });
  if (error) {
    console.error("[table] table_bill_view failed:", error.message);
    return { ended: false, bill: null };
  }
  const bill = readBillView(data);
  if (!bill) {
    await clearTableCookie(shop.base);
    return { ended: true };
  }
  // The loyalty reward on this bill (a discount already in the total).
  const { data: rw } = await admin.from("table_bills").select("reward_label, reward_amount").eq("id", bill.billId).eq("shop_id", shop.id).maybeSingle();
  bill.reward = rw?.reward_label ? { label: rw.reward_label as string, amount: Number(rw.reward_amount) } : null;
  // A moved / merged bill: the cookie follows it.
  if (bill.billId !== tok.bill || bill.table !== tok.table) await saveTableCookie(shop.base, { ...tok, bill: bill.billId, table: bill.table, at: tok.at });
  return { ended: false, bill };
}

/** "Call waiter" / "Ask for the bill" (+ optional phone for a WhatsApp copy). */
export async function tableCallAction(slug: string, what: "waiter" | "bill", rawPhone?: string): Promise<{ ok: boolean; error?: string }> {
  if (!isValidSlug(slug) || (what !== "waiter" && what !== "bill")) return { ok: false, error: t.table.errors.generic };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: t.table.errors.generic };
  const mode = await getTableMode(shop);
  if (mode?.state !== "on") return { ok: false, error: t.checkout.orderErrors.table_session_ended };
  const phone = rawPhone && rawPhone.trim() ? normalizeLebanesePhone(rawPhone) : null;
  if (rawPhone && rawPhone.trim() && !phone) return { ok: false, error: t.table.errors.phone };
  if (what === "bill" && !mode.token.bill) return { ok: false, error: t.table.noRounds };
  const admin = createAdminClient();
  if (!admin) return { ok: false, error: t.table.errors.generic };
  const { data, error } = await admin.rpc("table_call", {
    p_slug: slug,
    p_code: mode.token.code,
    p_bill: mode.token.bill,
    p_device: mode.token.device,
    p_what: what,
    p_phone: phone,
  });
  if (error) {
    console.error("[table] table_call failed:", error.message);
    return { ok: false, error: t.table.errors.generic };
  }
  const r = data as { ok: boolean; error?: string };
  if (!r.ok) return { ok: false, error: r.error === "phone" ? t.table.errors.phone : r.error === "table_session_ended" ? t.checkout.orderErrors.table_session_ended : t.table.errors.generic };
  return { ok: true };
}

/**
 * "Use a reward on this bill" (Step 10b++): ONLY a phone opened from the customer's My orders link
 * (its cookie), on the bill of THIS phone's table session. pick = null takes it off again.
 */
export async function tableRewardAction(slug: string, pick: RewardPick | null): Promise<{ ok: boolean; error?: string }> {
  if (!isValidSlug(slug)) return { ok: false, error: t.table.errors.generic };
  const shop = await getShopBySlug(slug);
  if (!shop) return { ok: false, error: t.table.errors.generic };
  const mode = await getTableMode(shop);
  if (mode?.state !== "on" || !mode.token.bill) return { ok: false, error: t.checkout.orderErrors.table_session_ended };
  const token = await accountToken();
  if (!token) return { ok: false, error: t.checkout.orderErrors.reward_signin };
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const clean = pick && "wallet" in pick && UUID.test(pick.wallet) ? { wallet: pick.wallet }
    : pick && "points" in pick && UUID.test(pick.points) ? { points: pick.points } : null;
  if (pick && !clean) return { ok: false, error: t.table.errors.generic };
  const admin = createAdminClient();
  if (!admin) return { ok: false, error: t.table.errors.generic };
  const { error } = await admin.rpc("table_bill_reward", { p_bill: mode.token.bill, p_token: token, p_pick: clean });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true };
}
