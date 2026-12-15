import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { InvoiceSheet } from "@/lib/invoices/sheet";

export const metadata: Metadata = { title: t.invoiceDoc.invoice };

/** The order's A4 invoice (print popup: ?sheet=1). */
export default function InvoicePrintPage({ params }: PageProps<"/dashboard/invoices/[id]/print">) {
  return (
    <Suspense fallback={null}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: PageProps<"/dashboard/invoices/[id]/print">["params"] }) {
  return <InvoiceSheet id={(await params).id} kind="invoice" />;
}
