import "server-only";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { GiftSlip, InvoiceA4 } from "@/components/invoices/invoice-a4";
import { buildInvoice } from "./invoice";
import { getInvoiceData } from "./data";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Back office: the A4 invoice or the gift slip of one order (members, right invoice_print). Restaurants have no A4
 * invoice: their 80 mm receipt IS the invoice (→ the receipt page).
 */
export async function InvoiceSheet({ id, kind }: { id: string; kind: "invoice" | "gift" }) {
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  if (!can(ctx.current.role, "invoice_print")) notFound();
  const d = await getInvoiceData(ctx.current.id, id);
  if (!d) notFound();
  if (d.restaurant) redirect(`/dashboard/kitchen/receipt/${id}`);
  const view = buildInvoice(d.raw);
  const I = t.backoffice.invoiceSheet;
  return (
    <div className="flex flex-col items-center gap-4 bg-bo-page py-4 print:bg-white print:py-0">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={I.print} />
        <Link href={`/dashboard/invoices/${id}`} className="inline-flex min-h-11 items-center rounded-xl border border-bo-border bg-bo-card px-4 font-semibold">{I.back}</Link>
      </div>
      {kind === "gift" ? <GiftSlip view={view} theme={d.theme} palette={d.palette} /> : <InvoiceA4 view={view} theme={d.theme} palette={d.palette} />}
    </div>
  );
}
