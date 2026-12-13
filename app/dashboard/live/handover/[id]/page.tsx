import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { formatLebanesePhone } from "@/lib/phone";
import { googleMapsLink } from "@/lib/maps/config";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getHandoverSheet } from "@/lib/orders/delivery";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";

const D = t.backoffice.live.delivery;
const B = t.backoffice.live.balances;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

export const metadata: Metadata = { title: D.handovers };

/**
 * A4 hand-over sheet (members, RLS): the PICKUP sheet a delivery company signs,
 * or the RUN sheet of an own driver (addresses, map links, cash to collect).
 */
export default function HandoverSheetPage({ params }: PageProps<"/dashboard/live/handover/[id]">) {
  return (
    <Suspense fallback={null}>
      <Sheet params={params} />
    </Suspense>
  );
}

async function Sheet({ params }: { params: PageProps<"/dashboard/live/handover/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  const h = await getHandoverSheet(id);
  if (!h) notFound();
  const run = h.kind === "driver";
  const C = D.sheetCols;
  // Customers and drivers: mobiles ("70 123 456"); a company's number is shown as typed (landlines).
  const phone = (p: string | null) => (p ? formatLebanesePhone(p) || p : "");
  // Due to you; negative (Whish-paid: only the fee) = "You owe $X".
  const dueText = (n: number) => (n < 0 ? fill(D.sheetOwe, { amount: formatPrice(-n) }) : formatPrice(n));
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={D.sheetPrint} />
        <a href={`/dashboard/live/handover/${h.id}/csv`} className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{D.csv}</a>
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{D.sheetBack}</Link>
      </div>
      <article className="a4-sheet w-full max-w-[190mm] bg-white p-4 text-[13px] leading-snug text-black print:p-0">
        <header className="mb-3 flex flex-wrap items-end justify-between gap-2 border-b-2 border-black pb-2">
          <div>
            <h1 className="text-xl font-bold">{D.sheetTitle[h.kind]} · {fill(D.batch, { n: h.number })}</h1>
            <p className="font-semibold">{h.shopName}</p>
          </div>
          <div className="text-end">
            <p className="font-semibold">
              {h.partner ? fill(D.sheetFor[h.kind], { name: h.partner.name }) : D.sheetNobody[h.kind]}
              {h.partner?.phone ? ` · ${run ? phone(h.partner.phone) : h.partner.phone}` : ""}
            </p>
            <p>{fill(D.sheetDate, { date: when.format(Date.parse(h.createdAt)) })}</p>
          </div>
        </header>
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-black text-start align-bottom">
              <th className="p-1 text-start">{C.n}</th>
              <th className="p-1 text-start">{C.order}</th>
              <th className="p-1 text-start">{C.customer}</th>
              <th className="p-1 text-start">{C.address}</th>
              {!run && <th className="p-1 text-start">{C.tracking}</th>}
              <th className="p-1 text-end">{C.items}</th>
              <th className="p-1 text-end">{run ? C.cash : C.collect}</th>
              {!run && <th className="p-1 text-end">{C.fee}</th>}
              {!run && <th className="p-1 text-end">{C.due}</th>}
              <th className="w-8 p-1 text-center">{C.done}</th>
            </tr>
          </thead>
          <tbody>
            {h.lines.map((l, i) => (
              <tr key={l.id} className="break-inside-avoid border-b border-gray-400 align-top">
                <td className="p-1">{i + 1}</td>
                <td className="p-1 font-bold">{l.number}</td>
                <td className="p-1">
                  {l.name ?? "—"}
                  {l.phone && <span className="block tabular-nums" dir="ltr">{phone(l.phone)}</span>}
                </td>
                <td className="p-1">
                  {l.address.map((a, j) => <span key={j} className={`block ${j === 0 ? "font-semibold" : ""}`}>{a}</span>)}
                  {run && l.pin && <span className="block text-xs print:hidden"><a href={googleMapsLink(l.pin)} target="_blank" rel="noopener noreferrer" className="underline">{D.sheetMap}</a></span>}
                  {run && l.pin && <span className="hidden text-[10px] print:block">{googleMapsLink(l.pin)}</span>}
                </td>
                {!run && <td className="p-1 font-mono" dir="ltr">{l.tracking ?? ""}</td>}
                <td className="p-1 text-end tabular-nums">{l.items}</td>
                <td className="p-1 text-end font-bold tabular-nums">
                  {l.toCollect === 0 ? D.sheetPaid : formatPrice(l.toCollect)}
                  {l.keepIt && <span className="block text-[11px] font-normal">{D.sheetKeepIt}</span>}
                </td>
                {!run && (
                  <td className="p-1 text-end tabular-nums">
                    {formatPrice(l.fee)}
                    {l.check && <span className="block text-[11px] font-bold">{B.checkFee}</span>}
                  </td>
                )}
                {!run && <td className="p-1 text-end font-bold tabular-nums">{dueText(l.due)}</td>}
                <td className="p-1 text-center">☐</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-black">
              <td className="p-1 font-bold" colSpan={run ? 5 : 6}>{run ? D.sheetTotal : D.sheetTotals}</td>
              <td className="p-1 text-end text-base font-bold tabular-nums">{formatPrice(h.total)}</td>
              {!run && <td className="p-1 text-end font-bold tabular-nums">{formatPrice(h.totalFee)}</td>}
              {!run && <td className="p-1 text-end text-base font-bold tabular-nums">{dueText(h.totalDue)}</td>}
              <td />
            </tr>
          </tfoot>
        </table>
        <div className="mt-10 grid grid-cols-2 gap-8">
          <p className="border-t border-black pt-1">{D.sheetSign[h.kind]}</p>
          <p className="border-t border-black pt-1">{D.sheetSignShop}</p>
        </div>
      </article>
    </div>
  );
}
