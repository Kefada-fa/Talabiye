import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getKitchenOrder } from "@/lib/restaurant/kitchen";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { KitchenTicket } from "@/components/backoffice/restaurant/kitchen-ticket";

const k = t.backoffice.restaurant.kitchen;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 50;

export const metadata: Metadata = { title: k.title };

/** Several kitchen tickets in one print (orders confirmed together): one ticket per page. */
export default function TicketsPage({ searchParams }: PageProps<"/dashboard/kitchen/tickets">) {
  return (
    <Suspense fallback={null}>
      <Tickets searchParams={searchParams} />
    </Suspense>
  );
}

async function Tickets({ searchParams }: { searchParams: PageProps<"/dashboard/kitchen/tickets">["searchParams"] }) {
  const raw = (await searchParams).ids;
  const ids = [...new Set((typeof raw === "string" ? raw : "").split(",").filter((x) => UUID.test(x)))].slice(0, MAX);
  const ctx = await getDashboardContext();
  if (!ctx.current || ids.length === 0) notFound();
  // The user's own session: RLS only returns orders of their shops (others are skipped).
  const orders = (await Promise.all(ids.map((id) => getKitchenOrder(id)))).filter((o) => o !== null);
  if (orders.length === 0) notFound();
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintNow label={k.ticket.printNow} />
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{k.ticket.back}</Link>
      </div>
      {orders.map((o) => (
        <KitchenTicket key={o.id} o={o} className="break-after-page" />
      ))}
    </div>
  );
}
