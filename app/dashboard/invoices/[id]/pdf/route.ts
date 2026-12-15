import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getInvoiceData } from "@/lib/invoices/data";
import { buildInvoice } from "@/lib/invoices/invoice";
import { invoicePdf } from "@/lib/invoices/pdf";
import { pdfFileName } from "@/lib/invoices/pdf-key";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/**
 * Download the order's PDF (members, right invoice_download): the A4 invoice (?kind=gift = the gift slip);
 * restaurants = their 80 mm receipt. Made by the PDF maker, cached until anything on it changes.
 */
export async function GET(request: Request, { params }: RouteContext<"/dashboard/invoices/[id]/pdf">) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id) || !can(ctx.current.role, "invoice_download")) return text(t.notFound.title, 404);
  // The member's own session: RLS = only orders of their shop.
  const d = await getInvoiceData(ctx.current.id, id);
  if (!d) return text(t.notFound.title, 404);
  const wantGift = new URL(request.url).searchParams.get("kind") === "gift";
  const view = buildInvoice(d.raw);
  let kind: "invoice" | "gift" | "receipt" = "invoice";
  let drawn: unknown = { view, theme: d.theme, palette: d.palette };
  if (d.restaurant) {
    const o = await getReceiptOrder(id);
    if (!o) return text(t.notFound.title, 404);
    kind = "receipt";
    drawn = o;
  } else if (wantGift) {
    if (!view.gift) return text(t.notFound.title, 404);
    kind = "gift";
  }
  try {
    const bytes = await invoicePdf({ shopId: ctx.current.id, orderId: id, kind, drawn, origin: new URL(request.url).origin });
    return new Response(Buffer.from(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${pdfFileName(view.number, kind)}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    console.error("invoice pdf", e instanceof Error ? e.message : e);
    return text(t.backoffice.invoiceSheet.pdfFailed, 503);
  }
}
