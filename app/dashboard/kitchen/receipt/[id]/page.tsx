import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { ReceiptSheet } from "@/components/invoices/receipt-80";

const k = t.backoffice.restaurant.kitchen;
const r = k.receipt;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: k.printReceipt };

/**
 * 80 mm CUSTOMER receipt (with prices): goes with the delivery / pickup
 * bag or to the table. The kitchen ticket (no prices) is the cooks' copy.
 */
export default function ReceiptPage({ params }: PageProps<"/dashboard/kitchen/receipt/[id]">) {
  return (
    <Suspense fallback={null}>
      <Receipt params={params} />
    </Suspense>
  );
}

async function Receipt({ params }: { params: PageProps<"/dashboard/kitchen/receipt/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  // The user's own session: RLS only returns orders of their shops.
  const o = await getReceiptOrder(id);
  if (!o) notFound();
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={k.ticket.printNow} />
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{k.ticket.back}</Link>
        <p className="text-sm text-bo-muted">{r.hint}</p>
      </div>
      <ReceiptSheet o={o} />
    </div>
  );
}
