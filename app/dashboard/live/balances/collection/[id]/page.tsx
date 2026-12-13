import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { canUndoCollection, NO_COMPANY } from "@/lib/orders/balances";
import { balancesAvailable, getCollection } from "@/lib/orders/balances-data";
import { Card } from "@/components/backoffice/ui";
import { PrintButton } from "@/components/backoffice/print-sheet";
import { dueText } from "@/components/backoffice/live/collection-list";
import { UndoCollection } from "@/components/backoffice/live/balances";

const B = t.backoffice.live.balances;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

export const metadata: Metadata = { title: B.title };

/** One collection (members): its orders and amounts as saved; print it again; owners can undo it the same day. */
export default function CollectionPage({ params, searchParams }: PageProps<"/dashboard/live/balances/collection/[id]">) {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <Collection params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Collection({ params, searchParams }: Pick<PageProps<"/dashboard/live/balances/collection/[id]">, "params" | "searchParams">) {
  const { id } = await params;
  const saved = (await searchParams).saved === "1";
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  if (!(await balancesAvailable(ctx.current.id))) return <Card><p className="text-bo-muted">{B.notAvailable}</p></Card>;
  const k = await getCollection(id);
  if (!k) notFound();
  const owner = ctx.current.role === "owner";
  const undo = canUndoCollection({ createdAt: k.createdAt, deletedAt: k.deletedAt, posted: k.posted }, owner);
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <Link href={`/dashboard/live/balances/${k.companyId ?? NO_COMPANY}`} className="inline-flex min-h-11 items-center font-semibold text-bo-accent">
          ← {k.company ?? B.noCompany}
        </Link>
        <PrintButton href={`/dashboard/live/balances/collection/${k.id}`} label={B.print} className="min-h-11 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover" />
      </div>
      {saved && !k.deletedAt && <p role="status" className="rounded-xl bg-status-paid-bg p-3 font-semibold text-status-paid-fg print:hidden">{fill(B.collected, { n: k.number })}</p>}
      {k.deletedAt && (
        <p className="rounded-xl bg-status-refused-bg p-3 font-semibold text-status-refused-fg">
          {fill(B.undoneOn, { date: when.format(Date.parse(k.deletedAt)), reason: k.deleteReason ?? "" })}
        </p>
      )}
      <article className="a4-sheet w-full max-w-[190mm] bg-white p-4 text-[13px] leading-snug text-black print:p-0">
        <header className="mb-3 flex flex-wrap items-end justify-between gap-2 border-b-2 border-black pb-2">
          <div>
            <h1 className="text-xl font-bold">{fill(B.detailTitle, { n: k.number })} · {k.company ?? B.noCompany}</h1>
            <p className="font-semibold">{k.shopName}</p>
          </div>
          <p className="text-end">{fill(B.detailBy, { name: k.by ?? "—", date: when.format(Date.parse(k.createdAt)) })}</p>
        </header>
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-black">
              <th className="p-1 text-start">{B.cols.order}</th>
              <th className="p-1 text-start">{B.cols.customer}</th>
              <th className="p-1 text-start">{B.cols.area}</th>
              <th className="p-1 text-end">{B.cols.collect}</th>
              <th className="p-1 text-end">{B.cols.fee}</th>
              <th className="p-1 text-end">{B.cols.due}</th>
            </tr>
          </thead>
          <tbody>
            {k.lines.map((l) => (
              <tr key={l.orderId} className="break-inside-avoid border-b border-gray-400 align-top">
                <td className="p-1 font-bold">
                  <Link href={`/dashboard/invoices/${l.orderId}`} className="underline-offset-2 hover:underline">{l.number}</Link>
                  {l.kind === "returned" && <span className="ms-1 text-xs font-semibold">({B.returnedRow})</span>}
                </td>
                <td className="p-1">{l.name ?? "—"}</td>
                <td className="p-1">{l.area ?? "—"}</td>
                <td className="p-1 text-end tabular-nums">{formatPrice(l.collect)}</td>
                <td className="p-1 text-end tabular-nums">{formatPrice(l.fee)}</td>
                <td className="p-1 text-end font-bold tabular-nums">{dueText(l.due)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ms-auto mt-3 flex w-full max-w-xs flex-col gap-1">
          <div className="flex justify-between"><dt>{plural(k.count, B.rowCount)}</dt><dd /></div>
          <div className="flex justify-between"><dt>{B.expected}</dt><dd className="tabular-nums">{dueText(k.expected)}</dd></div>
          <div className="flex justify-between text-base font-bold"><dt>{B.receivedLabel}</dt><dd className="tabular-nums">{dueText(k.received)}</dd></div>
          {k.difference !== 0 && (
            <div className="flex justify-between font-semibold"><dt>{B.differenceLabel}</dt><dd className="tabular-nums">{k.difference > 0 ? "+" : "−"}{formatPrice(Math.abs(k.difference))}</dd></div>
          )}
        </dl>
        {k.note && <p className="mt-3 border-t border-gray-400 pt-2">{B.note}: {k.note}</p>}
      </article>
      {undo && <UndoCollection id={k.id} />}
    </div>
  );
}
