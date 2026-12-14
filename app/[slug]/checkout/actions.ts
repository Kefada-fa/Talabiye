"use server";

import { uniqueParts } from "@/lib/orders/address";
import { signWhishToken, WHISH_COOKIE, WHISH_COOKIE_MAX_AGE } from "@/lib/checkout/whish-token";
import { cookies } from "next/headers";
import { after } from "next/server";
import { fill, t } from "@/lib/i18n";
import { normalizeLebanesePhone } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug, isValidSlug } from "@/lib/storefront/data";
import { checkFormToken } from "@/lib/checkout/form-token";
import {
  RECEIPT_COOKIE,
  RECEIPT_MAX_AGE_SECONDS,
  encodeReceipt,
  receiptPath,
  type Receipt,
} from "@/lib/checkout/receipt";
import { processOutbox } from "@/lib/notifications/outbox";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";
import { parseCart } from "@/lib/checkout/cart-input";
import { cleanPin } from "@/lib/maps/config";
import { PLACED_COOKIE, addPlaced, keepPlaced, signPlaced } from "@/lib/storefront/placed-orders";
import { myPlaced, placedCookieOptions, placedStates } from "@/lib/storefront/placed-data";
import { accountToken } from "@/lib/account/session";
import { cleanEmail } from "@/lib/account/email";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The chosen loyalty reward from the form (null = none / not readable). */
function parseRewardPick(v: string): { wallet: string } | { points: string } | null {
  if (!v || v.length > 200) return null;
  try {
    const x = JSON.parse(v) as Record<string, unknown>;
    if (typeof x.wallet === "string" && UUID.test(x.wallet)) return { wallet: x.wallet };
    if (typeof x.points === "string" && UUID.test(x.points)) return { points: x.points };
  } catch {
    // not JSON
  }
  return null;
}

/** A line's picks as short receipt lines: "Drink: Cola", "Cheese", "No onions", "Note: …". */
function receiptExtras(i: { addons?: string[] | null; removals?: string[] | null; note?: string | null; deal?: { step: string; item: string }[] | null }): string[] | undefined {
  const out = [
    ...(i.deal ?? []).map((d) => fill(t.dish.stepPick, { step: d.step, item: d.item })),
    ...(i.addons ?? []),
    ...(i.removals ?? []).map((r) => fill(t.dish.without, { name: r })),
    ...(i.note ? [fill(t.dish.noteLine, { note: i.note })] : []),
  ];
  return out.length ? out.slice(0, 12) : undefined;
}

export type StockProblem = {
  productId: string;
  variantId: string | null;
  product: string;
  option: string | null;
  requested: number;
  available: number;
};

/** A price that changed since the item was put in the cart. */
export type PriceChange = {
  key: string | null; // the cart line (lines with picks)
  productId: string;
  variantId: string | null;
  product: string;
  option: string | null;
  oldPrice: number;
  newPrice: number;
  listPrice: number;
};

export type CheckoutState = {
  error: string | null; stockProblems?: StockProblem[]; priceChanges?: PriceChange[];
  /** The order is saved: the order page's address. The form empties the cart, then opens it. */
  placed?: string;
};

function text(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

/** Database errors → a message safe to show the customer. */
function friendlyError(error: { code?: string; message?: string; details?: string | null }): string {
  // Restaurant refusals come as a code + details (lib/checkout/order-errors.ts).
  if (error.code === ORDER_ERROR_STATE) {
    const text = orderErrorText(error.message, error.details);
    if (!text) console.error("[checkout] unknown refusal code:", error.message, error.details);
    return text ?? t.checkout.errors.generic;
  }
  // place_order raises its own clear, customer-friendly messages as P0001.
  if (error.code === "P0001" && error.message) return error.message;
  if (error.code === "22023") return t.checkout.errors.phone; // not a Lebanese mobile
  console.error("[checkout] place_order failed:", error);
  return t.checkout.errors.generic;
}

type PlaceOrderReply =
  | {
      ok: false;
      error: "stock" | "prices";
      message: string;
      price_changes?: {
        product_id: string;
        variant_id: string | null;
        product: string;
        option: string | null;
        old_price: number;
        new_price: number;
        list_price: number;
        line?: number;
      }[];
      stock_problems: {
        product_id: string;
        variant_id: string | null;
        product: string;
        option: string | null;
        requested: number;
        available: number;
      }[];
    }
  | {
      ok: true;
      order_id: string;
      order_number: number;
      display_number: string;
      items: {
        name: string;
        option_label: string | null;
        quantity: number;
        line_total: number;
        addons?: string[] | null;
        removals?: string[] | null;
        note?: string | null;
        deal?: { step: string; item: string }[] | null;
        free?: boolean;
      }[];
      reward?: { label: string; amount: number | string } | null;
      has_email?: boolean;
      fulfil_time?: string | null;
      table_number?: string | null;
      tva?: { rate: number; included: boolean; amount: number; added: number; number: string | null } | null;
      subtotal: number;
      delivery_fee: number;
      free_delivery: boolean;
      total: number;
      customer_name: string;
      method: "pickup" | "delivery" | "dine_in";
      governorate: string | null;
      district: string | null;
      city: string | null;
      area?: string | null;
      lat?: number | null;
      lng?: number | null;
      payment_method: "cod" | "whish";
      whish_due_at?: string | null;
      courier_fee?: number | string | null;
      extra_fees?: { label: string; amount: number }[];
      gift_wrap?: boolean;
      gift_message?: string | null;
      fulfil_date?: string | null;
    };

/**
 * Checkout form → place_order (server-only, in the database) → success page.
 * Anyone can post to this action, so everything is checked here AND again
 * in the database.
 */
/** "Something went wrong" + WHY in the server window (never customer data). */
function refused(why: string): CheckoutState {
  console.warn(`[checkout] refused before the database: ${why}`);
  return { error: t.checkout.errors.generic };
}

export async function placeOrderAction(
  _prev: CheckoutState,
  formData: FormData,
): Promise<CheckoutState> {
  const slug = text(formData, "slug");
  if (!isValidSlug(slug)) return refused("bad shop address");

  // ---- Spam checks (only possible here, before the database) ----
  // 1. Honeypot: people never see or fill this field; simple bots do.
  if (text(formData, "website") !== "") return refused("spam trap field was filled (browser autofill?)");
  // 2. Signed timestamp: filled in under 4 seconds = refuse.
  const tokenCheck = checkFormToken(text(formData, "form_token"), Date.now());
  if (tokenCheck === "too_fast") return { error: t.checkout.errors.tooFast };
  if (tokenCheck === "expired") return { error: t.checkout.errors.expired };
  if (tokenCheck !== "ok") return refused(`page timer token: ${tokenCheck}`);

  // ---- Form fields (checked again in the database) ----
  const name = text(formData, "name");
  const phone = normalizeLebanesePhone(text(formData, "phone"));
  const method = text(formData, "method");
  const governorate = text(formData, "governorate");
  const district = text(formData, "district");
  const city = text(formData, "city");
  const neighbourhood = text(formData, "neighbourhood");
  const street = text(formData, "street");
  const details = text(formData, "details");
  const notes = text(formData, "notes");
  const policyAccepted = formData.get("policy") === "on";
  // Step 10.1 options (place_order checks each against the shop's settings)
  const giftWrap = formData.get("gift_wrap") === "on";
  const giftMessage = text(formData, "gift_message");
  const fulfilDay = text(formData, "fulfil_day");
  const landmark = text(formData, "landmark");
  const language = text(formData, "language");
  // Optional email (rewards + My account). Signed in: the form sends the signed-in email.
  const rawEmail = text(formData, "email");
  const email = rawEmail ? cleanEmail(rawEmail) : null;
  if (rawEmail && !email) return { error: t.account.errors.email };
  if (giftMessage.length > 140) return { error: t.checkout.errors.giftMessage };
  if (landmark.length > 120 || (fulfilDay && !/^\d{4}-\d{2}-\d{2}$/.test(fulfilDay))) return { error: t.checkout.errors.tooLong };

  if (!name) return { error: t.checkout.errors.name };
  if (!phone) return { error: t.checkout.errors.phone };
  if (method !== "pickup" && method !== "delivery" && method !== "dine_in") return { error: t.checkout.errors.method };
  // Restaurant: table number (dine-in) and "order for later" time slot.
  const table = text(formData, "table").toUpperCase();
  if (method === "dine_in" && !/^[A-Z0-9]{1,20}$/.test(table)) return { error: t.checkout.orderErrors.table_number };
  const slotDay = text(formData, "slot_day");
  const slotTime = text(formData, "slot_time");
  // Own delivery areas + building / floor / apartment + optional map pin (checked again in the database).
  const areaId = text(formData, "area_id");
  const building = text(formData, "building");
  const floor = text(formData, "floor");
  const apartment = text(formData, "apartment");
  const pin = cleanPin({ lat: Number(text(formData, "lat")) || null, lng: Number(text(formData, "lng")) || null });
  if (building.length > 60 || floor.length > 30 || apartment.length > 30) return { error: t.checkout.errors.tooLong };
  const slot = /^\d{4}-\d{2}-\d{2}$/.test(slotDay) && /^\d{2}:\d{2}$/.test(slotTime) ? { day: slotDay, time: slotTime } : null;
  if (method === "delivery" && areaId) {
    if (!street) return { error: t.checkout.errors.street };
  } else if (method === "delivery") {
    if (!governorate) return { error: t.checkout.errors.governorate };
    if (!district) return { error: t.checkout.errors.district };
    if (!city) return { error: t.checkout.errors.city };
    if (!street) return { error: t.checkout.errors.street };
  }
  if (
    name.length > 100 || city.length > 100 || neighbourhood.length > 100 ||
    street.length > 200 || details.length > 500 || notes.length > 2000
  ) {
    return { error: t.checkout.errors.tooLong };
  }

  const cart = parseCart(formData.get("cart"));
  if (!cart) return { error: t.checkout.errors.emptyCart };
  const items = cart.items;

  const shop = await getShopBySlug(slug);
  if (!shop) return refused("shop not found or closed");
  if (shop.policyOn && !policyAccepted) return { error: t.checkout.errors.policy };

  // place_order is SERVER-ONLY: it needs the admin (secret) key.
  const admin = createAdminClient();
  if (!admin) {
    console.error("[checkout] SUPABASE_SECRET_KEY is not set — cannot place orders.");
    return { error: t.checkout.errors.notConfigured };
  }

  const isDelivery = method === "delivery";
  // Loyalty reward: {"wallet": id} | {"points": id}; only for the account signed in on THIS device
  // (sf_acct cookie, never typed) — and the order's email must be that account's email.
  const reward = parseRewardPick(text(formData, "reward"));
  const token = reward ? await accountToken() : null;
  // Cash or Whish (the database refuses Whish when the shop has it off / for dine-in).
  const payment = formData.get("payment") === "whish" ? "whish" : "cod";
  const { data, error } = await admin.rpc("place_order_pay", {
    p_payment: payment,
    p_shop_slug: slug,
    p_customer_name: name,
    p_customer_phone: phone,
    p_method: method,
    p_governorate: isDelivery ? governorate : null,
    p_district: isDelivery ? district : null,
    p_city: isDelivery ? city : null,
    p_neighbourhood: isDelivery ? neighbourhood || null : null,
    p_street: isDelivery ? street : null,
    p_details: isDelivery ? details || null : null,
    p_notes: notes || null,
    p_items: items,
    p_policy_accepted: policyAccepted,
    p_extras: {
      gift_wrap: giftWrap,
      gift_message: giftMessage || null,
      day: fulfilDay || null,
      landmark: isDelivery ? landmark || null : null,
      language: ["en", "ar", "fr"].includes(language) ? language : "en",
      slot,
      table: method === "dine_in" ? table : null,
      ...(email ? { email } : {}),
      ...(reward ? { reward, account_token: token } : {}),
      ...(isDelivery
        ? {
            area_id: /^[0-9a-f-]{36}$/i.test(areaId) ? areaId : null,
            building: building || null,
            floor: floor || null,
            apartment: apartment || null,
            ...(pin ? { lat: pin.lat, lng: pin.lng } : {}),
          }
        : {}),
    },
  });
  if (error) return { error: friendlyError(error) };

  const reply = data as PlaceOrderReply;

  // Not enough stock and/or prices changed: nothing was saved. Send the
  // lists back so the customer can fix the cart with one tap.
  if (!reply.ok) {
    const priceChanges = (reply.price_changes ?? []).map((p) => ({
      key: typeof p.line === "number" && cart.keys[p.line] ? cart.keys[p.line] : null,
      productId: p.product_id,
      variantId: p.variant_id,
      product: p.product,
      option: p.option,
      oldPrice: Number(p.old_price),
      newPrice: Number(p.new_price),
      listPrice: Number(p.list_price),
    }));
    return {
      error: priceChanges.length > 0 && reply.stock_problems.length === 0 ? t.checkout.pricesChangedTitle : reply.message,
      priceChanges,
      stockProblems: reply.stock_problems.map((p) => ({
        productId: p.product_id,
        variantId: p.variant_id,
        product: p.product,
        option: p.option,
        requested: p.requested,
        available: p.available,
      })),
    };
  }

  // This order's tracking link (shown on the order page + remembered on THIS browser).
  let trackToken: string | null = null;
  if (reply.order_id) {
    const { data: tr } = await admin.from("orders").select("track_token").eq("id", reply.order_id).eq("shop_id", shop.id).is("table_bill_id", null).maybeSingle();
    trackToken = (tr?.track_token as string | undefined) ?? null;
  }

  const receipt: Receipt = {
    v: 2,
    slug: shop.slug,
    shopName: shop.name,
    whatsapp: shop.whatsappNumber,
    orderNumber: reply.order_number,
    displayNumber: reply.display_number,
    items: reply.items.map((i) => ({
      name: i.name,
      option: i.option_label,
      quantity: i.quantity,
      lineTotal: Number(i.line_total),
      extras: receiptExtras(i),
      ...(i.free ? { free: true } : {}),
    })),
    moreItems: 0,
    subtotal: Number(reply.subtotal),
    deliveryFee: Number(reply.delivery_fee),
    freeDelivery: Boolean(reply.free_delivery),
    total: Number(reply.total),
    customerName: reply.customer_name,
    method: reply.method,
    place: reply.method === "delivery"
      ? reply.area
        ? uniqueParts([street, reply.area]).join(", ")
        : uniqueParts([reply.city, reply.district, reply.governorate]).join(", ")
      : null,
    pin: reply.lat != null && reply.lng != null ? { lat: Number(reply.lat), lng: Number(reply.lng) } : null,
    paymentMethod: reply.payment_method,
    whishDueAt: reply.payment_method === "whish" ? reply.whish_due_at ?? null : null,
    extraFees: (reply.extra_fees ?? []).map((x) => ({ label: x.label, amount: Number(x.amount) })),
    giftWrap: Boolean(reply.gift_wrap),
    giftMessage: reply.gift_message ?? null,
    fulfilDate: reply.fulfil_date ?? null,
    fulfilTime: reply.fulfil_time ?? null,
    table: reply.table_number ?? null,
    tva: reply.tva
      ? { rate: Number(reply.tva.rate), included: Boolean(reply.tva.included), amount: Number(reply.tva.amount), added: Number(reply.tva.added), number: reply.tva.number ?? null }
      : null,
    lbpRate: shop.lbpRate,
    trackToken,
    // Items-only Whish: the delivery company's fee, paid in cash to its driver (not the shop's money).
    whishCash: reply.courier_fee != null ? Number(reply.courier_fee) : 0,
    reward: reply.reward ? { label: reply.reward.label, amount: Number(reply.reward.amount) } : null,
    account: reply.has_email === true,
  };

  const path = receiptPath(shop.base, reply.order_number);
  (await cookies()).set(RECEIPT_COOKIE, encodeReceipt(receipt), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path,
    maxAge: RECEIPT_MAX_AGE_SECONDS,
  });

  // "Your order … · Track" on the shop: ONLY orders placed from this browser (signed
  // cookie, max 5, 30 days). Finished ones leave 24 h after they finished. Never My orders.
  if (trackToken) {
    const mine = await myPlaced(shop.id);
    const states = await placedStates(shop.id, mine);
    const kept = states ? keepPlaced(mine, states) : mine;
    const signed = signPlaced(shop.id, addPlaced(kept, { n: reply.display_number, k: trackToken }));
    if (signed) (await cookies()).set(PLACED_COOKIE, signed, placedCookieOptions(shop.base));
  }

  // Whish: this browser may upload the payment screenshot for THIS order only
  // (signed, httpOnly, only on the order page — the order id never reaches the page).
  if (reply.payment_method === "whish" && reply.order_id) {
    const token = signWhishToken({ order: reply.order_id, shop: shop.id, number: reply.order_number });
    if (token) {
      (await cookies()).set(WHISH_COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path,
        maxAge: WHISH_COOKIE_MAX_AGE,
      });
    }
  }

  // Send the shop's notifications AFTER the customer gets their page.
  // If sending fails, the order is already saved and the outbox keeps the
  // message for a retry — the customer never sees an error.
  after(async () => {
    try {
      await processOutbox();
    } catch (e) {
      console.error("[notifications] sending after checkout failed:", e);
    }
  });

  // The browser empties the cart and opens the order page (not a server redirect: the cart must be
  // emptied right here, even if the order page loads in a background tab).
  return { error: null, placed: path };
}
