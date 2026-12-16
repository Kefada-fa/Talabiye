/*
 * "Share invoice" (Step 13.3): the WhatsApp text with the private invoice link, in the ORDER's language
 * (English / Arabic built in, like the other WhatsApp messages).
 */
import { fill, t } from "@/lib/i18n";

const AR = "مرحبا {name}، هذه فاتورتك {number} من {shop}: {link}";

/** Full address of the private invoice page (shopBase = the shop's full address, e.g. https://glow.talabiye.com). */
export function invoiceLink(shopBase: string, token: string): string {
  return `${shopBase.replace(/\/+$/, "")}/invoice/${token}`;
}

export function invoiceShareText(lang: string | null | undefined, v: { name: string | null; number: string; shop: string; link: string }): string {
  const ar = lang === "ar";
  const tpl = ar ? AR : t.backoffice.invoiceSheet.shareText;
  const text = fill(tpl, { name: v.name?.trim() || "", number: v.number, shop: v.shop, link: v.link });
  // No name: drop the empty greeting word cleanly ("Hi , …" → "Hi, …").
  return text.replace(/ ،/, "،").replace(/ ,/, ",");
}
