/*
 * Step 12 Part 6: the Invoices tab = FINISHED orders only (open ones are on the Live board).
 * Same rules as public.invoices_find (migration 20270103150000). Pure, unit-tested.
 */
import type { OrderSource } from "./sources";

export const INVOICE_STATES = ["paid", "unpaid", "cancelled", "refused", "returned"] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

/** "table" = closed table BILLS (one row per bill; single rounds are never invoices). */
export const INVOICE_SOURCES = ["website", "table", "whatsapp", "instagram", "phone", "other", "counter", "exchange"] as const satisfies readonly OrderSource[];
export type InvoiceSource = (typeof INVOICE_SOURCES)[number];

export const DATE_RANGES = ["all", "today", "7d", "month", "custom"] as const;
export type DateRange = (typeof DATE_RANGES)[number];

const DONE = ["delivered", "picked_up", "served", "returned"];

/** Delivered / picked up / served / returned, or cancelled / refused (never a table round). */
export function isFinished(o: { stage: string | null; status: string; tableRound?: boolean }): boolean {
  if (o.tableRound) return false;
  return (o.stage !== null && DONE.includes(o.stage)) || o.status === "cancelled" || o.status === "refused";
}

/** Which filter an invoice falls under (one only). */
export function invoiceState(o: { stage: string | null; status: string }): InvoiceState {
  if (o.stage === "returned") return "returned";
  if (o.status === "paid") return "paid";
  if (o.status === "cancelled") return "cancelled";
  if (o.status === "refused") return "refused";
  return "unpaid";
}

/** "YYYY-MM-DD" in Asia/Beirut. */
export const beirutDay = (d: Date): string => d.toLocaleDateString("en-CA", { timeZone: "Asia/Beirut" });

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: unknown): s is string => typeof s === "string" && ISO_DAY.test(s) && !Number.isNaN(Date.parse(s));

/** A date choice → the days to search (both included), Beirut time. */
export function dateRange(range: DateRange, now: Date, from?: string | null, to?: string | null): { from: string | null; to: string | null } {
  const today = beirutDay(now);
  if (range === "today") return { from: today, to: today };
  if (range === "7d") {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 6);
    return { from: d.toISOString().slice(0, 10), to: today };
  }
  if (range === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  if (range === "custom") {
    const f = validDay(from) ? from : null;
    const t = validDay(to) ? to : null;
    return f && t && f > t ? { from: t, to: f } : { from: f, to: t };
  }
  return { from: null, to: null };
}

export type InvoiceFilters = {
  q: string;
  state: InvoiceState | null;
  source: InvoiceSource | null;
  range: DateRange;
  from: string | null;
  to: string | null;
  page: number;
};

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

/** The page's address (?q=&state=&source=&range=&from=&to=&page=) → safe filters. */
export function readFilters(sp: Record<string, string | string[] | undefined>): InvoiceFilters {
  const state = one(sp.state);
  const source = one(sp.source);
  const range = one(sp.range);
  const page = Number.parseInt(one(sp.page), 10);
  return {
    q: one(sp.q).trim().slice(0, 80),
    state: (INVOICE_STATES as readonly string[]).includes(state) ? (state as InvoiceState) : null,
    source: (INVOICE_SOURCES as readonly string[]).includes(source) ? (source as InvoiceSource) : null,
    range: (DATE_RANGES as readonly string[]).includes(range) ? (range as DateRange) : "all",
    from: validDay(one(sp.from)) ? one(sp.from) : null,
    to: validDay(one(sp.to)) ? one(sp.to) : null,
    page: Number.isFinite(page) && page > 1 ? Math.min(page, 1000) : 1,
  };
}

/** The same filters as an address (empty ones left out), for links like "Older". */
export function filtersHref(f: InvoiceFilters, page = 1): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.state) p.set("state", f.state);
  if (f.source) p.set("source", f.source);
  if (f.range !== "all") p.set("range", f.range);
  if (f.range === "custom" && f.from) p.set("from", f.from);
  if (f.range === "custom" && f.to) p.set("to", f.to);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return `/dashboard/invoices${s ? `?${s}` : ""}`;
}

export const PAGE_SIZE = 50;
