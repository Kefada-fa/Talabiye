/*
 * Step 14.4 "Tell me when it's back": the WhatsApp message (the customer's language, EN / AR built in like the other
 * messages) and the email (pure, unit-tested). Values inside Arabic sentences are isolated so a "$" or a Latin name
 * never flips the line.
 */
import { fill } from "@/lib/i18n";

const ISO = (x: string) => `⁨${x}⁩`;

const EN = {
  wa: "Hi{name}! Good news from {shop}: {item} is back in stock. Order it here: {link}",
  subject: "{item} is back at {shop}",
  body: "Good news! {item} is back in stock at {shop}.",
  cta: "Order it now",
  why: "You asked {shop} to tell you when it's back.",
};
const AR = {
  wa: "مرحبا{name}! خبر حلو من {shop}: {item} رجع متوفّر. فيك تطلبه من هون: {link}",
  subject: "{item} رجع متوفّر عند {shop}",
  body: "خبر حلو! {item} رجع متوفّر عند {shop}.",
  cta: "اطلبه الآن",
  why: "طلبت من {shop} يخبرك لما يرجع.",
};

export type WaitMsg = { lang: string; shop: string; item: string; option: string | null; link: string; name?: string | null };

const words = (lang: string) => (lang === "ar" ? AR : EN);
const itemText = (m: WaitMsg) => (m.option ? `${m.item} (${m.option})` : m.item);
const vals = (m: WaitMsg) => {
  const ar = m.lang === "ar";
  const first = m.name?.trim().split(/\s+/)[0];
  return {
    name: first ? ` ${ar ? ISO(first) : first}` : "",
    shop: ar ? ISO(m.shop) : m.shop,
    item: ar ? ISO(itemText(m)) : itemText(m),
    link: m.link,
  };
};

export function backInStockMessage(m: WaitMsg): string {
  return fill(words(m.lang).wa, vals(m));
}

export function backInStockEmail(m: WaitMsg): { subject: string; text: string; html: string; dir: "rtl" | "ltr" } {
  const w = words(m.lang);
  const v = vals(m);
  const dir = m.lang === "ar" ? "rtl" : "ltr";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const subject = fill(w.subject, { item: itemText(m), shop: m.shop });
  const body = fill(w.body, v);
  const why = fill(w.why, { shop: v.shop });
  const text = `${body}\n\n${w.cta}: ${m.link}\n\n${why}`;
  const html =
    `<div dir="${dir}" style="font-family:Arial,'Noto Naskh Arabic',sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:520px">` +
    `<p>${esc(body)}</p>` +
    `<p><a href="${esc(m.link)}" style="display:inline-block;background:#1a1a1a;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">${esc(w.cta)}</a></p>` +
    `<p style="color:#555;font-size:13px">${esc(why)}</p></div>`;
  return { subject, text, html, dir };
}
