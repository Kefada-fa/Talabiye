import { t } from "@/lib/i18n";
import { getShopBySlug } from "@/lib/storefront/data";
import { openInvoice } from "@/lib/invoices/public";
import { getInvoiceDataForRender } from "@/lib/invoices/render-data";
import { buildInvoice } from "@/lib/invoices/invoice";
import { invoicePdf } from "@/lib/invoices/pdf";
import { pdfFileName } from "@/lib/invoices/pdf-key";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { createAdminClient } from "@/lib/supabase/admin";

const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** The customer's invoice PDF from the private link (same cache as the back office: a new PDF whenever it changes). */
export async function GET(request: Request, { params }: RouteContext<"/[slug]/invoice/[token]/pdf">) {
  const { slug, token } = await params;
  const shop = await getShopBySlug(slug);
  if (!shop) return text(t.invoicePage.notFoundTitle, 404);
  const r = await openInvoice(shop.id, token);
  if (!r.ok) return text(r.reason === "slow" ? t.invoicePage.slowText : t.invoicePage.notFoundTitle, r.reason === "slow" ? 429 : 404);
  const d = await getInvoiceDataForRender(r.orderId);
  if (!d) return text(t.invoicePage.notFoundTitle, 404);
  const view = buildInvoice(d.raw);
  let kind: "invoice" | "receipt" = "invoice";
  let drawn: unknown = { view, theme: d.theme, palette: d.palette };
  if (d.restaurant) {
    const o = await getReceiptOrder(d.orderId, createAdminClient() as never);
    if (!o) return text(t.invoicePage.notFoundTitle, 404);
    kind = "receipt";
    drawn = o;
  }
  try {
    const bytes = await invoicePdf({ shopId: d.shopId, orderId: d.orderId, kind, drawn, origin: new URL(request.url).origin });
    return new Response(Buffer.from(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${pdfFileName(view.number, kind)}"`,
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex",
      },
    });
  } catch (e) {
    console.error("invoice pdf (link)", e instanceof Error ? e.message : e);
    return text(t.backoffice.invoiceSheet.pdfFailed, 503);
  }
}
