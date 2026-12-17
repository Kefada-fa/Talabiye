/*
 * Step 13.5: the customer's "Order confirmed" email, built from the SAME invoice view as the A4 invoice / PDF
 * (buildInvoice), so the lines and totals always match the attached PDF. Pure (unit-tested).
 * Words = invoiceWords(view.lang) (Arabic comes in 13.6). Every text is escaped: names, items and options are
 * typed by people.
 */
import { formatPrice } from "@/lib/format";
import { fill } from "@/lib/i18n";
import type { InvoiceView } from "./invoice";
import { invoiceWords } from "./words";

export type InvoiceEmailInput = {
  view: InvoiceView;
  /** The customer's first name (or full name) for the greeting. */
  name: string | null;
  links: { track: string | null; invoice: string | null; account: string | null };
  /** The invoice PDF is attached. */
  attached: boolean;
};

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Only https links (or http on this computer: localhost / <shop>.localhost) go into the email. */
const safeLink = (u: string | null): u is string =>
  typeof u === "string" && /^(https:\/\/[^\s"<>]+|http:\/\/([a-z0-9-]+\.)*localhost(:\d+)?\/[^\s"<>]*)$/i.test(u);

export function buildInvoiceEmail(input: InvoiceEmailInput): { subject: string; text: string; html: string } {
  const { view } = input;
  const W = invoiceWords(view.lang);
  const E = W.email;
  const shop = view.shop.name;
  const name = input.name?.trim() || null;
  const hello = name ? fill(E.hello, { name }) : E.helloNoName;
  const lineText = (l: InvoiceView["lines"][number]) => {
    const label = l.options ? `${l.name} (${l.options})` : l.name;
    return { label, qty: l.qty, amount: l.free ? W.free : formatPrice(l.amount) };
  };
  const lines = view.lines.map(lineText);
  const links = [
    safeLink(input.links.track) ? { label: E.track, href: input.links.track } : null,
    safeLink(input.links.invoice) ? { label: E.seeInvoice, href: input.links.invoice } : null,
    safeLink(input.links.account) ? { label: E.account, href: input.links.account } : null,
  ].filter((x): x is { label: string; href: string } => x !== null);

  const subject = fill(E.subject, { number: view.number, shop });

  const text = [
    hello,
    "",
    fill(E.confirmed, { number: view.number, shop }),
    "",
    `${E.items}:`,
    ...lines.map((l) => `- ${l.qty} × ${l.label} — ${l.amount}`),
    "",
    ...view.totals.map((l) => `${l.label}: ${l.text}`),
    `${W.total}: ${view.totalText}${view.lbp ? ` (${view.lbp})` : ""}`,
    view.status.text,
    ...view.money,
    ...view.notes,
    "",
    ...(input.attached ? [E.attached] : []),
    ...links.map((l) => `${l.label}: ${l.href}`),
    "",
    fill(E.footer, { shop }),
  ].join("\n");

  const dir = view.dir;
  const align = dir === "rtl" ? "right" : "left";
  const end = dir === "rtl" ? "left" : "right";
  const row = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:3px 0;color:${strong ? "#1d1d1b" : "#5c5c58"};${strong ? "font-weight:bold;font-size:16px;" : ""}">${esc(label)}</td>` +
    `<td style="padding:3px 0;text-align:${end};${strong ? "font-weight:bold;font-size:16px;" : ""}white-space:nowrap">${esc(value)}</td></tr>`;
  const logo = view.shop.logoUrl && /^https:\/\//.test(view.shop.logoUrl)
    ? `<img src="${esc(view.shop.logoUrl)}" alt="" width="56" height="56" style="border-radius:50%;display:block;margin:0 auto 10px">`
    : "";
  const buttons = links
    .map((l, i) =>
      `<a href="${esc(l.href)}" style="display:inline-block;margin:4px;padding:12px 18px;border-radius:999px;text-decoration:none;font-weight:bold;font-size:14px;` +
      (i === 0 ? "background:#1d1d1b;color:#ffffff" : "background:#ffffff;color:#1d1d1b;border:1px solid #d6d3cf") + `">${esc(l.label)}</a>`)
    .join("");

  const html = `<!doctype html><html dir="${dir}"><body style="margin:0;padding:24px;background:#f6f6f4;font-family:Arial,Helvetica,sans-serif;color:#1d1d1b">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px;text-align:${align}">
<div style="text-align:center">${logo}<p style="margin:0 0 18px;font-size:16px;font-weight:bold">${esc(shop)}</p></div>
<p style="margin:0 0 6px;font-size:15px">${esc(hello)}</p>
<p style="margin:0 0 18px;font-size:15px">${esc(fill(E.confirmed, { number: view.number, shop }))}</p>
<p style="margin:0 0 6px;font-size:13px;font-weight:bold;text-transform:uppercase;${dir === "rtl" ? "" : "letter-spacing:1px;"}color:#5c5c58">${esc(E.items)}</p>
<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">
${lines.map((l) => `<tr><td style="padding:6px 0;border-bottom:1px solid #eeeae6">${esc(`${l.qty} × ${l.label}`)}</td><td style="padding:6px 0;border-bottom:1px solid #eeeae6;text-align:${end};white-space:nowrap">${esc(l.amount)}</td></tr>`).join("\n")}
</table>
<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px;margin-top:10px">
${view.totals.map((l) => row(l.label, l.text)).join("\n")}
${row(W.total, view.totalText, true)}
</table>
${view.lbp ? `<p style="margin:2px 0 0;font-size:12px;color:#5c5c58;text-align:${end}">${esc(view.lbp)}</p>` : ""}
<p style="margin:10px 0 0;font-size:14px;font-weight:bold;text-align:${end}">${esc(view.status.text)}</p>
${[...view.money, ...view.notes].map((m) => `<p style="margin:4px 0 0;font-size:13px;color:#5c5c58;text-align:${end}">${esc(m)}</p>`).join("\n")}
${input.attached ? `<p style="margin:20px 0 0;font-size:14px">📎 ${esc(E.attached)}</p>` : ""}
${buttons ? `<div style="margin:20px 0 0;text-align:center">${buttons}</div>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:#8a8a85;text-align:center">${esc(fill(E.footer, { shop }))}</p>
</div></body></html>`;

  return { subject, text, html };
}
