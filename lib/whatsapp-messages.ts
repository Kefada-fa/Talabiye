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
  deposit: "مرحباً {name}! لتأكيد طلبك {order_number} ({total})، نرجو دفع عربون بقيمة {deposit}. سنرسل طلبك فور استلامه. شكراً!",
  whish: "مرحباً {name}! لإتمام طلبك {order_number}، يرجى إرسال {total} عبر Whish إلى {whish_name} ({whish_number}) قبل الساعة {pay_by}، ثم أرسل لنا صورة التحويل. شكراً!",
  onway_own: "مرحباً {name}! 🛵 طلبك {order_number} في الطريق إليك مع سائقنا. المبلغ المطلوب عند الاستلام: {to_pay}. نراك قريباً!",
  onway_company: "مرحباً {name}! 📦 طلبك {order_number} مع شركة التوصيل وفي الطريق إليك. المبلغ المطلوب عند الاستلام: {to_pay}. شكراً!",
  review: "مرحباً {name}! نتمنى أن يعجبك طلبك {order_number} ❤️\nهل تخبرنا برأيك؟ يستغرق دقيقة واحدة: {review_link}",
};

/** Small words inside the messages. */
export const MSG_WORDS: Record<MsgLang, { paid: string; pickup: string }> = {
  en: { paid: "nothing (already paid ✓)", pickup: "Pickup from the shop" },
  ar: { paid: "لا شيء (مدفوع ✓)", pickup: "استلام من المحل" },
};

/** The text to fill: Arabic orders get the Arabic text; English = the shop's own or the default. */
export function messageText(key: TemplateKey, lang: MsgLang, saved: string | null | undefined): string {
  if (lang === "ar") return AR_MESSAGES[key];
  return saved ?? t.backoffice.settings.templates.defaults[key];
}

export type MsgLine = { quantity: number; name: string; option: string | null; total: number };

/** "• 2 × Cotton T-Shirt (Size: 4Y) — $20.00", one per line. */
export function itemsText(lines: MsgLine[]): string {
  return lines.map((l) => `• ${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""} — ${formatPrice(l.total)}`).join("\n");
}

/** What the customer still pays at the door: total − a paid deposit; nothing once paid. */
export function amountToPay(o: { total: number; paid: boolean; depositPaid: number }, lang: MsgLang): string {
  if (o.paid) return MSG_WORDS[lang].paid;
  return formatPrice(Math.max(0, Math.round((o.total - o.depositPaid) * 100) / 100));
}

/**
 * The full message. The deposit request ends with the shop's "how to pay"
 * text; the Whish reminder with the shop's Whish note (both as typed).
 */
export function orderMessage(
  key: TemplateKey,
  lang: MsgLang,
  saved: string | null | undefined,
  values: Partial<Record<TemplatePlaceholder, string>>,
  extra?: string | null,
): string {
  const text = renderTemplate(messageText(key, lang, saved), values);
  return extra && extra.trim() ? `${text}\n\n${extra.trim()}` : text;
}
