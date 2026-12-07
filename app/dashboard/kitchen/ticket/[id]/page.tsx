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

export const metadata: Metadata = { title: k.title };

/** 80 mm kitchen ticket: big, black on white, no prices. Prints by itself. */
export default function TicketPage({ params }: PageProps<"/dashboard/kitchen/ticket/[id]">) {
  return (
    <Suspense fallback={null}>
      <Ticket params={params} />
    </Suspense>
  );
}

async function Ticket({ params }: { params: PageProps<"/dashboard/kitchen/ticket/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  // The user's own session: RLS only returns orders of their shops.
  const o = await getKitchenOrder(id);
  if (!o) notFound();
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintNow label={k.ticket.printNow} />
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{k.ticket.back}</Link>
      </div>
      <KitchenTicket o={o} />
    </div>
  );
}
