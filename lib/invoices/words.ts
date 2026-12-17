/*
 * The invoice / gift slip / receipt / invoice email words in the ORDER's language. English = lib/i18n/en.ts
 * (t.invoiceDoc + the receipt, payment and TVA words); Arabic = a small built-in set (Step 13.6) until the full
 * Arabic dictionary (Step 18b), same keys. Owner texts (item names, policy, gift wrap label…) use ownerText() and
 * stay as the owner typed them. The packing slip is for the shop's packers: always English.
 */
import { fill, t } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n/owner-text";

const k = t.backoffice.restaurant.kitchen;

const EN = {
  ...t.invoiceDoc,
  no: k.no,
  floor: k.floor,
  paidWhish: t.payment.counter.whish,
  pay: { delivery: t.payment.delivery, pickup: t.payment.pickup, dine_in: t.payment.dine_in, counter: t.payment.counter, nothing: t.payment.nothing },
  tva: { line: t.tva.line, lineIncluded: t.tva.lineIncluded },
  receipt: {
    ...k.receipt,
    types: k.types,
    table: k.table,
    customer: k.ticket.customer,
    rewardLine: t.loyalty.checkout.line,
    freeReward: t.loyalty.free,
    walkIn: t.backoffice.newOrder.counter.walkIn,
  },
};
export type InvoiceWords = typeof EN;

/**
 * Inside Arabic (right-to-left) sentences, every value ($23.00, GLOD-0016, a name…) is wrapped in a FIRST-STRONG
 * ISOLATE (U+2068 … U+2069: its own direction, numbers = left to right), so "$23.00" never turns into "23.00$" and a number never swaps places with its words.
 */
function isolate<T>(x: T): T {
  if (typeof x === "string") return x.replace(/\{(\w+)\}/g, "\u2068{$1}\u2069") as T;
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, isolate(v)])) as T;
  return x;
}

const AR: InvoiceWords = isolate({
  ...EN,
  email: {
    subject: "تم تأكيد طلبك {number} من {shop}",
    hello: "مرحبا {name}،",
    helloNoName: "مرحبا،",
    confirmed: "تم تأكيد طلبك {number}. شكراً لطلبك من {shop}!",
    items: "طلبك",
    attached: "فاتورتك مرفقة بصيغة PDF.",
    seeInvoice: "عرض الفاتورة",
    track: "تتبّع طلبك",
    account: "طلباتي ومكافآتي",
    footer: "وصلك هذا البريد لأنك طلبت من {shop} بهذا العنوان.",
  },
  invoice: "فاتورة",
  pageHeading: "فاتورة {number}",
  pageDownload: "تحميل PDF",
  giftWrapFee: "تغليف هدية",
  giftSlip: "إيصال هدية",
  billedTo: "فاتورة باسم",
  payment: "الدفع",
  pickup: "استلام من المحل",
  item: "الصنف",
  options: "الخيارات",
  qty: "الكمية",
  price: "السعر",
  amount: "المبلغ",
  code: "رمز {code}",
  free: "مجاناً",
  subtotal: "المجموع الفرعي",
  discount: "خصم",
  freeOrder: "طلب مجاني",
  exchangeCredit: "رصيد الاستبدال ({number})",
  delivery: "التوصيل",
  total: "المجموع",
  lbp: "\u2068≈ {amount}\u2069 ل.ل.", // "≈ 2,059,000" stays together, before the currency
  courierFee: "رسوم التوصيل {fee}: تُدفع نقداً للسائق.",
  exchangeOf: "استبدال للطلب {number}",
  cancelled: "ملغى",
  status: {
    paid: "مدفوع",
    toPay: "المطلوب دفعه {amount}",
    nothing: "لا شيء للدفع",
    refundOwed: "مبلغ مستحق للزبون {amount}",
    refunded: "تم ردّ {amount}",
    depositPaid: "تم دفع العربون {amount}",
  },
  tvaNumber: "الرقم الضريبي {number}",
  gift: "هدية",
  giftWrap: "مغلّفة كهدية",
  giftMessage: "رسالة الهدية",
  giftFor: "إلى",
  policyTitle: "سياسة الإرجاع والاستبدال",
  policyDays: "نرحّب بالاستبدال خلال {days} أيام من التوصيل، بحالته الأصلية. رسوم توصيل البديل على الزبون.",
  policyAny: "نرحّب بالاستبدال بحالته الأصلية. رسوم توصيل البديل على الزبون.",
  policyDaysLine: "الاستبدال خلال {days} أيام من التوصيل.",
  thanks: "شكراً لاختيارك {shop}",
  whatsapp: "واتساب {number}",
  instagram: "إنستغرام \u2068@{handle}\u2069", // "@" stays in front of the handle
  powered: "بدعم من {brand}",
  walkIn: "زبون في المحل",
  no: "بدون {name}",
  floor: "طابق",
  paidWhish: "مدفوع عبر Whish",
  pay: {
    delivery: { cod: "الدفع نقداً عند التوصيل", whish: "Whish" },
    pickup: { cod: "الدفع نقداً عند الاستلام", whish: "Whish" },
    dine_in: { cod: "الدفع على الطاولة عند طلب الحساب", whish: "الدفع على الطاولة عند طلب الحساب (Whish أو نقداً)" },
    counter: { cod: "مدفوع نقداً في المحل", whish: "مدفوع عبر Whish" },
    nothing: "لا شيء للدفع",
  },
  tva: { line: "TVA {rate}%", lineIncluded: "TVA {rate}% (ضمن السعر)" },
  receipt: {
    ...EN.receipt,
    order: "طلب {number}",
    subtotal: "المجموع الفرعي",
    delivery: "التوصيل",
    free: "مجاناً",
    total: "المجموع",
    lbp: "\u2068≈ {amount}\u2069 ل.ل.",
    discount: "خصم",
    exchangeCredit: "رصيد الاستبدال ({number})",
    freeOrder: "طلب مجاني",
    exchangeFee: "توصيل الاستبدال",
    kept: "بدون ردّ مبلغ (احتفظ به المحل)",
    cash: "المبلغ المستلم نقداً",
    change: "الباقي",
    tvaNumber: "الرقم الضريبي {number}",
    phone: "هاتف {phone}",
    thanks: "شكراً لكم!",
    types: { delivery: "توصيل", pickup: "استلام", dine_in: "في المطعم" },
    table: "طاولة {table}",
    customer: "الزبون: {name}",
    rewardLine: "مكافأة: {label}",
    freeReward: "مجاناً (مكافأة)",
    walkIn: "زبون في المحل",
  },
});

export function invoiceWords(lang: Lang | string | null | undefined): InvoiceWords {
  return lang === "ar" ? AR : EN;
}

/** The payment words (= shopPaymentText) in the invoice's language: counter sales were paid on the spot, free = nothing to pay. */
export function invoicePayment(W: InvoiceWords, o: { method: string; payment: string | null; source: string | null; total: number }): string {
  const pay = o.payment === "whish" ? "whish" : "cod";
  if (o.total === 0 && o.method !== "dine_in") return W.pay.nothing;
  if (o.source === "counter") return W.pay.counter[pay];
  const m = o.method === "pickup" || o.method === "dine_in" ? o.method : "delivery";
  return W.pay[m][pay];
}

/** A fee line's label: the DEFAULT gift wrap label (saved in English on the order) in the invoice's language; the
 * owner's own label stays as typed. */
export function feeLabel(W: InvoiceWords, label: string): string {
  return label === EN.giftWrapFee ? W.giftWrapFee : label;
}

/** "TVA 11% (included)" / "TVA 11%" in the invoice's language. */
export function invoiceTvaLabel(W: InvoiceWords, rate: number, included: boolean): string {
  return fill(included ? W.tva.lineIncluded : W.tva.line, { rate: String(Math.round(rate * 100) / 100) });
}
