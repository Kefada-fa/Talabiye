import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { switchShopAction } from "@/lib/backoffice/actions";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getLiveDetail } from "@/lib/orders/live";
import { customerOfOrder } from "@/lib/customers/data";
import { invoiceState, isFinished } from "@/lib/orders/invoices";
import { isOnlineOrder, isOrderSource, sourceLabel, type OrderSource } from "@/lib/orders/sources";
import { exchangeBlock, exchangeOpen, exchangeUntil, totalsView } from "@/lib/orders/exchange";
import { RefundBox } from "@/components/backoffice/refund-box";
const RC = t.backoffice.restaurant.kitchen.receipt;
import { can } from "@/lib/backoffice/rights";
import { ReturnChips } from "@/components/backoffice/live/delivery-bits";
import { InvoiceChip } from "@/components/backoffice/invoices/invoice-chip";
import { PrintButton } from "@/components/backoffice/print-sheet";
import { ShareInvoice } from "@/components/backoffice/share-invoice";
import { InvoiceMail } from "@/components/backoffice/invoice-mail";
import { shopUrl } from "@/lib/storefront/shop-url";
import { StatusChip, type OrderStatus } from "@/components/backoffice/status-chip";
import { Card, TextLink } from "@/components/backoffice/ui";

export const metadata: Metadata = { title: t.backoffice.pages.invoices.title };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const p = t.backoffice.pages.invoice;
const L = t.backoffice.live;
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const h3 = "text-xs font-bold uppercase text-bo-muted";
const linkCls = "inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4";

/** One invoice: items, totals, customer, address, payment, delivery, history. */
export default function InvoicePage({ params }: PageProps<"/dashboard/invoices/[id]">) {
  return (
    <Suspense fallback={<div className="h-24 animate-pulse rounded-bo-card bg-bo-card" />}>
      <InvoiceContent params={params} />
    </Suspense>
  );
}

async function InvoiceContent({ params }: { params: PageProps<"/dashboard/invoices/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;

  // The user's own session: Row Level Security only returns orders of shops they belong to.
  const order = UUID_RE.test(id)
    ? (
        await (await createClient())
          .from("orders")
          .select("id, shop_id, display_number, status, stage, source, method, created_at, stage_at, cancel_reason, table_bill_id, customer_email, exchange_of, exchange_credit, parent:exchange_of (display_number)")
          .eq("id", id)
          .maybeSingle()
      ).data
    : null;

  if (!order) {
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

  // Opened from an email of another shop this user belongs to.
  const otherShop = order.shop_id !== ctx.current.id ? ctx.shops.find((s) => s.id === order.shop_id) : null;
  const d = otherShop ? null : await getLiveDetail(order.id);
  const stage = (order.stage as string | null) ?? null;
  const finished = isFinished({ stage, status: order.status, tableRound: order.table_bill_id != null });
  // Exchange (Step 12 Part 7): the button, this order's exchanges, or the order it replaced.
  const ex = d ? await exchangeInfo(ctx.current.id, order) : null;
  const tv = d ? totalsView(d) : { credit: 0, discount: 0, fee: 0, free: false };
  // Step 14: the customer's page (none for walk-ins / table rounds).
  const person = d && can(ctx.current.role, "customers_view") ? await customerOfOrder(order.id) : null;

  return (
    <div className="flex flex-col gap-4">
      <TextLink href="/dashboard/invoices">← {p.back}</TextLink>
      {otherShop && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-bo-attention/60 bg-bo-attention-bg text-bo-attention-text">
          <p className="font-medium">{fill(p.otherShop, { shop: otherShop.name })}</p>
          <form action={switchShopAction}>
            <input type="hidden" name="shop_id" value={otherShop.id} />
            <input type="hidden" name="next" value={`/dashboard/invoices/${order.id}`} />
            <button type="submit" className="min-h-11 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover">
              {fill(p.switchToShop, { shop: otherShop.name })}
            </button>
          </form>
        </Card>
      )}

      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-bo-heading text-2xl font-semibold">{fill(p.title, { number: order.display_number })}</h1>
          {finished ? <InvoiceChip state={invoiceState({ stage, status: order.status })} /> : <StatusChip status={order.status as OrderStatus} />}
          {d && (
            <ReturnChips o={{ ...d, status: d.statusValue }} />
          )}
          {d && d.total === 0 && d.subtotal > 0 && order.source !== "exchange" && (
            <span className="rounded-full bg-bo-attention-bg px-2.5 py-1 text-xs font-semibold text-bo-attention-text">{p.freeOrder}</span>
          )}
        </div>
        <p className="text-sm text-bo-muted">
          {fill(p.placed, { date: when.format(Date.parse(order.created_at)) })}
          {finished && order.stage_at ? ` · ${fill(p.finished, { date: when.format(Date.parse(order.stage_at)) })}` : ""}
          {isOrderSource(order.source) ? ` · ${fill(p.source, { source: sourceLabel(order.source) })}` : ""}
        </p>
        {order.cancel_reason && <p className="text-sm">{fill(p.cancelReason, { reason: order.cancel_reason })}</p>}
        {ex?.parent && (
          <p className="text-sm">
            {p.exchangeOf} <Link href={`/dashboard/invoices/${order.exchange_of}`} className={linkCls}>{ex.parent}</Link>
            {order.exchange_credit != null ? ` · ${fill(p.exchangeCredit, { amount: formatPrice(Number(order.exchange_credit)) })}` : ""}
          </p>
        )}
        {ex && ex.children.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            {p.exchanges}
            {ex.children.map((c) => (
              <span key={c.id}>
                <Link href={`/dashboard/invoices/${c.id}`} className={linkCls}>{c.number}</Link>
                {c.cancelled && <span className="ms-1 text-bo-muted">{p.cancelledMark}</span>}
              </span>
            ))}
          </p>
        )}
        {ex && can(ctx.current.role, "exchange") && (
          ex.block === null ? (
            <div className="flex flex-wrap items-center gap-3">
              <Link href={`/dashboard/invoices/${order.id}/exchange`} className="inline-flex min-h-11 items-center rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover">{t.backoffice.newOrder.exchange.button}</Link>
              <span className="text-sm text-bo-muted">{ex.until ? fill(t.backoffice.newOrder.exchange.until, { date: when.format(ex.until) }) : t.backoffice.newOrder.exchange.noLimit}</span>
            </div>
          ) : ex.block === "late" ? (
            <p className="text-sm text-bo-muted">{fill(t.backoffice.newOrder.exchange.late, { days: ex.days ?? 0 })}</p>
          ) : ex.block === "open" ? (
            <p className="text-sm text-bo-muted">{fill(t.backoffice.newOrder.exchange.open, { number: ex.open ?? "" })}</p>
          ) : null
        )}
        {!finished && !otherShop && (
          <p className="flex flex-wrap items-center gap-x-3 rounded-lg bg-bo-attention-bg px-3 text-sm text-bo-attention-text">
            {p.stillOpen}
            <Link href={`/dashboard/live?open=${order.id}`} className={linkCls}>{p.openLive}</Link>
          </p>
        )}
      </Card>

      {d && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="flex flex-col gap-4">
            <section className="flex flex-col gap-1">
              <h2 className={h3}>{p.customer}</h2>
              {d.customer ? <p className="font-semibold">{d.customer}</p> : <p className="text-bo-muted">{p.noCustomer}</p>}
              {d.phone && <a href={`tel:${d.phone}`} className={linkCls}>{d.phone}</a>}
              {order.customer_email && <p className="text-sm">{fill(p.email, { email: order.customer_email })}</p>}
            </section>
            <section className="flex flex-col gap-1">
              <h2 className={h3}>{p.address}</h2>
              {d.method === "delivery"
                ? d.fullAddress.map((line, i) => <p key={i} className={i === 0 ? "font-semibold" : "text-sm"}>{line}</p>)
                : <p>{d.method === "pickup" ? p.pickup : p.dineIn}</p>}
              {d.partner && <p className="text-sm">{fill(p.delivery_by, { name: d.partner })}</p>}
              {d.tracking && <p className="text-sm">{fill(p.tracking, { number: d.tracking })}</p>}
              {d.returned && (
                <p className="text-sm">
                  {fill(p.returned, { reason: L.returns.reasons[d.returned.reason] })}{d.returned.note ? ` — ${d.returned.note}` : ""}
                </p>
              )}
            </section>
            {d.notes && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{fill(d.source && !isOnlineOrder(d.source as OrderSource) ? L.panel.shopNotes : L.panel.notes, { text: d.notes })}</p>}
          </Card>

          <Card className="flex flex-col gap-2">
            <h2 className={h3}>{p.items}</h2>
            <ul className="flex flex-col gap-1.5">
              {d.priced.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 text-sm">
                  <span>
                    <strong>{l.quantity} ×</strong> {l.name}{l.option ? ` · ${l.option}` : ""}
                    {l.free && <span className="ms-1 rounded-full bg-status-paid-bg px-2 text-xs font-bold text-status-paid-fg">{t.loyalty.free}</span>}
                    {l.extras.length > 0 && <span className="block text-xs text-bo-muted">{l.extras.join(" · ")}</span>}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatPrice(l.total)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-1 flex flex-col gap-0.5 border-t border-bo-border pt-2 text-sm">
              <div className="flex justify-between"><dt>{p.subtotal}</dt><dd className="tabular-nums">{formatPrice(d.subtotal)}</dd></div>
              {tv.credit > 0 && <div className="flex justify-between"><dt>{fill(RC.exchangeCredit, { number: d.exchangeOf ?? "" })}</dt><dd className="tabular-nums">−{formatPrice(tv.credit)}</dd></div>}
              {tv.discount > 0 && <div className="flex justify-between"><dt>{tv.free ? RC.freeOrder : p.discount}</dt><dd className="tabular-nums">−{formatPrice(tv.discount)}</dd></div>}
              {d.reward && <div className="flex justify-between gap-3 font-semibold text-status-paid-fg"><dt>{fill(t.loyalty.checkout.line, { label: d.reward.label })}</dt><dd className="tabular-nums">−{formatPrice(d.reward.amount)}</dd></div>}
              {d.method === "delivery" && !d.courier && <div className="flex justify-between"><dt>{d.exchangeOf ? RC.exchangeFee : p.delivery}</dt><dd className="tabular-nums">{formatPrice(tv.fee)}</dd></div>}
              {d.extraFees.map((x, i) => <div key={i} className="flex justify-between"><dt>{x.label}</dt><dd className="tabular-nums">{formatPrice(x.amount)}</dd></div>)}
              {d.tva && d.tva.amount > 0 && (
                <div className="flex justify-between text-bo-muted">
                  <dt>{tvaLabel(d.tva.rate, d.tva.included)}</dt>
                  <dd className="tabular-nums">{tvaValue(d.tva.amount, d.tva.included)}</dd>
                </div>
              )}
              <div className="flex justify-between font-bold"><dt>{p.total}</dt><dd className="tabular-nums">{formatPrice(d.total)}</dd></div>
            </dl>
            <p className="text-sm">{fill(p.payment, { method: d.payment })}</p>
            {d.exchangeKept !== null && d.exchangeKept > 0 && <p className="text-sm text-bo-muted">{fill(t.backoffice.newOrder.exchange.kept, { amount: formatPrice(d.exchangeKept) })}</p>}
            <RefundBox orderId={d.id} owed={d.refundOwed} refunded={d.refunded} later={d.statusValue === "cancelled" || d.statusValue === "refused" || d.stage === "returned" ? null : d.exchangeRefund} allowed={can(ctx.current.role, "refund")} />
            {d.method !== "dine_in" && <InvoiceMail orderId={d.id} mail={d.invoiceMail} email={d.email.value} confirmed={d.statusValue !== "unconfirmed"} allowed={can(ctx.current.role, "email_resend")} />}
            {d.cash && <p className="text-sm text-bo-muted">{fill(p.cash, { usd: formatPrice(d.cash.usd), change: d.cash.changeText })}</p>}
            <div className="flex flex-wrap gap-x-4">
              {ex && !ex.restaurant && <PrintButton href={`/dashboard/invoices/${d.id}/print`} className={linkCls} label={<>{t.backoffice.invoiceSheet.invoice}</>} />}
              {ex && !ex.restaurant && d.gift && <PrintButton href={`/dashboard/invoices/${d.id}/gift`} className={linkCls} label={<>{t.backoffice.invoiceSheet.giftSlip}</>} />}
              {ex && !ex.restaurant && can(ctx.current.role, "packing_print") && <PrintButton href={`/dashboard/live/packing?ids=${d.id}`} className={linkCls} label={<>{t.backoffice.invoiceSheet.packing}</>} />}
              {can(ctx.current.role, "invoice_download") && <a href={`/dashboard/invoices/${d.id}/pdf`} download className={linkCls}>{t.backoffice.invoiceSheet.pdf}</a>}
              {ex && !ex.restaurant && d.gift && can(ctx.current.role, "invoice_download") && <a href={`/dashboard/invoices/${d.id}/pdf?kind=gift`} download className={linkCls}>{t.backoffice.invoiceSheet.pdfGift}</a>}
              {can(ctx.current.role, "invoice_share") && d.invoiceToken && (
                <ShareInvoice token={d.invoiceToken} shopBase={shopUrl(ctx.current.slug)} shopName={ctx.current.name} number={d.number} name={d.customer} phone={d.phone} lang={d.lang} className={linkCls} />
              )}
              <PrintButton href={`/dashboard/kitchen/receipt/${d.id}`} className={linkCls} label={<>{p.printReceipt}</>} />
              {person && <Link href={`/dashboard/customers/${person}`} className={linkCls}>{t.backoffice.customers.customerLink}</Link>}
            </div>
          </Card>
        </div>
      )}

      {d && (
        <Card className="flex flex-col gap-2">
          <h2 className={h3}>{p.history}</h2>
          {d.history.length === 0 ? (
            <p className="text-sm text-bo-muted">{p.noHistory}</p>
          ) : (
            <ol className="flex flex-col gap-2 text-sm">
              {d.history.map((h, i) => (
                <li key={i}>
                  <span className="text-bo-muted">{when.format(Date.parse(h.at))} · {h.who}</span>
                  <p>{h.text}</p>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  );
}

/** The order it replaced (an exchange order), the exchanges made from it, and whether "Exchange" can be offered. */
async function exchangeInfo(
  shopId: string,
  order: { id: string; method: string; status: string; stage: string | null; stage_at: string | null; table_bill_id: string | null; parent?: unknown },
) {
  const supabase = await createClient();
  const [{ data: kids }, { data: shop }, { data: rest }] = await Promise.all([
    supabase.from("orders").select("id, display_number, status, stage").eq("exchange_of", order.id).order("created_at"),
    supabase.from("shops").select("exchange_days").eq("id", shopId).maybeSingle(),
    supabase.from("shop_restaurant_settings").select("restaurant_on").eq("shop_id", shopId).maybeSingle(),
  ]);
  const days = shop?.exchange_days == null ? null : Number(shop.exchange_days);
  const open = ((kids ?? []) as { display_number: string; status: string; stage: string | null }[]).find((k) => exchangeOpen(k));
  const parent = order.parent as { display_number?: string } | { display_number?: string }[] | null | undefined;
  const p0 = Array.isArray(parent) ? parent[0] : parent;
  return {
    parent: p0?.display_number ?? null,
    children: ((kids ?? []) as { id: string; display_number: string; status: string }[]).map((k) => ({ id: k.id, number: k.display_number, cancelled: k.status === "cancelled" || k.status === "refused" })),
    days,
    until: exchangeUntil(order.stage_at, days),
    block: exchangeBlock({
      restaurant: rest?.restaurant_on === true, method: order.method, stage: order.stage, status: order.status,
      tableRound: order.table_bill_id != null, finishedAt: order.stage_at, days, openExchange: open?.display_number ?? null,
    }),
    open: open?.display_number ?? null,
    restaurant: rest?.restaurant_on === true,
  };
}
