"use client";

import Link from "next/link";
import { t } from "@/lib/i18n";
import { sourceLabel } from "@/lib/orders/sources";
import { CUSTOMER_KINDS, CUSTOMER_SORTS, CUSTOMER_SOURCES, isFiltered, type CustomerFilters } from "@/lib/customers/filters";

const T = t.backoffice.customers;
const field = "min-h-11 rounded-xl border border-bo-border bg-bo-card px-3 text-sm";
const check = "flex min-h-11 items-center gap-2 rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-semibold";

/** Search + filters + sort: a plain GET form (every choice is in the address: shareable, Back works). */
export function CustomerFiltersForm({ f, areas, loyaltyOn }: { f: CustomerFilters; areas: string[]; loyaltyOn: boolean }) {
  const submit = (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => e.currentTarget.form?.requestSubmit();
  return (
    <form method="get" action="/dashboard/customers" className="flex flex-col gap-3" role="search">
      <div className="flex gap-2">
        <label className="flex-1">
          <span className="sr-only">{T.search}</span>
          <input type="search" name="q" defaultValue={f.q} maxLength={80} placeholder={T.searchPlaceholder} className={`${field} w-full`} />
        </label>
        <button type="submit" className="min-h-11 rounded-xl bg-bo-accent px-4 text-sm font-semibold text-white hover:bg-bo-accent-hover">{T.searchGo}</button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.kind}
          <select name="kind" defaultValue={f.kind ?? ""} onChange={submit} className={field}>
            <option value="">{T.any}</option>
            {CUSTOMER_KINDS.map((k) => <option key={k} value={k}>{T.kinds[k]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.source}
          <select name="source" defaultValue={f.source ?? ""} onChange={submit} className={field}>
            <option value="">{T.any}</option>
            {CUSTOMER_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
          </select>
        </label>
        {(areas.length > 0 || f.area) && (
          <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
            {T.area}
            <select name="area" defaultValue={f.area ?? ""} onChange={submit} className={field}>
              <option value="">{T.any}</option>
              {[...new Set([...(f.area ? [f.area] : []), ...areas])].map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold text-bo-muted">
          {T.sort}
          <select name="sort" defaultValue={f.sort} onChange={submit} className={field}>
            {CUSTOMER_SORTS.filter((s) => s !== "rewards" || loyaltyOn).map((s) => <option key={s} value={s}>{T.sorts[s]}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {loyaltyOn && <label className={check}><input type="checkbox" name="ready" value="1" defaultChecked={f.ready} onChange={submit} className="size-5" />{T.ready}</label>}
        <label className={check}><input type="checkbox" name="quiet" value="1" defaultChecked={f.quiet} onChange={submit} className="size-5" />{T.quiet}</label>
        <label className={check}><input type="checkbox" name="refused" value="1" defaultChecked={f.refused} onChange={submit} className="size-5" />{T.refused}</label>
        {isFiltered(f) && (
          <Link href="/dashboard/customers" className="inline-flex min-h-11 items-center px-2 text-sm font-semibold text-bo-accent underline underline-offset-4">{T.clear}</Link>
        )}
      </div>
    </form>
  );
}
