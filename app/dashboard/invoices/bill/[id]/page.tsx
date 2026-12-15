import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getBillHistory, getCheckBill } from "@/lib/backoffice/tables";
import { createClient } from "@/lib/supabase/server";
import { InvoiceChip } from "@/components/backoffice/invoices/invoice-chip";
import { PrintButton } from "@/components/backoffice/print-sheet";
import { Card, TextLink } from "@/components/backoffice/ui";

export const metadata: Metadata = { title: t.backoffice.pages.invoices.title };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const p = t.backoffice.pages.invoice;
const tt = t.backoffice.tables;
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit" });
const h2 = "text-xs font-bold uppercase text-bo-muted";
const linkCls = "inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4";

/** A table bill as an invoice: every round with its lines, service, TVA, total, how it was paid, history. */
export default function BillInvoicePage({ params }: PageProps<"/dashboard/invoices/bill/[id]">) {
  return (
    <Suspense fallback={<div className="h-24 animate-pulse rounded-bo-card bg-bo-card" />}>
      <BillContent params={params} />
    </Suspense>
  );
}

async function BillContent({ params }: { params: PageProps<"/dashboard/invoices/bill/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  // The user's own session: RLS only returns bills of their shops.
  const data = UUID_RE.test(id) ? await getCheckBill(id) : null;
  if (!data || data.shopId !== ctx.current.id) {
    return (
      <div className="flex flex-col gap-4">
        <Card>
          <h1 className="font-bo-heading text-2xl font-semibold">{p.notFoundTitle}</h1>
          <p className="mt-1 text-bo-muted">{p.notFoundText}</p>
        </Card>
        <TextLink href="/dashboard/invoices">← {p.back}</TextLink>
      </div>
    );
  }
  const { bill, table } = data;
  const [history, { data: rw }] = await Promise.all([
    getBillHistory(id),
    (await createClient()).from("table_bills").select("reward_label, reward_amount").eq("id", id).maybeSingle(),
  ]);
  const reward = rw?.reward_label && Number(rw.reward_amount) > 0 ? { label: String(rw.reward_label), amount: Number(rw.reward_amount) } : null;
  const open = bill.status === "open";

  return (
    <div className="flex flex-col gap-4">
      <TextLink href="/dashboard/invoices">← {p.back}</TextLink>
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-bo-heading text-2xl font-semibold">{fill(p.billTitle, { n: bill.checkNumber, table })}</h1>
          {!open && <InvoiceChip state={bill.status === "closed" ? "paid" : "cancelled"} />}
        </div>
        <p className="text-sm text-bo-muted">
          {fill(p.billOpened, { date: when.format(Date.parse(bill.openedAt)) })}
          {bill.closedAt ? ` · ${fill(p.billClosed, { date: when.format(Date.parse(bill.closedAt)) })}` : ""}
          {bill.status === "closed" && bill.paidWith ? ` · ${fill(p.paidWith, { method: tt.paid[bill.paidWith] })}` : ""}
        </p>
        {open && (
          <p className="flex flex-wrap items-center gap-x-3 rounded-lg bg-bo-attention-bg px-3 text-sm text-bo-attention-text">
            {p.stillOpen}
            <Link href="/dashboard/live?tab=tables" className={linkCls}>{p.tablesBoard}</Link>
          </p>
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="flex flex-col gap-3">
          <h2 className={h2}>{p.rounds}</h2>
          {bill.rounds.map((r) => {
            const off = r.status === "cancelled" || r.status === "refused";
            return (
              <section key={r.id} className={`flex flex-col gap-1 ${off ? "opacity-60" : ""}`}>
                <p className="text-sm font-semibold">
                  {fill(p.round, { n: r.round, time: clock.format(Date.parse(r.at)) })}{r.guest ? ` · ${r.guest}` : ""}
                  {off && <span className="ms-2 rounded-full bg-status-cancelled-bg px-2 py-0.5 text-xs text-status-cancelled-fg">{p.roundCancelled}</span>}
                </p>
                <ul className="flex flex-col gap-1">
                  {r.lines.map((l) => (
                    <li key={l.id} className={`flex justify-between gap-3 text-sm ${off ? "line-through" : ""}`}>
                      <span>
                        <strong>{l.quantity} ×</strong> {l.name}{l.option ? ` · ${l.option}` : ""}
                        {(l.deal.length > 0 || l.addons.length > 0 || l.removals.length > 0) && (
                          <span className="block text-xs text-bo-muted">
                            {[...l.deal.map((d) => `${d.step}: ${d.item}`), ...l.addons.map((a) => a.name), ...l.removals.map((x) => fill(t.dish.without, { name: x }))].join(" · ")}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums">{formatPrice(l.unitPrice * l.quantity)}</span>
                    </li>
                  ))}
                </ul>
                {r.cancelReason && <p className="text-xs text-bo-muted">{fill(p.cancelReason, { reason: r.cancelReason })}</p>}
              </section>
            );
          })}
        </Card>

        <Card className="flex flex-col gap-2">
          <h2 className={h2}>{p.total}</h2>
          <dl className="flex flex-col gap-0.5 text-sm">
            <div className="flex justify-between"><dt>{p.subtotal}</dt><dd className="tabular-nums">{formatPrice(bill.subtotal)}</dd></div>
            {reward && <div className="flex justify-between gap-3 font-semibold text-status-paid-fg"><dt>{fill(t.loyalty.checkout.line, { label: reward.label })}</dt><dd className="tabular-nums">−{formatPrice(reward.amount)}</dd></div>}
            {bill.service > 0 && <div className="flex justify-between"><dt>{fill(p.service, { pct: bill.servicePct })}</dt><dd className="tabular-nums">{formatPrice(bill.service)}</dd></div>}
            {bill.tvaRate !== null && bill.tva > 0 && (
              <div className="flex justify-between text-bo-muted"><dt>{tvaLabel(bill.tvaRate, bill.tvaIncluded)}</dt><dd className="tabular-nums">{tvaValue(bill.tva, bill.tvaIncluded)}</dd></div>
            )}
            <div className="flex justify-between border-t border-bo-border pt-1 font-bold"><dt>{p.total}</dt><dd className="tabular-nums">{formatPrice(bill.total)}</dd></div>
          </dl>
          <PrintButton href={`/dashboard/tables/check/${bill.id}`} className={linkCls} label={<>{p.printCheck}</>} />
        </Card>
      </div>

      <Card className="flex flex-col gap-2">
        <h2 className={h2}>{p.history}</h2>
        {history.length === 0 ? (
          <p className="text-sm text-bo-muted">{p.noHistory}</p>
        ) : (
          <ol className="flex flex-col gap-2 text-sm">
            {history.map((h, i) => (
              <li key={i}>
                <span className="text-bo-muted">{when.format(Date.parse(h.at))} · {h.who}</span>
                <p className="font-semibold">{h.action}</p>
                {(h.before || h.after) && <p className="text-xs">{h.before ?? "—"} → {h.after ?? "—"}</p>}
                {h.reason && <p className="text-xs italic">{fill(tt.reason, { text: h.reason })}</p>}
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
