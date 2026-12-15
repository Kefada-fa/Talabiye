/**
 * The WhatsApp messages staff send to a customer (Step 11 A2), in the
 * ORDER's language. English = the shop's own text (Settings → WhatsApp
 * messages) or the default; Arabic = the built-in Arabic text for now
 * (owners edit English only — Arabic editing comes with the translation
 * step). Opened with wa.me (lib/whatsapp.ts); nothing is sent by the app.
 */
import { t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { renderTemplate, type TemplatePlaceholder } from "@/lib/settings/templates";
import type { TemplateKey } from "@/lib/settings/validate";

export type MsgLang = "en" | "ar";
export const msgLang = (x: unknown): MsgLang => (x === "ar" ? "ar" : "en");

/** Built-in Arabic texts (same placeholders as the English ones). */
export const AR_MESSAGES: Record<TemplateKey, string> = {
  confirm: "مرحباً {name}! ✅ تم تأكيد طلبك {order_number}.\n\n{items}\n\nالمجموع: {total}\nالتوصيل إلى: {address}\n\nشكراً لطلبك من {shop}!",
  deposit: "مرحباً {name}! لتأكيد طلبك {order_number} ({total})، نرجو دفع عربون بقيمة {deposit}، وسنرسل طلبك فور استلام العربون. شكراً!",
  whish: "مرحباً {name}! لإتمام طلبك {order_number}، يرجى إرسال {to_pay} عبر Whish إلى {whish_name} ({whish_number}) قبل الساعة {pay_by}، مع كتابة رقم الطلب في ملاحظة التحويل، ثم إرسال صورة التحويل لنا. شكراً!",
  onway_own: "مرحباً {name}! 🛵 طلبك {order_number} في الطريق إليك مع سائقنا. المبلغ المطلوب عند الاستلام: {to_pay}. نراك قريباً!",
  onway_company: "مرحباً {name}! 📦 طلبك {order_number} مع شركة التوصيل وفي الطريق إليك، وسيتصلون بك قبل التسليم. المبلغ المطلوب عند الاستلام: {to_pay}. شكراً!",
  review: "مرحباً {name}! نتمنى أن يكون طلبك {order_number} قد أعجبك ❤️\nشاركنا رأيك، لن يستغرق أكثر من دقيقة: {review_link}",
};

/** Small words and sentences inside the messages. */
export const MSG_WORDS: Record<MsgLang, { paidSentence: string; courierSentence: string; courierFee: string; pickup: string; asap: string; depositWhish: string | null; track: string; my: string;
  money: Record<MsgMoneyKind, string> }> = {
  en: {
    money: { discount: "Discount", credit: "Exchange credit", reward: "Reward", delivery: "Delivery", free: "Free", tva: "TVA", fee: "" },
    track: "Follow your order: {track_link}",
    my: "See your orders and rewards: {my_link}",
    paidSentence: "Already paid — nothing to pay on delivery.",
    courierSentence: "Your order is paid — just pay the delivery fee to the driver.",
    courierFee: "Delivery fee {fee}: pay it in cash to the driver.",
    pickup: "Pickup from the shop",
    asap: "as soon as possible",
    depositWhish: null, // English gets the shop's own "how to pay" text instead
  },
  ar: {
    money: { discount: "خصم", credit: "رصيد الاستبدال", reward: "مكافأة", delivery: "التوصيل", free: "مجاني", tva: "الضريبة", fee: "" },
    track: "تابع طلبك هنا: {track_link}",
    my: "طلباتك ومكافآتك: {my_link}",
    paidSentence: "طلبك مدفوع، لا يوجد مبلغ للدفع عند الاستلام.",
    courierSentence: "طلبك مدفوع، فقط ادفع رسوم التوصيل للسائق.",
    courierFee: "رسوم التوصيل {fee}: تُدفع نقداً للسائق.",
    pickup: "استلام من المحل",
    asap: "في أقرب وقت",
    depositWhish: "يمكنك إرساله عبر Whish إلى {whish_number} ({whish_name}).",
  },
};

const ON_THE_WAY: TemplateKey[] = ["onway_own", "onway_company"];
/** Messages that end with the tracking link (Step 11 C2) when the text doesn't place {track_link} itself. */
export const WITH_TRACKING: TemplateKey[] = ["confirm", "whish", "onway_own", "onway_company"];

/** The text to fill: Arabic orders get the Arabic text; English = the shop's own or the default. */
export function messageText(key: TemplateKey, lang: MsgLang, saved: string | null | undefined): string {
  if (lang === "ar") return AR_MESSAGES[key];
  return saved ?? t.backoffice.settings.templates.defaults[key];
}

export type MsgLine = { quantity: number; name: string; option: string | null; total: number };
/** The money lines under the items, so items + these lines = the total (S12-1). amount < 0 = comes off. */
export type MsgMoneyKind = "discount" | "credit" | "reward" | "delivery" | "free" | "tva" | "fee";
export type MsgMoney = { kind: MsgMoneyKind; amount: number; label?: string };

/** "• 2 × Cotton T-Shirt (Size: 4Y) — $20.00", one per line; then "Discount −$2.00", "Delivery $4.00"… */
export function itemsText(lines: MsgLine[], money: MsgMoney[] = [], lang: MsgLang = "en"): string {
  const items = lines.map((l) => `• ${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""} — ${formatPrice(l.total)}`);
  const W = MSG_WORDS[lang].money;
  const more = money.map((m) => {
    const label = m.label ? (m.kind === "fee" ? m.label : `${W[m.kind]} (${m.label})`) : W[m.kind];
    const value = m.kind === "delivery" && m.amount === 0 ? W.free : m.amount < 0 ? `−${formatPrice(-m.amount)}` : formatPrice(m.amount);
    return `${label}: ${value}`;
  });
  return [...items, ...more].join("\n");
}

/** What the customer still pays at the door: total − a paid deposit; 0 once paid. */
export function leftToPay(o: { total: number; paid: boolean; depositPaid: number }): number {
  if (o.paid) return 0;
  return Math.max(0, Math.round((o.total - o.depositPaid) * 100) / 100);
}

/**
 * Nothing left to pay: the sentence holding {to_pay} ("To pay on delivery:
 * {to_pay}.") becomes "Already paid — nothing to pay on delivery." Works on
 * the shop's own English text too (whatever sentence holds {to_pay}).
 */
export function paidInstead(text: string, lang: MsgLang, courierPays = false): string {
  // Items-only Whish: paid, but the customer still pays the delivery company's fee to its driver.
  const sentence = courierPays ? MSG_WORDS[lang].courierSentence : MSG_WORDS[lang].paidSentence;
  return text.replace(/(^|[.!?؟\n]\s*)[^.!?؟\n]*\{to_pay\}[^.!?؟\n]*[.!?؟]?/, (_m, lead: string) => lead + sentence);
}

/** Whish time already passed: "before {pay_by}" → "as soon as possible". */
export function overdueInstead(text: string, lang: MsgLang): string {
  const asap = MSG_WORDS[lang].asap;
  return text.replace(lang === "ar" ? /قبل الساعة \{pay_by\}/g : /before \{pay_by\}/gi, asap).replace(/\{pay_by\}/g, asap);
}

export type MessageOptions = {
  /** The shop's own text added at the end (deposit "how to pay", Whish note). English only: owners type English for now. */
  extra?: string | null;
  /** Nothing to pay at the door (paid by Whish, or the deposit covers it all). */
  nothingToPay?: boolean;
  /** Items-only Whish: "paid — just pay the delivery fee to the driver" instead of "nothing to pay". */
  courierPays?: boolean;
  /** Items-only Whish: the delivery fee to pay in cash to the driver ("$4.00"), added to the Whish reminder. */
  courierFee?: string | null;
  /** The Whish time has passed. */
  overdue?: boolean;
  /** The shop takes Whish (adds the Arabic "send it on Whish" line to a deposit request). */
  whishOn?: boolean;
};

/** The full message, in the order's language. */
export function orderMessage(
  key: TemplateKey,
  lang: MsgLang,
  saved: string | null | undefined,
  values: Partial<Record<TemplatePlaceholder, string>>,
  opts: MessageOptions = {},
): string {
  let text = messageText(key, lang, saved);
  if (opts.nothingToPay && ON_THE_WAY.includes(key)) text = paidInstead(text, lang, opts.courierPays);
  if (opts.overdue && key === "whish") text = overdueInstead(text, lang);
  // Items-only Whish: the reminder also says the delivery fee is paid in cash to the driver.
  if (key === "whish" && opts.courierFee) text = `${text}\n${MSG_WORDS[lang].courierFee.replace("{fee}", opts.courierFee)}`;
  const line = MSG_WORDS[lang].depositWhish;
  if (key === "deposit" && opts.whishOn && line) text = `${text} ${line}`;
  if (values.track_link && WITH_TRACKING.includes(key) && !text.includes("{track_link}")) text = `${text}\n\n${MSG_WORDS[lang].track}`;
  // The confirmation also says where to see orders + rewards (My account, email sign-in) when the order
  // has an email, unless the text places {my_link} / {account_link} itself.
  if (values.my_link && key === "confirm" && !text.includes("{my_link}") && !text.includes("{account_link}")) text = `${text}\n${MSG_WORDS[lang].my}`;
  const out = renderTemplate(text, values);
  const extra = lang === "en" ? opts.extra?.trim() : null; // never English owner text inside an Arabic message
  return extra ? `${out}\n\n${extra}` : out;
}
