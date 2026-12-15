import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { filtersHref, readFilters, type InvoiceFilters } from "@/lib/orders/invoices";
import { findInvoices, type InvoiceRow } from "@/lib/orders/invoices-data";
import { sourceLabel } from "@/lib/orders/sources";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { InvoiceChip } from "@/components/backoffice/invoices/invoice-chip";
import { InvoiceFiltersForm } from "@/components/backoffice/invoices/invoice-filters";

export const metadata: Metadata = { title: t.backoffice.pages.invoices.title };

const T = t.backoffice.pages.invoices;
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Step 12 Part 6: finished orders — search, filters, newest first. */
export default function InvoicesPage({ searchParams }: PageProps<"/dashboard/invoices">) {
  return (
    <div className="flex flex-col gap-4">
      <PageTitle title={T.title} subtitle={T.intro} />
      <Suspense fallback={<div className="h-40 animate-pulse rounded-bo-card bg-bo-card" />}>
        <InvoicesContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function InvoicesContent({ searchParams }: { searchParams: PageProps<"/dashboard/invoices">["searchParams"] }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const f = readFilters(await searchParams);
  const { rows, more } = await findInvoices(ctx.current.id, f);
  const filtered = !!(f.q || f.state || f.source || f.range !== "all");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-bo-muted md:hidden">{T.intro}</p>
        <Link href="/dashboard/live" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{T.openLive}</Link>
      </div>
      <InvoiceFiltersForm key={filtersHref(f)} f={f} />
      {rows.length === 0 ? (
        <Card><p className="text-bo-muted">{filtered || f.page > 1 ? T.noneFound : T.none}</p></Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => <Row key={r.id} r={r} />)}
        </ul>
      )}
      <Pager f={f} more={more} />
    </>
  );
}

function Row({ r }: { r: InvoiceRow }) {
  return (
    <li>
      <Link
        href={r.kind === "bill" ? `/dashboard/invoices/bill/${r.id}` : `/dashboard/invoices/${r.id}`}
        className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-bo-card border border-bo-border bg-bo-card px-4 py-3 hover:border-bo-accent"
      >
        <span className="flex min-w-0 flex-col">
          <span className="font-semibold">
            {r.kind === "bill" ? `${r.number} · ${fill(T.billLine, { table: r.table ?? "", rounds: plural(r.rounds ?? 0, T.rounds) })}` : `${r.number} · ${r.name ?? T.walkIn}`}
          </span>
          <span className="text-sm text-bo-muted">
            {when.format(Date.parse(r.createdAt))} · {sourceLabel(r.source)}{r.whish ? ` · ${T.whish}` : ""}{r.paidWith ? ` · ${t.backoffice.tables.paid[r.paidWith]}` : ""}{r.kind === "bill" && r.name ? ` · ${r.name}` : ""}{r.phone ? ` · ${r.phone}` : ""}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {r.refundOwed !== null && r.refundOwed > 0 && (
            <span className="rounded-full bg-status-refused-bg px-2.5 py-1 text-xs font-semibold text-status-refused-fg">{fill(T.refund, { amount: formatPrice(r.refundOwed) })}</span>
          )}
          <InvoiceChip state={r.state} />
          <span className="font-semibold tabular-nums">{formatPrice(r.total)}</span>
        </span>
      </Link>
    </li>
  );
}

function Pager({ f, more }: { f: InvoiceFilters; more: boolean }) {
  if (f.page === 1 && !more) return null;
  const link = "inline-flex min-h-11 items-center rounded-xl border border-bo-border bg-bo-card px-4 text-sm font-semibold hover:border-bo-accent";
  return (
    <nav className="flex items-center justify-between gap-2" aria-label={T.title}>
      {f.page > 1 ? <Link href={filtersHref(f, f.page - 1)} className={link}>{T.newer}</Link> : <span />}
      <span className="text-sm text-bo-muted">{fill(T.pageOf, { n: f.page })}</span>
      {more ? <Link href={filtersHref(f, f.page + 1)} className={link}>{T.older}</Link> : <span />}
    </nav>
  );
}
