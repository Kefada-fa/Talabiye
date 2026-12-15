import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { InvoiceSheet } from "@/lib/invoices/sheet";

export const metadata: Metadata = { title: t.invoiceDoc.giftSlip };

/** The gift slip (no prices) (print popup: ?sheet=1). */
export default function GiftSlipPage({ params }: PageProps<"/dashboard/invoices/[id]/gift">) {
  return (
    <Suspense fallback={null}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: PageProps<"/dashboard/invoices/[id]/gift">["params"] }) {
  return <InvoiceSheet id={(await params).id} kind="gift" />;
}
