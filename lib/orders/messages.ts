/**
 * Live → the WhatsApp messages for ONE order (Step 11 A2): which ones fit
 * the order right now, and the ready text in the order's language.
 * Pure (no server code): used by the order panel and "Tell customers".
 */
import { formatPrice } from "@/lib/format";
import { formatLebanesePhone } from "@/lib/phone";
import { waLink } from "@/lib/whatsapp";
import type { TemplateKey } from "@/lib/settings/validate";
import { itemsText, leftToPay, MSG_WORDS, orderMessage, type MsgLang, type MsgLine, type MsgMoney } from "@/lib/whatsapp-messages";
import { DONE_STAGES, type Stage } from "./stages";
import { whishDue } from "./whish-split";

export type MsgSetup = {
  shopName: string;
  /** The shop's address ("https://glow-demo.talabiye.com"): tracking links = <base>/track/<token>. */
  shopBase?: string;
  templates: Record<TemplateKey, string | null>;
  whish: { name: string; number: string; note: string | null } | null;
  deposit: { instructions: string | null };
};

export type MsgOrder = {
  number: string;
  name: string | null;
  phone: string | null;
  lang: MsgLang;
  stage: Stage | null;
  status: string;
  method: "delivery" | "pickup" | "dine_in";
  total: number;
  whish: { status: string; dueAt: string | null } | null;
  deposit: { status: string; amount: number };
  /** Money paid before an edit raised the total (Step 12 Part 5): not asked again. */
  paidBefore?: number | null;
  /** Items-only Whish: the customer still pays the delivery fee to the company's driver. */
  courierPays?: boolean;
  /** Items-only Whish: the delivery fee the customer pays the driver (orders.courier_fee). */
  courierFee?: number | null;
  /** The order's private tracking token (Step 11 C2). */
  trackToken?: string | null;
  /** The order has an email: the confirmation adds "See your orders and rewards: <shop>/account". */
  hasEmail?: boolean;
  /** A review already exists (to check, shown or hidden): never ask again. */
  reviewed?: boolean;
  /** Only in the panel (full order): lines + address. */
  lines?: MsgLine[];
  /** Only in the panel: discount / credit / reward / delivery / fees / TVA added, so the lines add up to the total. */
  money?: MsgMoney[];
  address?: string[];
};

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

/** The messages that make sense for this order now (in order of use). */
export function messagesFor(o: MsgOrder, hasWhish: boolean): TemplateKey[] {
  const open = o.status === "unconfirmed" || o.status === "pending";
  const out: TemplateKey[] = [];
  if (o.stage && o.stage !== "new" && !DONE_STAGES.includes(o.stage)) out.push("confirm");
  if (open && o.deposit.status === "requested") out.push("deposit");
  if (open && hasWhish && o.whish && (o.whish.status === "waiting" || o.whish.status === "proof")) out.push("whish");
  if (o.stage === "out_for_delivery") out.push("onway_own");
  if (o.stage === "in_transit") out.push("onway_company");
  // A review once delivered / picked up (Step 11 D: also a company delivery whose cash isn't collected yet).
  if ((o.stage === "delivered" || o.stage === "picked_up") && o.status !== "cancelled" && o.status !== "refused" && !o.reviewed) out.push("review");
  return out;
}

/** The ready text. `reviewLink` only for "review". */
export function messageFor(key: TemplateKey, o: MsgOrder, setup: MsgSetup, reviewLink = "", now = Date.now()): string {
  const depositPaid = (o.deposit.status === "paid" ? o.deposit.amount : 0) + (o.paidBefore ?? 0);
  const left = leftToPay({ total: o.total, paid: o.status === "paid", depositPaid });
  // The Whish reminder: THE Whish amount of the order's snapshot (items only → + the delivery fee line).
  const due = key === "whish"
    ? whishDue({ payment: o.whish ? "whish" : "cod", itemsOnly: !!o.courierPays, shopTotal: o.total, courierFee: o.courierFee ?? null, deliveryFee: 0, depositPaid })
    : null;
  const values = {
    name: o.name ?? "",
    order_number: o.number,
    total: formatPrice(o.total),
    items: o.lines ? itemsText(o.lines, o.money ?? [], o.lang) : "",
    address: o.method === "delivery" ? (o.address ?? []).join(", ") : MSG_WORDS[o.lang].pickup,
    deposit: formatPrice(o.deposit.amount),
    review_link: reviewLink,
    shop: setup.shopName,
    to_pay: formatPrice(due ? due.amount : left),
    whish_name: setup.whish?.name ?? "",
    whish_number: setup.whish ? formatLebanesePhone(setup.whish.number) : "",
    pay_by: o.whish?.dueAt ? clock.format(Date.parse(o.whish.dueAt)) : "",
    track_link: o.trackToken && setup.shopBase ? `${setup.shopBase}/track/${o.trackToken}` : "",
    my_link: o.hasEmail && setup.shopBase ? `${setup.shopBase}/account` : "",
    account_link: o.hasEmail && setup.shopBase ? `${setup.shopBase}/account` : "",
  };
  return orderMessage(key, o.lang, setup.templates[key], values, {
    extra: key === "deposit" ? setup.deposit.instructions : key === "whish" ? setup.whish?.note : null,
    nothingToPay: left === 0,
    courierPays: !!o.courierPays,
    courierFee: due ? (due.cashFee > 0 ? formatPrice(due.cashFee) : null) : o.courierFee && o.courierFee > 0 ? formatPrice(o.courierFee) : null,
    overdue: !!o.whish?.dueAt && Date.parse(o.whish.dueAt) < now,
    whishOn: !!setup.whish,
  });
}

/** wa.me link with the message, or null without a phone number. */
export function messageLink(key: TemplateKey, o: MsgOrder, setup: MsgSetup, reviewLink = ""): string | null {
  return o.phone ? waLink(o.phone, messageFor(key, o, setup, reviewLink)) : null;
}
