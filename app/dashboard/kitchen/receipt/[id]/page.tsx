import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { totalsView } from "@/lib/orders/exchange";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getReceiptOrder } from "@/lib/restaurant/kitchen";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { lbpAmount } from "@/lib/storefront/view";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { formatLbp } from "@/lib/orders/counter";

const k = t.backoffice.restaurant.kitchen;
const r = k.receipt;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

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

function Row({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${bold ? "text-base font-bold" : ""}`}>
      <span>{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </div>
  );
}

async function Receipt({ params }: { params: PageProps<"/dashboard/kitchen/receipt/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  // The user's own session: RLS only returns orders of their shops.
  const o = await getReceiptOrder(id);
  if (!o) notFound();
  const type = o.method === "dine_in" && o.table ? fill(k.table, { table: o.table }) : k.types[o.method];
  const tv = totalsView(o);
  const lbp = lbpAmount(o.total, o.shop.lbpRate);
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={k.ticket.printNow} />
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{k.ticket.back}</Link>
        <p className="text-sm text-bo-muted">{r.hint}</p>
      </div>
      {/* 80 mm roll: about 72 mm printable. */}
      <article className="kitchen-ticket w-[72mm] bg-white p-2 font-mono text-[12px] leading-snug text-black">
        <h1 className="text-center text-lg font-bold">{o.shop.name}</h1>
        {o.shop.address && <p className="whitespace-pre-line text-center">{o.shop.address}</p>}
        {o.shop.phone && <p className="text-center">{fill(r.phone, { phone: o.shop.phone })}</p>}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center text-base font-bold">{fill(r.order, { number: o.number })}</p>
        <p className="text-center font-bold uppercase">{type}</p>
        <p className="text-center">{when.format(Date.parse(o.createdAt))}</p>
        {o.customer && <p className="text-center">{fill(k.ticket.customer, { name: o.customer })}</p>}
        {o.address && <p className="text-center">{o.address}</p>}
        <hr className="my-2 border-dashed border-black" />
        <ul className="flex flex-col gap-1.5">
          {o.priced.map((l, i) => (
            <li key={i}>
              <Row label={`${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""}${l.free ? ` — ${t.loyalty.free}` : ""}`} value={formatPrice(l.total)} />
              {l.extras.map((x, j) => <p key={j} className="ps-3 text-[11px]">{x}</p>)}
            </li>
          ))}
        </ul>
        <hr className="my-2 border-dashed border-black" />
        <Row label={r.subtotal} value={formatPrice(o.subtotal)} />
        {o.reward && <Row label={fill(t.loyalty.checkout.line, { label: o.reward.label })} value={`−${formatPrice(o.reward.amount)}`} />}
        {tv.credit > 0 && <Row label={fill(r.exchangeCredit, { number: o.exchangeOf ?? "" })} value={`−${formatPrice(tv.credit)}`} />}
        {tv.discount > 0 && <Row label={tv.free ? r.freeOrder : r.discount} value={`−${formatPrice(tv.discount)}`} />}
        {o.method === "delivery" && !o.courier && <Row label={o.exchangeOf ? r.exchangeFee : r.delivery} value={tv.fee === 0 ? r.free : formatPrice(tv.fee)} />}
        {o.extraFees.map((x, i) => <Row key={i} label={x.label} value={formatPrice(x.amount)} />)}
        {o.tva && o.tva.amount > 0 && <Row label={tvaLabel(o.tva.rate, o.tva.included)} value={tvaValue(o.tva.amount, o.tva.included)} />}
        <hr className="my-1 border-black" />
        <Row label={r.total} value={formatPrice(o.total)} bold />
        {o.refundOwed !== null && o.refundOwed > 0 && <Row label={fill(t.backoffice.newOrder.refund.owed, { amount: "" }).replace(/\s*\.$/, "")} value={formatPrice(o.refundOwed)} />}
        {o.refunded > 0 && <Row label={fill(t.backoffice.newOrder.refund.done, { amount: "" }).trim()} value={formatPrice(o.refunded)} />}
        {o.exchangeKept !== null && o.exchangeKept > 0 && <Row label={r.kept} value={formatPrice(o.exchangeKept)} />}
        {lbp && <p className="text-end">{fill(r.lbp, { amount: lbp })}</p>}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center font-bold">{o.payment}</p>
        {o.cash && (
          <>
            <Row label={r.cash} value={[o.cash.usd > 0 ? formatPrice(o.cash.usd) : null, o.cash.lbp > 0 ? formatLbp(o.cash.lbp) : null].filter(Boolean).join(" + ")} />
            <Row label={r.change} value={o.cash.changeText} />
          </>
        )}
        {o.tva?.number && <p className="text-center">{fill(r.tvaNumber, { number: o.tva.number })}</p>}
        <p className="mt-1 text-center">{r.thanks}</p>
      </article>
    </div>
  );
}
