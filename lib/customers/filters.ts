/*
 * Step 14.1: the Customers list's search / filters / sort, all in the page address (shareable, Back works) —
 * the same choices customers_find() accepts. Pure (unit-tested).
 */
import { ORDER_SOURCES, type OrderSource } from "@/lib/orders/sources";

/** "How they ordered": every source except exchange (an exchange is never a way of ordering). */
export const CUSTOMER_SOURCES = ORDER_SOURCES.filter((s) => s !== "exchange") as Exclude<OrderSource, "exchange">[];
export const CUSTOMER_SORTS = ["last", "spent", "orders", "rewards"] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];
export const CUSTOMER_KINDS = ["new", "returning"] as const;
export type CustomerKind = (typeof CUSTOMER_KINDS)[number];
export const CUSTOMERS_PAGE = 50;

export type CustomerFilters = {
  q: string;
  ready: boolean;
  kind: CustomerKind | null;
  quiet: boolean;
  refused: boolean;
  area: string | null;
  source: Exclude<OrderSource, "exchange"> | null;
  sort: CustomerSort;
  /** How many pages are shown ("Load more" adds one). */
  pages: number;
};

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");
const yes = (v: string | string[] | undefined) => one(v) === "1";

export function readCustomerFilters(sp: Record<string, string | string[] | undefined>): CustomerFilters {
  const kind = one(sp.kind);
  const source = one(sp.source);
  const sort = one(sp.sort);
  const pages = Number.parseInt(one(sp.pages), 10);
  const area = one(sp.area).trim().slice(0, 80);
  return {
    q: one(sp.q).trim().slice(0, 80),
    ready: yes(sp.ready),
    kind: (CUSTOMER_KINDS as readonly string[]).includes(kind) ? (kind as CustomerKind) : null,
    quiet: yes(sp.quiet),
    refused: yes(sp.refused),
    area: area || null,
    source: (CUSTOMER_SOURCES as readonly string[]).includes(source) ? (source as CustomerFilters["source"]) : null,
    sort: (CUSTOMER_SORTS as readonly string[]).includes(sort) ? (sort as CustomerSort) : "last",
    pages: Number.isFinite(pages) && pages > 1 ? Math.min(pages, 40) : 1,
  };
}

export function isFiltered(f: CustomerFilters): boolean {
  return !!(f.q || f.ready || f.kind || f.quiet || f.refused || f.area || f.source);
}

/** The same choices as an address (defaults left out). */
export function customersHref(f: CustomerFilters, pages = 1): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.ready) p.set("ready", "1");
  if (f.kind) p.set("kind", f.kind);
  if (f.quiet) p.set("quiet", "1");
  if (f.refused) p.set("refused", "1");
  if (f.area) p.set("area", f.area);
  if (f.source) p.set("source", f.source);
  if (f.sort !== "last") p.set("sort", f.sort);
  if (pages > 1) p.set("pages", String(pages));
  const s = p.toString();
  return `/dashboard/customers${s ? `?${s}` : ""}`;
}

/** What customers_find() gets. */
export function rpcFilters(f: CustomerFilters): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  if (f.ready) out.ready = true;
  if (f.kind) out.kind = f.kind;
  if (f.quiet) out.quiet = true;
  if (f.refused) out.refused = true;
  if (f.area) out.area = f.area;
  if (f.source) out.source = f.source;
  return out;
}
