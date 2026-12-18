import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { customersHref, isFiltered, readCustomerFilters, CUSTOMERS_PAGE } from "@/lib/customers/filters";
import { findCustomers, getExports, type CustomerRow, type LoyaltyInfo } from "@/lib/customers/data";
import { sourceLabel } from "@/lib/orders/sources";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { CustomerFiltersForm } from "@/components/backoffice/customers/customer-filters";

export const metadata: Metadata = { title: t.backoffice.customers.title };

const T = t.backoffice.customers;
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric" });

/** Step 14.1: every customer of the shop (built from the orders, always up to date) — search, filters, sort. */
export default function CustomersPage({ searchParams }: PageProps<"/dashboard/customers">) {
  return (
    <div className="flex flex-col gap-4">
      <PageTitle title={T.title} subtitle={T.intro} />
      <Suspense fallback={<div className="h-40 animate-pulse rounded-bo-card bg-bo-card" />}>
        <CustomersContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function CustomersContent({ searchParams }: { searchParams: PageProps<"/dashboard/customers">["searchParams"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  if (!can(ctx.current.role, "customers_view")) return <Card><p className="text-bo-muted">{T.error}</p></Card>;
  const f = readCustomerFilters(await searchParams);
  const [list, exportsDone] = await Promise.all([findCustomers(ctx.current.id, f), getExports(ctx.current.id)]);
  const canExport = can(ctx.current.role, "customers_export");
  if (!list) return <Card><p className="text-bo-muted">{T.error}</p></Card>;
  const more = list.rows.length < list.total && list.rows.length >= CUSTOMERS_PAGE * f.pages;
  return (
    <>
      <CustomerFiltersForm key={customersHref(f)} f={f} areas={list.areas} loyaltyOn={list.loyalty.kind !== "off"} />
      <p className="text-sm font-semibold text-bo-muted" role="status">{plural(list.total, T.total)}{!list.contact ? ` · ${T.hidden}` : ""}</p>
      {canExport && list.total > 0 && (
        <div className="flex flex-col gap-1">
          {/* a plain download link (never prefetched: each export writes a history line) */}
          <a href={customersHref(f).replace("/dashboard/customers", "/dashboard/customers/export")} download
            className="inline-flex min-h-11 items-center justify-center self-start rounded-xl border border-bo-border bg-bo-card px-4 text-sm font-semibold hover:border-bo-accent">
            {T.exportCsv}
          </a>
          <p className="text-xs text-bo-muted">{T.exportHint}{!list.contact ? ` ${T.exportNoContact}` : ""}</p>
        </div>
      )}
      {list.rows.length === 0 ? (
        <Card><p className="text-bo-muted">{isFiltered(f) ? T.noneFound : T.none}</p></Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.rows.map((r) => <Row key={r.id} r={r} loyalty={list.loyalty} />)}
        </ul>
      )}
      <details className="rounded-bo-card border border-bo-border bg-bo-card px-4 py-2 text-sm">
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold">{T.exports}</summary>
        {exportsDone.length === 0 ? <p className="pb-2 text-bo-muted">{T.noExports}</p> : (
          <ul className="flex flex-col gap-1 pb-2">
            {exportsDone.map((e, i) => <li key={i}><span className="text-bo-muted">{when.format(Date.parse(e.at))} · </span>{e.text} · {e.who}</li>)}
          </ul>
        )}
      </details>
      {more && (
        <Link href={customersHref(f, f.pages + 1)} scroll={false}
          className="inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-bo-card px-4 text-sm font-semibold hover:border-bo-accent">
          {T.more}
        </Link>
      )}
    </>
  );
}

function Row({ r, loyalty }: { r: CustomerRow; loyalty: LoyaltyInfo }) {
  const chip = "rounded-full px-2.5 py-1 text-xs font-semibold";
  const rewards = !r.hasAccount || loyalty.kind === "off" ? null
    : loyalty.kind === "stamps" ? fill(T.stamps, { n: r.stamps, of: loyalty.perCard }) : plural(r.points, T.points);
  return (
    <li>
      <Link href={`/dashboard/customers/${r.id}`}
        className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-bo-card border border-bo-border bg-bo-card px-4 py-3 hover:border-bo-accent">
        <span className="flex min-w-0 flex-col">
          <span className="font-semibold" dir="auto">{r.name ?? T.noName}</span>
          <span className="text-sm text-bo-muted">
            {[r.phone && <span key="p" dir="ltr">{r.phone}</span>, r.email && <span key="e" className="break-all">{r.email}</span>, r.area]
              .filter(Boolean).map((x, i) => <span key={i}>{i > 0 ? " · " : ""}{x}</span>)}
          </span>
          <span className="text-sm text-bo-muted">
            {[r.lastAt ? fill(T.lastOrder, { date: day.format(Date.parse(r.lastAt)) }) : T.neverOrdered, r.sources.map(sourceLabel).join(", ")].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {r.blocked && <span className={`${chip} bg-status-refused-fg text-white`}>{T.blocked}</span>}
          {r.refusedElsewhere > 0 && <span className={`${chip} bg-status-refused-bg text-status-refused-fg`}>{plural(r.refusedElsewhere, T.refusedChip)}</span>}
          {r.ready > 0 && <span className={`${chip} bg-status-paid-bg text-status-paid-fg`}>{plural(r.ready, T.readyChip)}</span>}
          {rewards && <span className={`${chip} bg-bo-page`}>{rewards}</span>}
          <span className="text-sm text-bo-muted">{plural(r.orders, T.orders)}</span>
          <span className="font-semibold tabular-nums">{formatPrice(r.spent)}</span>
        </span>
      </Link>
    </li>
  );
}
