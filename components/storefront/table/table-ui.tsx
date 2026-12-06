"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { shopHref } from "@/lib/storefront/shop-url";
import { liveRounds, type BillLine, type TableBillView } from "@/lib/restaurant/table-bill";
import { tableBillAction, tableCallAction } from "@/app/[slug]/table/actions";

const tb = t.table;

/** Other parts of the page ask the bill bar / bill page to refresh. */
export const TABLE_REFRESH = "sf:table-refresh";
export const refreshTable = () => {
  try {
    window.dispatchEvent(new Event(TABLE_REFRESH));
  } catch {
    // no window
  }
};

export const roundsText = (n: number) => (n === 1 ? tb.roundsOne : fill(tb.roundsMany, { n }));

/** "Burger" → ["Bread: Brioche", "Cheese", "No onions", "Note: well done"]. */
export function lineExtras(l: BillLine): string[] {
  return [
    ...l.deal.map((d) => fill(t.dish.stepPick, { step: d.step, item: d.item })),
    ...l.addons,
    ...l.removals.map((r) => fill(t.dish.without, { name: r })),
    ...(l.note ? [fill(t.dish.noteLine, { note: l.note })] : []),
  ];
}

/** Polls this phone's table bill (server-only, through the signed cookie). */
export function useTableBill(slug: string, everyMs: number) {
  const [bill, setBill] = useState<TableBillView | null>(null);
  const [ended, setEnded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await tableBillAction(slug);
      if (r.ended) setEnded(true);
      else setBill(r.bill);
    } catch {
      // offline: keep what we have
    }
    setLoaded(true);
  }, [slug]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load, then polling
    void load();
    const id = window.setInterval(load, everyMs);
    const on = () => void load();
    window.addEventListener(TABLE_REFRESH, on);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(TABLE_REFRESH, on);
    };
  }, [load, everyMs]);
  return { bill, ended, loaded, reload: load };
}

/**
 * The table-mode card at the top of the shop page: DINE-IN · Table 5 ·
 * "Set by your table's QR", Call waiter / Ask for the bill.
 */
export function TableCard({ slug, base, table, zone, paused, hasBill }: { slug: string; base: string; table: string; zone: string | null; paused: boolean; hasBill: boolean }) {
  const [waiter, setWaiter] = useState(false);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function call(what: "waiter" | "bill") {
    setBusy(true);
    setError(null);
    const r = await tableCallAction(slug, what).catch(() => ({ ok: false, error: tb.errors.generic }));
    setBusy(false);
    if (!r.ok) return setError(r.error ?? tb.errors.generic);
    if (what === "waiter") setWaiter(true);
    else setAsked(true);
    refreshTable();
  }
  return (
    <section aria-label={fill(tb.title, { table })} className="flex flex-col gap-3 rounded-3xl bg-sf-positive p-5 text-sf-on-positive shadow-sm">
      <p className="text-xs font-bold uppercase tracking-widest opacity-90">{tb.badge}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-sf-heading text-3xl font-bold">{fill(tb.title, { table })}</h2>
        {zone && <span className="text-sm opacity-90">{zone}</span>}
        <span className="inline-flex items-center gap-1 rounded-full border border-current px-2.5 py-0.5 text-xs font-semibold">
          <span aria-hidden>🔒</span> {tb.lock}
        </span>
      </div>
      <p className="text-sm">{paused ? tb.paused : tb.intro}</p>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => call("waiter")}
          className={`min-h-11 rounded-full px-4 text-sm font-bold ${waiter ? "bg-sf-accent-2 text-sf-on-accent-2" : "bg-sf-surface text-sf-text"}`}
        >
          {waiter ? tb.waiterComing : tb.callWaiter}
        </button>
        <button
          type="button"
          disabled={busy || !hasBill}
          onClick={() => call("bill")}
          className={`min-h-11 rounded-full px-4 text-sm font-bold disabled:opacity-60 ${asked ? "bg-sf-surface text-sf-text" : "bg-sf-accent text-sf-on-accent"}`}
        >
          {asked ? tb.billComing : tb.askBill}
        </button>
      </div>
      {error && <p role="alert" className="rounded-xl bg-sf-surface px-3 py-2 text-sm font-semibold text-sf-text">{error}</p>}
      <Link href={shopHref(base, "/table")} className="self-start text-sm font-semibold underline underline-offset-4">{tb.seeBill}</Link>
    </section>
  );
}

/** "Table 5 bill so far · 2 rounds · $31.00 ›" — above the "Review this round" bar. */
export function TableBillBar({ slug, base, table }: { slug: string; base: string; table: string }) {
  const { bill } = useTableBill(slug, 30_000);
  const rounds = bill ? liveRounds(bill).length : 0;
  if (!bill || rounds === 0) return null;
  return (
    <div className="fixed inset-x-0 z-30 px-4" style={{ bottom: "calc(0.5rem + var(--sf-bar, 0px) + env(safe-area-inset-bottom, 0px))" }}>
      <Link
        href={shopHref(base, "/table")}
        className="mx-auto flex min-h-11 w-full max-w-xl items-center justify-between gap-3 rounded-full border border-sf-border bg-sf-surface px-5 text-sm text-sf-text shadow-md"
      >
        <span className="font-semibold">{fill(tb.billBar, { table: bill.table || table })}</span>
        <span className="tabular-nums text-sf-muted">
          {roundsText(rounds)} · <b className="text-sf-text">{formatPrice(bill.total)}</b> <span aria-hidden>›</span>
        </span>
      </Link>
    </div>
  );
}

/** Notes at the top of the shop: the table session ended / the code is not valid. */
export function TableNotice({ base, ended }: { base: string; ended: boolean }) {
  const params = useSearchParams();
  const invalid = params.get("table") === "invalid";
  if (!ended && !invalid) return null;
  return (
    <div role="status" className="sf-notice flex flex-wrap items-center justify-between gap-3">
      <p className="font-semibold">{invalid ? tb.invalid : tb.ended}</p>
      {ended && (
        <a href={shopHref(base, "/table/leave")} className="min-h-11 content-center rounded-full border border-sf-border px-4 text-sm font-semibold">
          {tb.dismiss}
        </a>
      )}
    </div>
  );
}
