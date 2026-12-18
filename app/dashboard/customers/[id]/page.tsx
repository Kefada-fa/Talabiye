import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getCustomer, getCustomerLinks, getCustomerStatus, getCustomerWaits, type CustomerOrder } from "@/lib/customers/data";
import { invoiceLink } from "@/lib/invoices/share";
import { invoiceState, isFinished } from "@/lib/orders/invoices";
import { addressLines } from "@/lib/orders/address";
import { sourceLabel } from "@/lib/orders/sources";
import { shopUrl } from "@/lib/storefront/shop-url";
import { waLink } from "@/lib/whatsapp";
import { Card } from "@/components/backoffice/ui";
import { InvoiceChip } from "@/components/backoffice/invoices/invoice-chip";
import { CustomerLoyalty, CustomerNote } from "@/components/backoffice/customers/customer-bits";
import { CustomerLinks } from "@/components/backoffice/customers/customer-links";
import { CustomerBlockBox } from "@/components/backoffice/customers/customer-block";

export const metadata: Metadata = { title: t.backoffice.customers.title };

const T = t.backoffice.customers;
const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric" });
const dayTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold";
const h2 = "mb-3 font-bo-heading text-lg font-semibold";

/** Step 14.1: one customer — details, numbers, rewards, private note, addresses, every order, history. */
export default function CustomerPage({ params }: PageProps<"/dashboard/customers/[id]">) {
  return (
    <div className="flex flex-col gap-4">
      <Link href="/dashboard/customers" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-bo-accent underline underline-offset-4">{T.back}</Link>
      <Suspense fallback={<div className="h-60 animate-pulse rounded-bo-card bg-bo-card" />}>
        <CustomerContent params={params} />
      </Suspense>
    </div>
  );
}

async function CustomerContent({ params }: { params: PageProps<"/dashboard/customers/[id]">["params"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const { id } = await params;
  const c = /^[0-9a-f-]{36}$/i.test(id) && can(ctx.current.role, "customers_view") ? await getCustomer(id) : null;
  if (!c) return <Card><p className="text-bo-muted">{T.notFound}</p></Card>;
  // Another shop was picked in the switcher (it keeps the same page): go to THAT shop's customers.
  if (c.shopId !== ctx.current.id) redirect("/dashboard/customers");
  const role = ctx.current.role;
  const [links, status, waits] = await Promise.all([getCustomerLinks(c.id), getCustomerStatus(c.id), getCustomerWaits(c.id)]);
  const slug = ctx.current.slug;
  const newOrderHref = c.contact && c.phone ? `/dashboard/live/new?phone=${encodeURIComponent(c.phone)}` : "/dashboard/live/new";
  return (
    <>
      <header className="flex flex-col gap-3">
        <h1 className="font-bo-heading text-2xl font-semibold" dir="auto">{c.name ?? T.noName}</h1>
        <div className="flex flex-wrap gap-2">
          {c.contact && c.phone && (
            <a href={waLink(c.phone)} target="_blank" rel="noopener noreferrer" className={`${btn} bg-[#1f7a43] text-white`}>{T.whatsapp}</a>
          )}
          {can(role, "create_order") && <Link href={newOrderHref} className={`${btn} bg-bo-accent text-white hover:bg-bo-accent-hover`}>{T.newOrder}</Link>}
        </div>
        <CustomerBlockBox personId={c.id} blocked={status.blocked} refusedHere={status.refusedHere} canBlock={can(role, "customer_block")} />
        {(c.refusedHere > 0 || c.refusedElsewhere > 0) && (
          <p className="flex flex-wrap gap-2">
            {c.refusedHere > 0 && <span className="rounded-full bg-status-refused-bg px-2.5 py-1 text-xs font-semibold text-status-refused-fg">{plural(c.refusedHere, T.refusedHere)}</span>}
            {c.refusedElsewhere > 0 && <span className="rounded-full bg-status-refused-bg px-2.5 py-1 text-xs font-semibold text-status-refused-fg">{plural(c.refusedElsewhere, T.refusedChip)}</span>}
          </p>
        )}
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className={h2}>{T.details}</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-bo-muted">{c.phones.length > 1 ? T.phones : T.phone}</dt>
            <dd dir="ltr" className="text-start">{c.phones.length ? c.phones.join(", ") : "—"}</dd>
            <dt className="text-bo-muted">{T.email}</dt><dd className="break-all">{c.email ?? "—"}</dd>
            <dt className="text-bo-muted">{T.language}</dt><dd>{T.languages[c.lang]}</dd>
            <dt className="text-bo-muted">{T.howOrdered}</dt><dd>{c.sources.map(sourceLabel).join(", ") || "—"}</dd>
            {waits.length > 0 && (
              <>
                <dt className="text-bo-muted">{t.backoffice.backInStock.waitingFor}</dt>
                <dd>
                  <Link href="/dashboard/back-in-stock" className="underline underline-offset-4">
                    {waits.map((w) => `${w.name}${w.option ? ` (${w.option})` : ""}${w.back ? ` — ${t.backoffice.backInStock.backNow}` : ""}`).join(", ")}
                  </Link>
                </dd>
              </>
            )}
          </dl>
          {!c.contact && <p className="mt-3 text-xs text-bo-muted">{T.hidden}</p>}
        </Card>

        <Card>
          <h2 className={h2}>{T.stats}</h2>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <Stat label={T.statOrders} value={String(c.orders)} />
            <Stat label={T.statSpent} value={formatPrice(c.spent)} />
            <Stat label={T.statAverage} value={c.average === null ? "—" : formatPrice(c.average)} />
            <Stat label={T.statFirst} value={c.firstAt ? day.format(Date.parse(c.firstAt)) : "—"} />
            <Stat label={T.statLast} value={c.lastAt ? day.format(Date.parse(c.lastAt)) : "—"} />
          </dl>
          <p className="mt-3 text-xs text-bo-muted">{T.spentHint}</p>
        </Card>

        <Card>
          <h2 className={h2}>{T.loyalty}</h2>
          {c.loyalty.kind === "off" ? <p className="text-sm text-bo-muted">{T.loyaltyOff}</p>
            : !c.accountId ? <p className="text-sm text-bo-muted">{T.loyaltyNone}</p>
            : (
              <CustomerLoyalty
                kind={c.loyalty.kind}
                perCard={c.loyalty.perCard}
                isOwner={role === "owner"}
                customer={{
                  id: c.accountId, email: c.email ?? "", name: c.name, phone: c.phone, lang: c.lang === "ar" ? "ar" : "en",
                  stamps: c.loyalty.stamps, points: c.loyalty.points, ready: c.loyalty.ready, readyValue: 0, rewards: [],
                  lastOrderAt: c.lastAt, orders: c.orders,
                }}
              />
            )}
        </Card>

        <Card>
          <h2 className={h2}>{T.note}</h2>
          <p className="mb-2 text-xs text-bo-muted">{T.noteHint}</p>
          <CustomerNote personId={c.id} note={c.note} canEdit={can(role, "customer_note_edit")} />
          {c.noteAt && c.noteBy && <p className="mt-2 text-xs text-bo-muted">{fill(T.noteBy, { name: c.noteBy, date: dayTime.format(Date.parse(c.noteAt)) })}</p>}
        </Card>
      </div>

      <Card>
        <h2 className={h2}>{T.records}</h2>
        <CustomerLinks personId={c.id} records={links.records} suggestions={links.suggestions} canLink={can(role, "customer_link")} />
      </Card>

      <Card>
        <h2 className={h2}>{T.addresses}</h2>
        {c.addresses.length === 0 ? <p className="text-sm text-bo-muted">{T.noAddress}</p> : (
          <ul className="flex flex-col gap-2 text-sm">
            {c.addresses.map((a, i) => {
              const lines = addressLines(a, t.backoffice.restaurant.kitchen.floor);
              return (
                <li key={i} className="rounded-xl bg-bo-page px-3 py-2" dir="auto">
                  <span className="font-semibold">{lines[0]}</span>
                  {lines.slice(1).map((l, j) => <span key={j} className="block text-bo-muted">{l}</span>)}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className={h2}>{T.orderList}</h2>
        {c.orderList.length === 0 ? <p className="text-sm text-bo-muted">{T.noOrders}</p> : (
          <ul className="flex flex-col gap-2">
            {c.orderList.map((o) => <OrderRow key={o.id} o={o} slug={slug} canShare={can(role, "invoice_share")} />)}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className={h2}>{T.changes}</h2>
        {c.history.length === 0 ? <p className="text-sm text-bo-muted">{T.noChanges}</p> : (
          <ul className="flex flex-col gap-1 text-sm">
            {c.history.map((h, i) => (
              <li key={i}><span className="text-bo-muted">{dayTime.format(Date.parse(h.at))} · </span>{h.text} · {h.who}</li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-bo-page px-3 py-2">
      <dt className="text-xs text-bo-muted">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function OrderRow({ o, slug, canShare }: { o: CustomerOrder; slug: string; canShare: boolean }) {
  const finished = o.kind === "bill" || isFinished({ stage: o.stage, status: o.status });
  const href = o.kind === "bill" ? `/dashboard/invoices/bill/${o.id}` : finished ? `/dashboard/invoices/${o.id}` : `/dashboard/live?open=${o.id}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-bo-border px-3 py-2">
      <span className="flex min-w-0 flex-col">
        <Link href={href} className="inline-flex min-h-11 items-center font-semibold text-bo-accent underline underline-offset-4">{o.number}</Link>
        <span className="text-sm text-bo-muted">
          {[day.format(Date.parse(o.createdAt)), o.source ? sourceLabel(o.source) : null, o.exchangeOf ? fill(T.exchangeOf, { number: o.exchangeOf }) : null, !o.counted ? T.notCounted : null]
            .filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {finished ? <InvoiceChip state={o.kind === "bill" ? "paid" : invoiceState({ stage: o.stage, status: o.status })} />
          : <span className="rounded-full bg-status-pending-bg px-2.5 py-1 text-xs font-semibold text-status-pending-fg">{T.inProgress}</span>}
        <span className="font-semibold tabular-nums">{formatPrice(o.total)}</span>
        {o.kind === "order" && (
          <Link href={`/dashboard/invoices/${o.id}`} className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-bo-accent underline underline-offset-4">{T.invoice}</Link>
        )}
        {o.kind === "order" && canShare && o.invoiceToken && (
          <a href={invoiceLink(shopUrl(slug), o.invoiceToken)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-bo-accent underline underline-offset-4">{T.privateLink}</a>
        )}
      </span>
    </li>
  );
}
