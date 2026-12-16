import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { buildInvoice } from "@/lib/invoices/invoice";
import { getPackingData, PACKING_MAX } from "@/lib/invoices/packing-data";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { PackingSlip } from "@/components/invoices/invoice-a4";

export const metadata: Metadata = { title: t.backoffice.invoiceSheet.packingTitle };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Packing slips (Step 13.4): ?ids=a,b,c — one A4 page per order, NO prices (members, right packing_print). */
export default function PackingPage({ searchParams }: PageProps<"/dashboard/live/packing">) {
  return (
    <Suspense fallback={null}>
      <Slips searchParams={searchParams} />
    </Suspense>
  );
}

async function Slips({ searchParams }: { searchParams: PageProps<"/dashboard/live/packing">["searchParams"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "packing_print")) notFound();
  const raw = (await searchParams).ids;
  const ids = [...new Set((typeof raw === "string" ? raw : "").split(",").filter((x) => UUID.test(x)))].slice(0, PACKING_MAX);
  const slips = await getPackingData(ctx.current.id, ids);
  if (slips.length === 0) notFound();
  const I = t.backoffice.invoiceSheet;
  return (
    <div className="flex flex-col items-center gap-4 bg-bo-page py-4 print:bg-white print:py-0">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={I.print} />
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border bg-bo-card px-4 font-semibold">{t.backoffice.restaurant.kitchen.ticket.back}</Link>
      </div>
      {slips.map((d) => (
        <PackingSlip key={d.orderId} view={buildInvoice(d.raw)} theme={d.theme} palette={d.palette} note={d.note} method={d.method} />
      ))}
    </div>
  );
}
