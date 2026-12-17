/*
 * Step 13: the shop's invoice — ONE pure builder for every place that shows it (back office print, private link,
 * PDF, email). Input = the order as stored (InvoiceRaw: a FIXED list of fields, never costs or profit); output =
 * exactly what the invoice draws (InvoiceView). Unit-tested: the lines add up to the total.
 */
import { formatPrice } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { addressLines } from "@/lib/orders/address";
import { totalsView } from "@/lib/orders/exchange";
import { tvaValue } from "@/lib/checkout/tva";
import { ownerText, isLang, type Lang, type Localized } from "@/lib/i18n/owner-text";
import { mix, readableShade, type ResolvedPalette } from "@/lib/storefront/palette";
import { feeLabel, invoicePayment, invoiceTvaLabel, invoiceWords } from "./words";

export type InvoiceRawItem = {
  name: string;
  code: string | null;
  option_label: string | null;
  quantity: number;
  unit_price: number;
  addons?: unknown;
  removals?: unknown;
  deal_choices?: unknown;
  reward_free?: boolean | null;
};

export type InvoiceRaw = {
  order: {
    display_number: string;
    created_at: string;
    status: string;
    stage: string | null;
    method: string;
    payment_method: string | null;
    source: string | null;
    customer_language: string | null;
    customer_name: string | null;
    customer_phone: string | null;
    governorate?: string | null; district?: string | null; city?: string | null; neighbourhood?: string | null;
    street?: string | null; building?: string | null; floor?: string | null; apartment?: string | null;
    details?: string | null; landmark?: string | null; area_name?: string | null;
    subtotal: number;
    discount: number;
    reward_label: string | null;
    reward_amount: number | null;
    delivery_fee: number;
    courier_fee: number | null;
    extra_fees: { label: string; amount: number }[] | null;
    total: number;
    tva_rate: number | null;
    tva_included: boolean | null;
    tva_amount: number | null;
    tva_number: string | null;
    exchange_of_number: string | null;
    exchange_credit: number | null;
    exchange_fee: number | null;
    refund_owed: number | null;
    refunded: number | null;
    paid_amount: number | null;
    deposit_status: string | null;
    deposit_amount: number | null;
    whish_status: string | null;
    gift_wrap: boolean | null;
    gift_message: string | null;
    table_number?: string | null;
  };
  items: InvoiceRawItem[];
  shop: {
    name: string;
    tagline: string | null;
    logo_url: string | null;
    whatsapp: string | null;
    instagram: string | null;
    lbp_rate: number | null;
    default_language: string | null;
    exchange_days: number | null;
    invoice_policy: Localized | null;
    /** The shop's "Return and exchange policy" text (Settings, the checkout tick box) — used even when the tick box is off. */
    policy_text: string | null;
    invoice_show_codes: boolean;
    restaurant: boolean;
  };
};

export type InvoiceLine = { name: string; code: string | null; options: string; qty: number; price: number; amount: number; free: boolean };
export type TotalLine = { key: string; label: string; amount: number; text: string; muted?: boolean };
export type InvoiceStatus = { kind: "paid" | "toPay" | "nothing" | "cancelled"; text: string };

export type InvoiceView = {
  lang: Lang;
  dir: "ltr" | "rtl";
  number: string;
  date: string;
  shop: { name: string; tagline: string | null; logoUrl: string | null; initials: string; whatsapp: string | null; instagram: string | null };
  billedTo: { name: string; phone: string | null; address: string[] | null };
  payment: string;
  /** null = no item has options (the column is left out). */
  optionHeader: string | null;
  lines: InvoiceLine[];
  totals: TotalLine[];
  total: number;
  totalText: string;
  lbp: string | null;
  notes: string[]; // under the total: the courier's fee, TVA number
  status: InvoiceStatus;
  /** Money lines that follow the status: refund owed / refunded. */
  money: string[];
  exchangeOf: string | null;
  cancelled: boolean;
  gift: { wrap: boolean; message: string | null } | null;
  /** Restaurants: no policy box. */
  policy: string | null;
};

const num = (x: unknown) => (typeof x === "number" ? x : Number(x ?? 0)) || 0;
const cents = (n: number) => Math.round(n * 100);

/** "Size: 8 / Color: Red" → [["Size","8"],["Color","Red"]]; a label without a name = [["", label]]. */
function optionPairs(label: string | null): [string, string][] {
  if (!label) return [];
  return label.split(" / ").map((p) => {
    const i = p.indexOf(": ");
    return i > 0 ? [p.slice(0, i), p.slice(i + 2)] as [string, string] : ["", p] as [string, string];
  });
}

/**
 * The options column (product-neutral): when every line with options uses ONE option named the same (e.g. "Size"),
 * the header is that name and the cells only the values (Kefada's "SIZE 8"); otherwise "Options" + full labels.
 */
export function optionColumn(items: { option_label: string | null }[], fallback: string): { header: string | null; cells: string[] } {
  // No item has options: no column at all.
  if (items.every((i) => !(i.option_label ?? "").trim())) return { header: null, cells: items.map(() => "") };
  const pairs = items.map((i) => optionPairs(i.option_label));
  const names = new Set(pairs.filter((p) => p.length > 0).map((p) => (p.length === 1 ? p[0][0] : "\u0000")));
  if (names.size === 1) {
    const [only] = [...names];
    if (only && only !== "\u0000") return { header: only, cells: pairs.map((p) => (p[0]?.[1] ?? "")) };
  }
  return { header: fallback, cells: items.map((i) => i.option_label ?? "") };
}

function strings(x: unknown, key?: string): string[] {
  if (!Array.isArray(x)) return [];
  return x.map((v) => (key && v && typeof v === "object" ? (v as Record<string, unknown>)[key] : v)).filter((v): v is string => typeof v === "string" && v !== "");
}

/** Initials for the logo circle: "Glow Beauty" → "GB". */
export function shopInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? "?").slice(0, 2)).toUpperCase();
}

/** The invoice's colours from the shop's palette: a soft band of the accent, all text 4.5:1 on it. */
export function invoiceColors(p: ResolvedPalette) {
  const band = mix(p.accent, "#FFFFFF", 0.7);
  const tint = mix(p.accent, "#FFFFFF", 0.86);
  const ink = readableShade("#2A1F1D", ["#FFFFFF", band, tint]);
  return {
    band,
    bandRule: mix(p.accent, "#FFFFFF", 0.45),
    bandInk: readableShade(mix(p.accent, "#000000", 0.55), [band]),
    bandMuted: readableShade(mix(p.accent, "#000000", 0.4), [band]),
    tint,
    ink,
    muted: readableShade("#6B5E5A", ["#FFFFFF", tint]),
    accentInk: readableShade(p.accent, ["#FFFFFF"]),
    rule: mix(p.accent, "#FFFFFF", 0.75),
  };
}

const dateFmt = (lang: Lang) =>
  new Intl.DateTimeFormat(lang === "ar" ? "ar-LB-u-nu-latn" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Beirut" });

/**
 * The invoice's policy box when the owner hasn't written one for the invoice: the shop's own return & exchange
 * policy text (even if the checkout tick box is off) + the exchange days; no text = a default sentence.
 */
export function builtPolicy(
  policyText: string | null | undefined,
  days: number | null,
  W: { policyDays: string; policyAny: string; policyDaysLine: string },
): string {
  const text = (policyText ?? "").trim();
  if (!text) return days === null ? W.policyAny : fill(W.policyDays, { days });
  return days === null ? text : `${text}\n${fill(W.policyDaysLine, { days })}`;
}

/** Packing slip lines (Step 13.4): name, code, options, quantity — the price fields are left out on purpose. */
export type PackingLine = { name: string; code: string | null; options: string; qty: number };
export function packingLines(view: Pick<InvoiceView, "lines">): { lines: PackingLine[]; pieces: number } {
  const lines = view.lines.map((l) => ({ name: l.name, code: l.code, options: l.options, qty: l.qty }));
  return { lines, pieces: lines.reduce((n, l) => n + l.qty, 0) };
}

export function buildInvoice(raw: InvoiceRaw): InvoiceView {
  const o = raw.order;
  const lang: Lang = isLang(o.customer_language) ? o.customer_language : isLang(raw.shop.default_language) ? raw.shop.default_language : "en";
  const W = invoiceWords(lang);
  const cancelled = o.status === "cancelled" || o.status === "refused";

  // ---- items
  const col = optionColumn(raw.items, W.options);
  const lines: InvoiceLine[] = raw.items.map((i, n) => {
    const extras = [...strings(i.addons, "name"), ...strings(i.removals).map((r) => fill(W.no, { name: r }))];
    const deal = Array.isArray(i.deal_choices)
      ? (i.deal_choices as Record<string, unknown>[]).map((d) => `${String(d?.step ?? "")}: ${String(d?.item ?? "")}`)
      : [];
    const options = [col.cells[n], ...deal, ...extras].filter(Boolean).join(" · ");
    const price = num(i.unit_price);
    return {
      name: i.name,
      code: raw.shop.invoice_show_codes && i.code ? i.code : null,
      options,
      qty: num(i.quantity),
      price,
      amount: Math.round(price * num(i.quantity) * 100) / 100,
      free: i.reward_free === true,
    };
  });

  // ---- totals (the same split as the Live panel: full exchange credit + the fee as typed)
  const shopDiscount = Math.max(0, Math.round((num(o.discount) - num(o.reward_amount)) * 100) / 100);
  const tv = totalsView({
    exchangeOf: o.exchange_of_number, exchangeCredit: o.exchange_credit == null ? null : num(o.exchange_credit),
    exchangeFee: o.exchange_fee == null ? null : num(o.exchange_fee), shopDiscount, deliveryFee: num(o.delivery_fee),
    subtotal: num(o.subtotal), total: num(o.total),
  });
  const money = (n: number) => formatPrice(n);
  const totals: TotalLine[] = [{ key: "subtotal", label: W.subtotal, amount: num(o.subtotal), text: money(num(o.subtotal)) }];
  if (tv.credit > 0) totals.push({ key: "credit", label: fill(W.exchangeCredit, { number: o.exchange_of_number ?? "" }), amount: -tv.credit, text: `−${money(tv.credit)}` });
  if (tv.discount > 0) totals.push({ key: "discount", label: tv.free ? W.freeOrder : W.discount, amount: -tv.discount, text: `−${money(tv.discount)}` });
  if (o.reward_label && num(o.reward_amount) > 0) totals.push({ key: "reward", label: o.reward_label, amount: -num(o.reward_amount), text: `−${money(num(o.reward_amount))}` });
  const courier = o.courier_fee != null;
  if (o.method === "delivery" && !courier) totals.push({ key: "delivery", label: W.delivery, amount: tv.fee, text: tv.fee === 0 ? W.free : money(tv.fee) });
  for (const x of o.extra_fees ?? []) totals.push({ key: "fee", label: feeLabel(W, x.label), amount: num(x.amount), text: money(num(x.amount)) });
  const tvaAmount = num(o.tva_amount);
  if (o.tva_rate != null && tvaAmount > 0) {
    const included = o.tva_included !== false;
    // Included TVA is information only (amount 0 in the sum); added TVA counts.
    totals.push({ key: "tva", label: invoiceTvaLabel(W, num(o.tva_rate), included), amount: included ? 0 : tvaAmount, text: tvaValue(tvaAmount, included), muted: included });
  }

  const notes: string[] = [];
  if (courier && num(o.courier_fee) > 0) notes.push(fill(W.courierFee, { fee: money(num(o.courier_fee)) }));
  if (o.tva_number && o.tva_rate != null) notes.push(fill(W.tvaNumber, { number: o.tva_number }));

  // ---- status: Paid / To pay / Nothing to pay / CANCELLED, then refund lines
  const total = num(o.total);
  const depositPaid = o.deposit_status === "paid" ? num(o.deposit_amount) : 0;
  const toPay = Math.max(0, (cents(total) - cents(depositPaid) - cents(num(o.paid_amount))) / 100);
  const status: InvoiceStatus = cancelled
    ? { kind: "cancelled", text: W.cancelled }
    : o.status === "paid" ? { kind: "paid", text: W.status.paid }
    : total === 0 || toPay === 0 ? { kind: "nothing", text: W.status.nothing }
    : { kind: "toPay", text: fill(W.status.toPay, { amount: money(toPay) }) };
  const moneyLines: string[] = [];
  if (!cancelled && o.status !== "paid" && depositPaid > 0) moneyLines.push(fill(W.status.depositPaid, { amount: money(depositPaid) }));
  if (num(o.refund_owed) > 0) moneyLines.push(fill(W.status.refundOwed, { amount: money(num(o.refund_owed)) }));
  if (num(o.refunded) > 0) moneyLines.push(fill(W.status.refunded, { amount: money(num(o.refunded)) }));

  // ---- payment words (the back office's own: counter / Whish received / nothing to pay)
  const whishPaid = o.payment_method === "whish" && (o.status === "paid" || o.whish_status === "received");
  const payment = whishPaid ? W.paidWhish : invoicePayment(W, { method: o.method, payment: o.payment_method ?? "cod", source: o.source, total });

  // ---- policy (restaurants: none)
  const days = raw.shop.exchange_days;
  const own = raw.shop.invoice_policy ? ownerText(raw.shop.invoice_policy, lang, "en") : "";
  const policy = raw.shop.restaurant ? null : own || builtPolicy(raw.shop.policy_text, days, W);

  const address = o.method === "delivery" ? addressLines(o as never, W.floor) : null;
  return {
    lang,
    dir: lang === "ar" ? "rtl" : "ltr",
    number: o.display_number,
    date: dateFmt(lang).format(Date.parse(o.created_at)),
    shop: {
      name: raw.shop.name,
      tagline: raw.shop.tagline,
      logoUrl: raw.shop.logo_url,
      initials: shopInitials(raw.shop.name),
      whatsapp: raw.shop.whatsapp,
      instagram: raw.shop.instagram ? raw.shop.instagram.replace(/^@/, "") : null,
    },
    billedTo: {
      name: o.customer_name?.trim() || (o.source === "counter" ? W.walkIn : ""),
      phone: o.customer_phone,
      address,
    },
    payment,
    optionHeader: col.header,
    lines,
    totals,
    total,
    totalText: money(total),
    lbp: raw.shop.lbp_rate ? fill(W.lbp, { amount: new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Math.round((total * raw.shop.lbp_rate) / 1000) * 1000) }) : null,
    notes,
    status,
    money: moneyLines,
    exchangeOf: o.exchange_of_number,
    cancelled,
    gift: o.gift_wrap || o.gift_message ? { wrap: o.gift_wrap === true, message: o.gift_message || null } : null,
    policy,
  };
}

/** The sum of the lines that count (= the total, unless an exchange credit is bigger than the items: then the rest is refunded). */
export function linesSum(v: InvoiceView): number {
  return v.totals.reduce((s, l) => s + cents(l.amount), 0) / 100;
}
