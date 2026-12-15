import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { readRender } from "@/lib/invoices/render-token";
import { getInvoiceDataForRender } from "@/lib/invoices/render-data";
import { buildInvoice } from "@/lib/invoices/invoice";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { createAdminClient } from "@/lib/supabase/admin";
import { GiftSlip, InvoiceA4 } from "@/components/invoices/invoice-a4";
import { ReceiptSheet } from "@/components/invoices/receipt-80";

/*
 * ONLY for the PDF maker's own headless browser (Step 13.2): draws one sheet when the link carries a valid
 * signed token for THIS order (2 minutes). Anyone else gets 404. Never indexed.
 */
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function RenderInvoicePage(props: PageProps<"/render/invoice/[id]">) {
  return (
    <Suspense fallback={null}>
      <Sheet {...props} />
    </Suspense>
  );
}

async function Sheet({ params, searchParams }: PageProps<"/render/invoice/[id]">) {
  await connection();
  const { id } = await params;
  const k = (await searchParams).k;
  const kind = UUID.test(id) ? readRender(typeof k === "string" ? k : null, id) : null;
  if (!kind) notFound();
  if (kind === "receipt") {
    const o = await getReceiptOrder(id, createAdminClient() as never);
    if (!o) notFound();
    return <div data-pdf="receipt" className="bg-white"><ReceiptSheet o={o} /></div>;
  }
  const d = await getInvoiceDataForRender(id);
  if (!d) notFound();
  const view = buildInvoice(d.raw);
  return (
    <div data-pdf={kind} className="bg-white">
      {kind === "gift" ? <GiftSlip view={view} theme={d.theme} palette={d.palette} /> : <InvoiceA4 view={view} theme={d.theme} palette={d.palette} />}
    </div>
  );
}
