import "server-only";
import { emailErrorText } from "@/lib/notifications/email-mode";
import { canEditOrder } from "./edit";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { getReceiptOrder, type ReceiptOrder } from "@/lib/restaurant/kitchen";
import { beirutDayStart, DONE_STAGES, isDeliveryBy, isStage, type DeliveryBy, type Method, type Stage } from "./stages";
import { TEMPLATE_COLUMNS, TEMPLATE_KEYS, type TemplateKey } from "@/lib/settings/validate";
import { msgLang, type MsgLang } from "@/lib/whatsapp-messages";
import { addressLines } from "./address";
import { getLoyaltyBrief, type LoyaltyBrief } from "@/lib/loyalty/data";
import { getBalanceBanner } from "./balances-data";
import { isReturnReason, type ReturnReason } from "./returns";

/*
 * Live → Orders: the board's cards and one order's side panel. Read with
 * the member's OWN session (RLS: only their shop). Order lines are never
 * read with `select *` (costs are owners-only).
 */

export type LiveCard = {
  id: string;
  number: string;
  createdAt: string;
  stage: Stage;
  stageAt: string;
  status: "unconfirmed" | "pending" | "paid" | "cancelled" | "refused";
  method: Method;
  payment: "cod" | "whish";
  total: number;
  day: string | null;
  time: string | null;
  /** A restaurant order (it has a kitchen state). */
  kitchen: boolean;
  name: string | null;
  area: string | null;
  /** Where it goes (for "does this company deliver there?"): governorate, or the shop's own area. */
  place: { governorate: string | null; areaId: string | null; areaName: string | null };
  /** Refusals of this phone at OTHER shops (older than 24 h). */
  refused: number;
  phone: string | null;
  /** The customer's language (WhatsApp messages). */
  lang: MsgLang;
  /** Whish (null = cash): waiting / proof (screenshot to check) / received, and when it was due. */
  whish: { status: "waiting" | "proof" | "received"; dueAt: string | null } | null;
  deposit: { status: "none" | "requested" | "paid"; amount: number };
  /** Items-only Whish: the customer pays the delivery fee to the company (never shown in the back office). */
  courierPays: boolean;
  /** Items-only Whish: the delivery fee the customer pays the company's driver in cash. */
  courierFee: number | null;
  /** Who took it (Step 11 B1): the company or the driver's name, the tracking number, the hand-over. */
  partner: string | null;
  partnerKind: "company" | "driver" | null;
  tracking: string | null;
  handover: { id: string; number: number } | null;
  /** Step 11 B2: why it came back; money the shop owes back / kept. */
  returned: { reason: ReturnReason; note: string | null } | null;
  refundOwed: number | null;
  depositKept: number | null;
  /** Step 12 Part 5: money already paid before an edit raised the total (the customer owes the rest). */
  paidBefore: number | null;
  /** Step 11 B3: still to settle with the company (fee = delivery fee, or the return fee once returned). */
  balance: { open: boolean; companyId: string | null; fee: number | null; collectionId: string | null; check?: boolean };
  /** The customer's private tracking link token (Step 11 C2). */
  trackToken: string | null;
  /** Step 13.3: the customer's private invoice link token. */
  invoiceToken: string | null;
  /** The order has an email (My account): the confirmation adds the My account line. */
  hasEmail: boolean;
  /** The customer already reviewed this order (any state): no more "Ask for a review". */
  reviewed: boolean;
};

/** balances = what delivery companies still owe (Delivery balances page). */
export type LiveBoard = { at: string; orders: LiveCard[]; balances: { due: number; count: number } };

/** orders = new to confirm; whish = Whish screenshots to check; rounds / bills / waiters = tables. */
export type LiveNeeds = {
  orders: number; whish: number; rounds: number; bills: number; waiters: number; total: number; tab: "orders" | "tables" | null;
  /** Newest new website order / Whish screenshot (ms): the sound rings when it moves on, even if
   *  another order was confirmed meanwhile and the COUNT stayed the same. */
  latest: number;
};

export const NO_NEEDS: LiveNeeds = { orders: 0, whish: 0, rounds: 0, bills: 0, waiters: 0, total: 0, tab: null, latest: 0 };

const CARD_SELECT =
  "id, display_number, created_at, stage, stage_at, status, method, payment_method, total, fulfil_date, fulfil_time, kitchen_state, " +
  "area_name, area_id, governorate, city, customer_language, courier_fee, whish_status, whish_due_at, deposit_status, deposit_amount, guest_name, customers (name, phone), customer_email, order_reviews (id), " +
  "tracking_number, delivery_companies (name), delivery_drivers (name), order_handovers (id, number), " +
  "return_reason, return_note, refund_owed, deposit_kept, paid_amount, balance_open, company_id, company_fee, company_return_fee, company_fee_check, collection_id, track_token, invoice_token";

const OPEN_STAGES = ["new", "confirmed", "preparing", "ready", "in_transit", "out_for_delivery"];

function readCard(o: Record<string, unknown>): LiveCard | null {
  if (!isStage(o.stage)) return null;
  const customer = o.customers as { name?: string; phone?: string } | null;
  const ws = o.whish_status;
  return {
    id: String(o.id),
    number: String(o.display_number ?? ""),
    createdAt: String(o.created_at),
    stage: o.stage,
    stageAt: String(o.stage_at ?? o.created_at),
    status: o.status as LiveCard["status"],
    method: (o.method as Method) ?? "delivery",
    payment: o.payment_method === "whish" ? "whish" : "cod",
    total: Number(o.total ?? 0),
    courierPays: o.courier_fee != null,
    courierFee: o.courier_fee == null ? null : Number(o.courier_fee),
    day: typeof o.fulfil_date === "string" ? o.fulfil_date : null,
    time: typeof o.fulfil_time === "string" ? o.fulfil_time.slice(0, 5) : null,
    kitchen: o.kitchen_state !== null && o.kitchen_state !== undefined,
    name: customer?.name ?? ((o.guest_name as string | null) || null), // counter sales: the name typed, if any
    area: o.method === "delivery" ? ((o.area_name ?? o.city ?? o.governorate) as string | null) ?? null : null,
    place: {
      governorate: (o.governorate as string | null) ?? null,
      areaId: (o.area_id as string | null) ?? null,
      areaName: (o.area_name as string | null) ?? null,
    },
    refused: 0,
    phone: customer?.phone ?? null,
    lang: msgLang(o.customer_language),
    whish: ws === "waiting" || ws === "proof" || ws === "received" ? { status: ws, dueAt: typeof o.whish_due_at === "string" ? o.whish_due_at : null } : null,
    deposit: {
      status: o.deposit_status === "requested" || o.deposit_status === "paid" ? o.deposit_status : "none",
      amount: Number(o.deposit_amount ?? 0),
    },
    ...partnerOf(o),
  };
}

/** The customer's own My orders link token (one-to-one embed: an object, or a one-item list). */
/** A one-to-one embed (object or one-item list) is there. */
const hasRow = (x: unknown): boolean => (Array.isArray(x) ? x.length > 0 : !!x);


function partnerOf(o: Record<string, unknown>): Pick<LiveCard, "partner" | "partnerKind" | "tracking" | "handover" | "returned" | "refundOwed" | "depositKept" | "paidBefore" | "balance" | "trackToken" | "invoiceToken" | "hasEmail" | "reviewed"> {
  const h = o.order_handovers as { id?: string; number?: number } | null;
  const company = (o.delivery_companies as { name?: string } | null)?.name ?? null;
  const driver = (o.delivery_drivers as { name?: string } | null)?.name ?? null;
  return {
    partner: company ?? driver,
    partnerKind: company ? "company" : driver ? "driver" : null,
    tracking: (o.tracking_number as string | null) ?? null,
    handover: h?.id ? { id: String(h.id), number: Number(h.number) } : null,
    returned: isReturnReason(o.return_reason) ? { reason: o.return_reason, note: (o.return_note as string | null) ?? null } : null,
    refundOwed: o.refund_owed === null || o.refund_owed === undefined ? null : Number(o.refund_owed),
    depositKept: o.deposit_kept === null || o.deposit_kept === undefined ? null : Number(o.deposit_kept),
    paidBefore: o.paid_amount === null || o.paid_amount === undefined ? null : Number(o.paid_amount),
    balance: {
      open: o.balance_open === true,
      companyId: (o.company_id as string | null) ?? null,
      fee: (() => {
        const f = o.stage === "returned" ? o.company_return_fee : o.company_fee;
        return f === null || f === undefined ? null : Number(f);
      })(),
      collectionId: (o.collection_id as string | null) ?? null,
      // The company's price list had no fee for this order: the customer's fee was used ("check fee").
      check: o.company_fee_check === true && o.stage !== "returned",
    },
    trackToken: (o.track_token as string | null) ?? null,
    invoiceToken: (o.invoice_token as string | null) ?? null,
    hasEmail: typeof o.customer_email === "string" && o.customer_email !== "",
    reviewed: hasRow(o.order_reviews),
  };
}

/**
 * Delivery / pickup orders on the board (never table rounds): every open
 * one plus those finished today (Beirut). Oldest first.
 */
export async function getLiveBoard(shopId: string): Promise<LiveBoard | null> {
  const supabase = await createClient();
  const today = beirutDayStart(Date.now()).toISOString();
  const [{ data, error }, balances] = await Promise.all([
    supabase
    .from("orders")
    .select(CARD_SELECT)
    .eq("shop_id", shopId)
    .is("table_bill_id", null)
    .not("stage", "is", null)
    .or(`stage.in.(${OPEN_STAGES.join(",")}),stage_at.gte.${today}`)
    .order("created_at", { ascending: true })
    .limit(300),
    getBalanceBanner(shopId),
  ]);
  if (error) {
    console.error("[live]", error.message);
    return null;
  }
  const orders = ((data ?? []) as unknown as Record<string, unknown>[]).map(readCard).filter((c): c is LiveCard => c !== null);
  const open = orders.filter((o) => !DONE_STAGES.includes(o.stage) && o.method !== "dine_in");
  if (open.length > 0) {
    const { data: risk } = await supabase.rpc("orders_risk", { p_shop_id: shopId, p_ids: open.map((o) => o.id) });
    const byId = new Map(((risk ?? []) as { order_id: string; refused: number }[]).map((r) => [r.order_id, Number(r.refused) || 0]));
    for (const o of orders) o.refused = byId.get(o.id) ?? 0;
  }
  return { at: new Date().toISOString(), orders, balances };
}

/** The "needs you" counts (Live badge) — zeros when not allowed / not set up yet. */
export async function getLiveNeeds(shopId: string): Promise<LiveNeeds> {
  const supabase = await createClient();
  const [{ data, error }, newest, proof] = await Promise.all([
    supabase.rpc("live_needs", { p_shop_id: shopId }),
    supabase.from("orders").select("created_at").eq("shop_id", shopId).eq("stage", "new").is("table_bill_id", null)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("orders").select("whish_proof_at").eq("shop_id", shopId).not("whish_proof_at", "is", null)
      .order("whish_proof_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (error || !data) return NO_NEEDS;
  const time = (x: unknown) => (typeof x === "string" ? Date.parse(x) || 0 : 0);
  const latest = Math.max(time(newest.data?.created_at), time(proof.data?.whish_proof_at));
  const d = data as Record<string, unknown>;
  const n = (k: string) => Math.max(0, Number(d[k]) || 0);
  return {
    orders: n("orders"),
    whish: n("whish"),
    rounds: n("rounds"),
    bills: n("bills"),
    waiters: n("waiters"),
    total: n("total"),
    tab: d.tab === "orders" || d.tab === "tables" ? d.tab : null,
    latest,
  };
}

export type LiveSetup = {
  by: DeliveryBy;
  shopName: string;
  /** The shop's own English WhatsApp texts (null = default). */
  templates: Record<TemplateKey, string | null>;
  whish: { name: string; number: string; note: string | null } | null;
  deposit: { type: "fixed" | "delivery_fee"; amount: number | null; instructions: string | null };
};

/** Who delivers, the shop's WhatsApp texts, Whish + deposit details (board buttons and messages). */
export async function getLiveSetup(shopId: string): Promise<LiveSetup> {
  const supabase = await createClient();
  const [{ data: s }, { data: p }] = await Promise.all([
    supabase.from("shops").select("name, delivery_by, whish_on, whish_name, whish_number, whish_note").eq("id", shopId).maybeSingle(),
    supabase
      .from("shop_private_settings")
      .select(`deposit_type, deposit_amount, deposit_instructions, ${TEMPLATE_KEYS.map((k) => TEMPLATE_COLUMNS[k]).join(", ")}`)
      .eq("shop_id", shopId)
      .maybeSingle(),
  ]);
  const shop = (s ?? {}) as Record<string, unknown>;
  const priv = (p ?? {}) as Record<string, unknown>;
  return {
    by: isDeliveryBy(shop.delivery_by) ? shop.delivery_by : "company",
    shopName: String(shop.name ?? ""),
    templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, (priv[TEMPLATE_COLUMNS[k]] as string | null) ?? null])) as LiveSetup["templates"],
    whish: shop.whish_on && shop.whish_name && shop.whish_number
      ? { name: String(shop.whish_name), number: String(shop.whish_number), note: (shop.whish_note as string | null) ?? null }
      : null,
    deposit: {
      type: priv.deposit_type === "delivery_fee" ? "delivery_fee" : "fixed",
      amount: priv.deposit_amount === null || priv.deposit_amount === undefined ? null : Number(priv.deposit_amount),
      instructions: (priv.deposit_instructions as string | null) ?? null,
    },
  };
}

export type LiveDetail = ReceiptOrder & {
  lang: MsgLang;
  whish: { status: "waiting" | "proof" | "received"; dueAt: string | null; hasProof: boolean; proofs: number } | null;
  deposit: { status: "none" | "requested" | "paid"; amount: number };
  stage: Stage | null;
  statusValue: LiveCard["status"];
  paymentMethod: "cod" | "whish";
  kitchen: boolean;
  phone: string | null;
  fullAddress: string[];
  refused: number;
  partner: string | null;
  partnerKind: "company" | "driver" | null;
  tracking: string | null;
  handover: { id: string; number: number } | null;
  returned: { reason: ReturnReason; note: string | null } | null;
  refundOwed: number | null;
  depositKept: number | null;
  paidBefore: number | null;
  /** Step 12 Part 5: "Edit order" is offered (before the hand-over; order_edit decides again). */
  editable: boolean;
  /** Who changed what, newest first (order_history). */
  history: { at: string; text: string; who: string }[];
  /** Step 11 B3: still to settle with the company (fee = delivery fee, or the return fee once returned). */
  balance: { open: boolean; companyId: string | null; fee: number | null; collectionId: string | null; check?: boolean };
  /** The customer's private tracking link token (Step 11 C2). */
  trackToken: string | null;
  /** Step 13.3: the customer's private invoice link token. */
  invoiceToken: string | null;
  hasEmail: boolean;
  /** The customer already reviewed this order (any state): no more "Ask for a review". */
  reviewed: boolean;
  /** Placed "Whish = items only" (snapshot): Whish = the items, the delivery fee in cash to the driver. */
  whishItemsOnly: boolean;
  /** Step 10b++: the customer's stamp card / points + ready rewards (null = no loyalty). */
  loyalty: LoyaltyBrief | null;
  /** Step 13.5: the customer's invoice email (newest outbox row of the order), null = none queued yet. */
  invoiceMail: InvoiceMailState | null;
  /** The customer's email + whether the OWNER can still correct it (null why = yes). */
  email: { value: string | null; owner: boolean; why: "table" | "earned" | "reward" | null };
};

export type InvoiceMailState = {
  to: string;
  state: "sent" | "waiting" | "retry" | "failed";
  at: string | null; // sent at / next try at
  error: string | null;
};

/** The newest invoice email row (resends reuse the row; a corrected email = a new row). */
export function invoiceMailState(rows: Record<string, unknown>[] | null): InvoiceMailState | null {
  const r = (rows ?? []).slice().sort((a, b) => String(b.sent_at ?? b.created_at).localeCompare(String(a.sent_at ?? a.created_at)))[0];
  if (!r) return null;
  const error = typeof r.last_error === "string" ? emailErrorText(r.last_error) : null;
  const status = String(r.status);
  const state = status === "sent" ? "sent" : status === "failed" ? "failed" : status === "pending" && error ? "retry" : "waiting";
  return {
    to: String(r.recipient ?? ""),
    state,
    at: state === "sent" ? (r.sent_at as string | null) : state === "retry" ? (r.next_attempt_at as string | null) : null,
    error: state === "retry" || state === "failed" ? error : null,
  };
}

/** One order for the side panel (RLS: only the member's shops). */
export async function getLiveDetail(orderId: string): Promise<LiveDetail | null> {
  const supabase = await createClient();
  const [receipt, extra, loyalty] = await Promise.all([
    getReceiptOrder(orderId),
    supabase
      .from("orders")
      .select("id, shop_id, stage, status, payment_method, whish_items_only, kitchen_state, customer_language, whish_status, whish_due_at, whish_proof_path, whish_proofs, deposit_status, deposit_amount, governorate, district, city, neighbourhood, street, details, landmark, building, floor, apartment, area_name, method, customers (phone), customer_email, order_reviews (id), tracking_number, delivery_companies (name), delivery_drivers (name), order_handovers (id, number), return_reason, return_note, refund_owed, deposit_kept, paid_amount, balance_open, company_id, company_fee, company_return_fee, company_fee_check, collection_id, track_token, invoice_token, table_bill_id, source")
      .eq("id", orderId)
      .maybeSingle(),
    getLoyaltyBrief(orderId),
  ]);
  const { data: hist } = await supabase.from("order_history").select("at, text, actor_label").eq("order_id", orderId).order("at", { ascending: false }).limit(40);
  const { data: emailInfo } = await supabase.rpc("order_email_info", { p_order: orderId });
  const { data: mails } = await supabase
    .from("notification_outbox")
    .select("recipient, status, attempts, last_error, sent_at, next_attempt_at, created_at")
    .eq("order_id", orderId)
    .eq("event_type", "order.confirmed")
    .order("created_at", { ascending: false })
    .limit(5);
  const ei = (emailInfo ?? {}) as { email?: string | null; owner?: boolean; why?: string | null };
  const o = extra.data as Record<string, unknown> | null;
  if (!receipt || !o) return null;
  const customer = o.customers as { phone?: string } | null;
  const fullAddress = o.method === "delivery" ? addressLines(o, t.backoffice.restaurant.kitchen.floor) : [];
  let refused = 0;
  if (o.method !== "dine_in" && !DONE_STAGES.includes(o.stage as Stage)) {
    const { data: risk } = await supabase.rpc("orders_risk", { p_shop_id: o.shop_id, p_ids: [orderId] });
    refused = Number(((risk ?? []) as { refused: number }[])[0]?.refused) || 0;
  }
  const ws = o.whish_status;
  return {
    ...receipt,
    lang: msgLang(o.customer_language),
    whish: ws === "waiting" || ws === "proof" || ws === "received"
      ? { status: ws, dueAt: typeof o.whish_due_at === "string" ? o.whish_due_at : null, hasProof: typeof o.whish_proof_path === "string", proofs: Array.isArray(o.whish_proofs) ? o.whish_proofs.length : 0 }
      : null,
    deposit: {
      status: o.deposit_status === "requested" || o.deposit_status === "paid" ? o.deposit_status : "none",
      amount: Number(o.deposit_amount ?? 0),
    },
    stage: isStage(o.stage) ? o.stage : null,
    statusValue: o.status as LiveCard["status"],
    paymentMethod: o.payment_method === "whish" ? "whish" : "cod",
    whishItemsOnly: o.whish_items_only === true,
    loyalty,
    invoiceMail: invoiceMailState(mails as Record<string, unknown>[] | null),
    email: {
      value: typeof ei.email === "string" ? ei.email : null,
      owner: ei.owner === true,
      why: ei.why === "table" || ei.why === "earned" || ei.why === "reward" ? ei.why : null,
    },
    kitchen: o.kitchen_state !== null && o.kitchen_state !== undefined,
    phone: customer?.phone ?? null,
    fullAddress,
    refused,
    ...partnerOf(o),
    editable: canEditOrder({
      status: String(o.status), stage: isStage(o.stage) ? o.stage : null, tableRound: o.table_bill_id != null,
      handedOver: hasRow(o.order_handovers), balanceOpen: o.balance_open === true, exchange: o.source === "exchange",
    }),
    history: ((hist ?? []) as { at: string; text: string; actor_label: string }[]).map((h) => ({ at: h.at, text: h.text, who: h.actor_label })),
  };
}
