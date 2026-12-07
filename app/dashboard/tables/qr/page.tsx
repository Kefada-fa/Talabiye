import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getTableQrs } from "@/lib/backoffice/tables";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";

const tt = t.backoffice.tables;
const p = tt.print;

export const metadata: Metadata = { title: p.sheetTitle };

/** "Print all (A4)": one card per shown table — QR, table name, the shop. Members only (codes are private). */
export default function QrSheetPage() {
  return (
    <Suspense fallback={null}>
      <Sheet />
    </Suspense>
  );
}

async function Sheet() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const qrs = (await getTableQrs(ctx.current.id, ctx.current.slug)).filter((q) => q.visible);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={t.backoffice.restaurant.kitchen.ticket.printNow} />
        <Link href="/dashboard/live?tab=tables" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{p.back}</Link>
      </div>
      <ul className="grid grid-cols-2 gap-4 bg-white text-black print:gap-[6mm] sm:grid-cols-3">
        {qrs.map((q) => (
          <li key={q.id} className="flex break-inside-avoid flex-col items-center gap-2 rounded-2xl border-2 border-black p-4 text-center">
            <p className="text-sm font-semibold">{ctx.current?.name}</p>
            <div className="w-full max-w-[55mm] [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: q.svg }} role="img" aria-label={fill(tt.qrAlt, { name: q.name })} />
            <p className="text-2xl font-bold">{fill(tt.tableN, { name: q.name })}</p>
            <p className="text-sm">{p.scan}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
