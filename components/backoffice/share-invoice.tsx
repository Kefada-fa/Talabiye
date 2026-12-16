"use client";

import { useState } from "react";
import { t } from "@/lib/i18n";
import { waLink } from "@/lib/whatsapp";
import { invoiceLink, invoiceShareText } from "@/lib/invoices/share";

const S = t.backoffice.invoiceSheet;

/**
 * "Share invoice" (Step 13.3, right invoice_share): the customer's private invoice link on WhatsApp in the order's
 * language, or "Copy invoice link" when the order has no phone (walk-in, email only).
 */
export function ShareInvoice(p: {
  token: string; shopBase: string; shopName: string; number: string; name: string | null; phone: string | null; lang: string | null; className: string;
}) {
  const [copied, setCopied] = useState(false);
  const link = invoiceLink(p.shopBase, p.token);
  if (p.phone) {
    const text = invoiceShareText(p.lang, { name: p.name, number: p.number, shop: p.shopName, link });
    return <a href={waLink(p.phone, text)} target="_blank" rel="noopener noreferrer" className={p.className}>{S.shareWhatsApp}</a>;
  }
  return (
    <button
      type="button"
      className={p.className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(link);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2500);
        } catch {
          window.prompt(S.copyLink, link);
        }
      }}
    >
      <span aria-live="polite">{copied ? S.copied : S.copyLink}</span>
    </button>
  );
}
