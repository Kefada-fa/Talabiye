import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getKitchenOrder } from "@/lib/restaurant/kitchen";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";

const k = t.backoffice.restaurant.kitchen;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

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
  const type = o.method === "dine_in" && o.table ? (o.round ? fill(k.tableRound, { table: o.table, n: o.round }) : fill(k.table, { table: o.table })) : k.types[o.method];
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintNow label={k.ticket.printNow} />
        <Link href="/dashboard/kitchen" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{k.ticket.back}</Link>
      </div>
      {/* 80 mm roll: about 72 mm printable. */}
      <article className="kitchen-ticket w-[72mm] bg-white p-2 font-mono text-[13px] leading-snug text-black">
        <h1 className="text-center text-2xl font-bold">{o.number}</h1>
        <p className="text-center text-lg font-bold uppercase">{type}</p>
        {o.time && o.day && <p className="text-center text-base font-bold">{fill(k.forTime, { day: o.day, time: o.time })}</p>}
        <p className="text-center">{fill(k.ticket.placed, { time: clock.format(Date.parse(o.createdAt)) })}</p>
        {o.customer && <p className="text-center">{fill(k.ticket.customer, { name: o.customer })}</p>}
        {o.changed !== null && <p className="text-center font-bold">*** {k.changed} ***{o.changed ? ` ${o.changed}` : ""}</p>}
        {o.address && <p className="text-center font-bold">{o.address}</p>}
        {o.pin && <p className="text-center text-[11px]">{fill(k.ticket.pin, { lat: o.pin.lat, lng: o.pin.lng })}</p>}
        <hr className="my-2 border-dashed border-black" />
        <ul className="flex flex-col gap-2">
          {o.lines.map((l, i) => (
            <li key={i}>
              <p className="text-base font-bold">{l.quantity} × {l.name}{l.option ? ` (${l.option})` : ""}</p>
              {l.deal.map((d, j) => <p key={`d${j}`} className="ps-3">&gt; {d.step}: {d.item}</p>)}
              {l.addons.map((a, j) => <p key={`a${j}`} className="ps-3">+ {a}</p>)}
              {l.removals.map((r, j) => <p key={`r${j}`} className="ps-3 font-bold uppercase">{fill(k.no, { name: r })}</p>)}
              {l.note && <p className="ps-3 italic">** {l.note} **</p>}
            </li>
          ))}
        </ul>
        {o.notes && (
          <>
            <hr className="my-2 border-dashed border-black" />
            <p>{fill(k.notes, { text: o.notes })}</p>
          </>
        )}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center">{fill(k.ticket.items, { n: o.lines.reduce((a, l) => a + l.quantity, 0) })}</p>
        <p className="text-center font-bold">{fill(k.ticket.payment, { method: o.payment })}</p>
      </article>
    </div>
  );
}
