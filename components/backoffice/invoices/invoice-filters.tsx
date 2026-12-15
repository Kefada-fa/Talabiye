"use client";

import { useState } from "react";
import Link from "next/link";
import { t } from "@/lib/i18n";
import { sourceLabel } from "@/lib/orders/sources";
import { DATE_RANGES, INVOICE_SOURCES, INVOICE_STATES, type InvoiceFilters } from "@/lib/orders/invoices";

const T = t.backoffice.pages.invoices;
const field = "min-h-11 rounded-xl border border-bo-border bg-bo-card px-3 text-sm";

/** Search + Status / Where from / Date. A plain GET form: every choice is in the address (shareable, Back works). */
export function InvoiceFiltersForm({ f }: { f: InvoiceFilters }) {
  const [range, setRange] = useState(f.range);
  const submit = (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => e.currentTarget.form?.requestSubmit();
  const filtered = f.q || f.state || f.source || f.range !== "all";
  return (
    <form method="get" action="/dashboard/invoices" className="flex flex-col gap-3" role="search">
      <div className="flex gap-2">
        <label className="flex-1">
          <span className="sr-only">{T.search}</span>
          <input type="search" name="q" defaultValue={f.q} maxLength={80} placeholder={T.searchPlaceholder} className={`${field} w-full`} />
        </label>
        <button type="submit" className="min-h-11 rounded-xl bg-bo-accent px-4 text-sm font-semibold text-white hover:bg-bo-accent-hover">{T.searchGo}</button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.state}
          <select name="state" defaultValue={f.state ?? ""} onChange={submit} className={field}>
            <option value="">{T.any}</option>
            {INVOICE_STATES.map((s) => <option key={s} value={s}>{T.states[s]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.source}
          <select name="source" defaultValue={f.source ?? ""} onChange={submit} className={field}>
            <option value="">{T.any}</option>
            {INVOICE_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.date}
          <select
            name="range"
            value={range}
            onChange={(e) => {
              setRange(e.target.value as InvoiceFilters["range"]);
              if (e.target.value !== "custom") submit(e);
            }}
            className={field}
          >
            {DATE_RANGES.map((r) => <option key={r} value={r}>{T.ranges[r]}</option>)}
          </select>
        </label>
        {range === "custom" && (
          <>
            <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
              {T.from}
              <input type="date" name="from" defaultValue={f.from ?? ""} onChange={submit} className={field} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
              {T.to}
              <input type="date" name="to" defaultValue={f.to ?? ""} onChange={submit} className={field} />
            </label>
          </>
        )}
        {filtered && (
          <Link href="/dashboard/invoices" className="inline-flex min-h-11 items-center px-2 text-sm font-semibold text-bo-accent underline underline-offset-4">{T.clear}</Link>
        )}
      </div>
    </form>
  );
}
