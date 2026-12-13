import { fill, t } from "@/lib/i18n";

/** Escapes text so it can't break or inject into the email HTML. */
function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * The sign-in code email (English for now): the shop's logo + name, the code, "expires in 10
 * minutes", plain and short. No links (nothing to click = nothing to fake).
 */
export function buildCodeEmail(input: { shopName: string; logoUrl: string | null; code: string }): { subject: string; text: string; html: string } {
  const e = t.account.email;
  const subject = fill(e.subject, { code: input.code, shop: input.shopName });
  const text = [
    fill(e.hello, { shop: input.shopName }),
    "",
    fill(e.yourCode, { code: input.code }),
    e.expires,
    "",
    e.notYou,
  ].join("\n");
  const logo = input.logoUrl && /^https:\/\//.test(input.logoUrl)
    ? `<img src="${esc(input.logoUrl)}" alt="" width="56" height="56" style="border-radius:50%;display:block;margin:0 auto 12px">`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font-family:Arial,Helvetica,sans-serif;color:#1d1d1b">
<div style="max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px;text-align:center">
${logo}<p style="margin:0 0 4px;font-size:16px;font-weight:bold">${esc(input.shopName)}</p>
<p style="margin:0 0 20px;font-size:14px;color:#5c5c58">${esc(e.htmlLead)}</p>
<p style="margin:0 0 20px;font-size:34px;font-weight:bold;letter-spacing:8px">${esc(input.code)}</p>
<p style="margin:0 0 6px;font-size:13px;color:#5c5c58">${esc(e.expires)}</p>
<p style="margin:0;font-size:12px;color:#8a8a85">${esc(e.notYou)}</p>
</div></body></html>`;
  return { subject, text, html };
}
