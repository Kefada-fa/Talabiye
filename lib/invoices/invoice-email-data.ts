import "server-only";
import { brand } from "@/config/brand";
import { appUrl } from "@/lib/auth/redirect";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { rootDomain, shopUrl } from "@/lib/storefront/shop-url";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildInvoice } from "./invoice";
import { buildInvoiceEmail } from "./invoice-email";
import { invoicePdf } from "./pdf";
import { pdfFileName } from "./pdf-key";
import { getInvoiceDataForRender } from "./render-data";
import { invoiceLink } from "./share";

export type InvoiceMail =
  | { skip: string }
  | { subject: string; text: string; html: string; fromName: string; attachments: { filename: string; content: Uint8Array }[] };

/** The shop's full address for links in emails (subdomain, else APP_URL/<slug>). */
function shopBase(slug: string): string {
  if (rootDomain()) return shopUrl(slug);
  const app = new URL(appUrl());
  return shopUrl(slug, "", { mainHost: app.host, proto: app.protocol.replace(":", "") });
}

/**
 * Step 13.5: everything the customer's "Order confirmed" email needs, for ONE outbox row (server only, admin client):
 * the invoice view (the same numbers as the PDF), the tracking / invoice / My account links and the PDF itself
 * (restaurants: the 80 mm receipt). No PDF (e.g. no Chrome) = the email still goes, with the invoice link.
 * `skip` = don't send at all (order cancelled / refused, shop suspended, order gone).
 */
export async function invoiceMailFor(orderId: string): Promise<InvoiceMail> {
  const admin = createAdminClient();
  if (!admin) throw new Error("SUPABASE_SECRET_KEY is not set");
  const { data: o } = await admin
    .from("orders")
    .select("id, status, track_token, invoice_token, account_id, shops (slug, is_active)")
    .eq("id", orderId)
    .is("table_bill_id", null)
    .maybeSingle();
  const row = o as { status: string; track_token: string | null; invoice_token: string | null; account_id: string | null; shops: { slug: string; is_active: boolean } | null } | null;
  if (!row || !row.shops) return { skip: "order not found" };
  if (row.status === "cancelled" || row.status === "refused") return { skip: `order ${row.status}` };
  if (!row.shops.is_active) return { skip: "shop suspended" };

  const d = await getInvoiceDataForRender(orderId);
  if (!d) return { skip: "order not found" };
  const view = buildInvoice(d.raw);
  const base = shopBase(row.shops.slug);
  const links = {
    track: row.track_token ? `${base}/track/${row.track_token}` : null,
    invoice: row.invoice_token ? invoiceLink(base, row.invoice_token) : null,
    account: row.account_id ? `${base}/account` : null,
  };

  const attachments: { filename: string; content: Uint8Array }[] = [];
  try {
    let kind: "invoice" | "receipt" = "invoice";
    let drawn: unknown = { view, theme: d.theme, palette: d.palette };
    if (d.restaurant) {
      const r = await getReceiptOrder(orderId, admin as never);
      if (r) { kind = "receipt"; drawn = r; }
    }
    const bytes = await invoicePdf({ shopId: d.shopId, orderId, kind, drawn, origin: appUrl() });
    attachments.push({ filename: pdfFileName(view.number, kind), content: bytes });
  } catch (e) {
    console.warn("[invoice email] sent without the PDF:", e instanceof Error ? e.message : e);
  }

  const mail = buildInvoiceEmail({ view, name: d.raw.order.customer_name, links, attached: attachments.length > 0 });
  return { ...mail, fromName: `${view.shop.name} (via ${brand.name})`, attachments };
}
