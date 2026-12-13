import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getCheckBill } from "@/lib/backoffice/tables";
import { liveBillRounds } from "@/lib/backoffice/tables-types";
import { getShopBySlug } from "@/lib/storefront/data";
import { ownerText } from "@/lib/i18n/owner-text";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { lbpAmount } from "@/lib/storefront/view";
import { requestNow } from "@/lib/restaurant/data";
import { PrintNow } from "@/components/backoffice/restaurant/print-now";
import { createClient } from "@/lib/supabase/server";

const tt = t.backoffice.tables;
const p = tt.print;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

export const metadata: Metadata = { title: tt.printCheck };

/** The table's 80 mm check: every round with its lines, service, TVA, total (≈ LBP). */
export default function CheckPage({ params }: PageProps<"/dashboard/tables/check/[bill]">) {
  return (
    <Suspense fallback={null}>
      <Check params={params} />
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

async function Check({ params }: { params: PageProps<"/dashboard/tables/check/[bill]">["params"] }) {
  const { bill: id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(id)) notFound();
  // The user's own session: RLS only returns bills of their shops.
  const data = await getCheckBill(id);
  if (!data || data.shopId !== ctx.current.id) notFound();
  const { bill, table } = data;
  const shop = await getShopBySlug(ctx.current.slug);
  const address = shop ? ownerText(shop.addressText, shop.defaultLanguage, shop.defaultLanguage) : "";
  const phone = shop?.callNumber || shop?.whatsappNumber || null;
  const lbp = lbpAmount(bill.total, shop?.lbpRate ?? null);
  // Loyalty reward on the bill (already a discount in the rounds' totals).
  const { data: rw } = await (await createClient()).from("table_bills").select("reward_label, reward_amount").eq("id", id).maybeSingle();
  const reward = rw?.reward_label && Number(rw.reward_amount) > 0 ? { label: String(rw.reward_label), amount: Number(rw.reward_amount) } : null;
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <PrintNow label={t.backoffice.restaurant.kitchen.ticket.printNow} />
        <Link href="/dashboard/live?tab=tables" className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-4 font-semibold">{p.back}</Link>
      </div>
      <article className="kitchen-ticket w-[72mm] bg-white p-2 font-mono text-[12px] leading-snug text-black">
        <h1 className="text-center text-lg font-bold">{ctx.current.name}</h1>
        {address && <p className="whitespace-pre-line text-center">{address}</p>}
        {phone && <p className="text-center">{fill(t.backoffice.restaurant.kitchen.receipt.phone, { phone })}</p>}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center text-base font-bold">{fill(p.table, { name: table })}</p>
        <p className="text-center">{fill(p.check, { n: bill.checkNumber })}{bill.reopened ? ` · ${p.reopened}` : ""}</p>
        <p className="text-center">{fill(p.opened, { time: when.format(Date.parse(bill.openedAt)) })}</p>
        <p className="text-center">{fill(p.printed, { time: when.format(requestNow()) })}</p>
        {liveBillRounds(bill).map((r) => (
          <section key={r.id}>
            <hr className="my-2 border-dashed border-black" />
            <p className="font-bold">{fill(p.round, { n: r.round, time: clock.format(Date.parse(r.at)) })}{r.guest ? ` · ${r.guest}` : ""}</p>
            <ul className="flex flex-col gap-1">
              {r.lines.map((l) => (
                <li key={l.id}>
                  <Row label={`${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""}`} value={formatPrice(l.unitPrice * l.quantity)} />
                  {[...l.deal.map((d) => `${d.step}: ${d.item}`), ...l.addons.map((a) => a.name), ...l.removals.map((x) => fill(t.dish.without, { name: x }))].map((x, i) => (
                    <p key={i} className="ps-3 text-[11px]">{x}</p>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        ))}
        <hr className="my-2 border-dashed border-black" />
        <Row label={p.subtotal} value={formatPrice(bill.subtotal)} />
        {reward && <Row label={fill(t.loyalty.checkout.line, { label: reward.label })} value={`−${formatPrice(reward.amount)}`} />}
        {bill.service > 0 && <Row label={fill(p.service, { pct: bill.servicePct })} value={formatPrice(bill.service)} />}
        {bill.tvaRate !== null && bill.tva > 0 && <Row label={tvaLabel(bill.tvaRate, bill.tvaIncluded)} value={tvaValue(bill.tva, bill.tvaIncluded)} />}
        <hr className="my-1 border-black" />
        <Row label={p.total} value={formatPrice(bill.total)} bold />
        {lbp && <p className="text-end">{fill(p.lbp, { amount: lbp })}</p>}
        {lbp && shop?.lbpRate && <p className="text-end text-[11px]">{fill(p.rate, { rate: shop.lbpRate.toLocaleString("en-US") })}</p>}
        <hr className="my-2 border-dashed border-black" />
        <p className="text-center font-bold">{bill.status === "closed" && bill.paidWith ? fill(p.paid, { method: tt.paid[bill.paidWith] }) : p.pay}</p>
        {shop?.tva?.number && <p className="text-center">{fill(t.backoffice.restaurant.kitchen.receipt.tvaNumber, { number: shop.tva.number })}</p>}
        <p className="mt-1 text-center">{t.backoffice.restaurant.kitchen.receipt.thanks}</p>
      </article>
    </div>
  );
}
