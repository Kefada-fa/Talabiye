"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import { googleMapsLink } from "@/lib/maps/config";
import { waLink } from "@/lib/whatsapp";
import type { LiveBoard, LiveCard, LiveDetail } from "@/lib/orders/live";
import { boardColumns, bulkFits, bulkFor, cashToCollect, columnOf, DONE_STAGES, inKitchen, movesFor, type BulkAction, type ColumnId, type DeliveryBy, type Move, type MoveCtx } from "@/lib/orders/stages";
import { bulkLabel, columnLabel, moveLabel, stageLabel } from "@/lib/orders/labels";
import { bulkOrdersAction, cancelOrderAction, getLiveBoardAction, getOrderDetailAction, moveOrderAction, type BoardResult } from "@/app/dashboard/live/actions";

const L = t.backoffice.live;
const POLL_MS = 8000;
const PREP_CHOICES = [10, 15, 20, 30, 45, 60];
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold hover:bg-bo-page disabled:opacity-60";
const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-3 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60";

export type BoardSetup = {
  by: DeliveryBy;
  kitchenOn: boolean;
  /** Kitchen screen off: open the kitchen ticket(s) when restaurant orders are confirmed. */
  printOnConfirm: boolean;
  restaurant: boolean;
  defaultPrep: number;
};

function ago(from: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(from)) / 60_000));
  if (m === 0) return L.card.justNow;
  if (m < 60) return fill(L.card.ago, { n: m });
  return fill(L.card.agoH, { h: Math.floor(m / 60), m: m % 60 });
}

function paymentChip(o: { status: string; stage: string | null; payment: "cod" | "whish"; method: string }): { text: string; tone: string } {
  if (o.status === "paid") return { text: L.card.paid, tone: "bg-status-paid-bg text-status-paid-fg" };
  if (o.stage === "delivered" && o.method === "delivery" && o.payment === "cod") return { text: L.card.cashWithCompany, tone: "bg-status-pending-bg text-status-pending-fg" };
  return o.payment === "whish" ? { text: L.card.whish, tone: "bg-status-pending-bg text-status-pending-fg" } : { text: L.card.cash, tone: "bg-bo-page text-bo-ink" };
}

/** Kitchen tickets open in a new tab: the window is opened during the tap (pop-up blockers), filled after the save. */
function ticketWindow(ids: string[]): Window | null {
  if (ids.length === 0) return null;
  try {
    return window.open("about:blank", "_blank");
  } catch {
    return null;
  }
}
const ticketUrl = (ids: string[]) => (ids.length === 1 ? `/dashboard/kitchen/ticket/${ids[0]}` : `/dashboard/kitchen/tickets?ids=${ids.join(",")}`);

export function OrdersBoard({ initial, setup, active = true }: { initial: LiveBoard; setup: BoardSetup; active?: boolean }) {
  const [board, setBoard] = useState(initial);
  const [now, setNow] = useState(() => Date.parse(initial.at));
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ col: ColumnId; ids: Set<string> } | null>(null);
  const [pending, startTransition] = useTransition();
  const [panelVersion, setPanelVersion] = useState(0);
  const ctx: MoveCtx = { by: setup.by, kitchenOn: setup.kitchenOn };
  const cols = boardColumns(setup.by);

  useEffect(() => {
    // The browser's clock after the first paint (the server's first avoids a hydration mismatch).
    const id = window.setTimeout(() => setNow(Date.now()), 0);
    return () => window.clearTimeout(id);
  }, []);

  const take = useCallback((r: BoardResult) => {
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    setError(null);
    setBoard(r.board);
    // Ticked orders that moved away are unticked.
    setPicked((p) => {
      if (!p) return p;
      const still = new Set([...p.ids].filter((id) => r.board.orders.some((o) => o.id === id && columnOf(o.stage, setup.by) === p.col)));
      return still.size ? { col: p.col, ids: still } : null;
    });
    return true;
  }, [setup.by]);

  // Refresh at once when this tab is shown (another tab may have moved orders), then every few seconds.
  useEffect(() => {
    if (!active) return;
    const refresh = async () => {
      setNow(Date.now());
      try {
        const r = await getLiveBoardAction();
        setOffline(false);
        take(r);
      } catch {
        setOffline(true);
      }
    };
    const first = window.setTimeout(refresh, 0);
    const id = window.setInterval(refresh, POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [take, active]);

  /** Runs an action; opens kitchen tickets for confirmed restaurant orders when the setting asks for it. */
  const run = (fn: () => Promise<BoardResult>, printIds: string[] = []) =>
    new Promise<boolean>((resolve) => {
      const win = setup.printOnConfirm && !setup.kitchenOn ? ticketWindow(printIds) : null;
      startTransition(async () => {
        try {
          const ok = take(await fn());
          if (win) {
            if (ok) win.location.href = ticketUrl(printIds);
            else win.close();
          }
          setPanelVersion((v) => v + 1);
          resolve(ok);
        } catch {
          win?.close();
          setError(L.errors.generic);
          resolve(false);
        }
      });
    });

  const move = (o: { id: string; kitchen: boolean }, m: Move, prep?: number) =>
    run(() => moveOrderAction(o.id, m, m === "confirmed" && o.kitchen ? prep ?? setup.defaultPrep : undefined), m === "confirmed" && o.kitchen ? [o.id] : []);

  const byCol = (c: ColumnId) => board.orders.filter((o) => columnOf(o.stage, setup.by) === c);
  const toggle = (c: ColumnId, id: string) =>
    setPicked((p) => {
      const ids = new Set(p && p.col === c ? p.ids : []);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return ids.size ? { col: c, ids } : null;
    });

  const pickedOrders = picked ? board.orders.filter((o) => picked.ids.has(o.id)) : [];
  const openOrder = board.orders.find((o) => o.id === open) ?? null;

  return (
    <div className="flex flex-col gap-3">
      {offline && <p role="status" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{L.offline}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
      {board.orders.length === 0 && <p className="rounded-bo-card bg-bo-card p-6 text-center text-bo-muted">{L.none}</p>}

      {/* Tablet landscape first: the columns side by side; narrower screens swipe sideways. */}
      <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
        {cols.map((c) => {
          const list = byCol(c);
          const bulk = bulkFor(c, setup.by);
          const label = columnLabel(c, setup.by, setup.restaurant);
          const all = list.length > 0 && picked?.col === c && list.every((o) => picked.ids.has(o.id));
          return (
            <section key={c} aria-labelledby={`col-${c}`} className="flex w-[78vw] max-w-80 shrink-0 snap-start flex-col gap-2 sm:w-64 lg:w-auto lg:min-w-56 lg:flex-1">
              <div className="flex min-h-11 items-center justify-between gap-2">
                <h2 id={`col-${c}`} className="flex items-center gap-2 font-bo-heading text-base font-semibold">
                  {label}
                  <span className="rounded-full bg-bo-card px-2 text-sm text-bo-muted">{list.length}</span>
                </h2>
                {bulk.length > 0 && list.length > 1 && (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-semibold text-bo-muted">
                    <input
                      type="checkbox"
                      checked={all}
                      onChange={() => setPicked(all ? null : { col: c, ids: new Set(list.map((o) => o.id)) })}
                      className="h-5 w-5 accent-bo-accent"
                    />
                    <span className="sr-only">{fill(L.bulk.selectAll, { column: label })}</span>
                    <span aria-hidden>{L.bulk.all}</span>
                  </label>
                )}
              </div>
              {list.length === 0 ? (
                <p className="rounded-bo-card border border-dashed border-bo-border p-4 text-center text-sm text-bo-muted">{L.empty}</p>
              ) : (
                list.map((o) => (
                  <Card
                    key={o.id}
                    o={o}
                    now={now}
                    ctx={ctx}
                    setup={setup}
                    col={c}
                    busy={pending}
                    canPick={bulk.length > 0}
                    picked={picked?.col === c && picked.ids.has(o.id)}
                    onPick={() => toggle(c, o.id)}
                    onOpen={() => setOpen(o.id)}
                    onMove={(m) => void move(o, m)}
                  />
                ))
              )}
            </section>
          );
        })}
      </div>

      {picked && (
        <BulkBar
          col={picked.col}
          orders={pickedOrders}
          ctx={ctx}
          setup={setup}
          busy={pending}
          onClear={() => setPicked(null)}
          onRun={(a) => {
            const ids = pickedOrders.map((o) => o.id);
            const print = a === "confirm" ? pickedOrders.filter((o) => o.kitchen).map((o) => o.id) : [];
            void run(() => bulkOrdersAction(ids, a), print).then((ok) => ok && setPicked(null));
          }}
        />
      )}

      {open && (
        <OrderPanel
          key={open}
          orderId={open}
          card={openOrder}
          version={panelVersion}
          ctx={ctx}
          setup={setup}
          busy={pending}
          onClose={() => setOpen(null)}
          onMove={(o, m, prep) => move(o, m, prep)}
          onCancel={(why) => run(() => cancelOrderAction(open, why))}
        />
      )}
    </div>
  );
}

function Card({
  o, now, ctx, setup, col, busy, canPick, picked, onPick, onOpen, onMove,
}: {
  o: LiveCard;
  now: number;
  ctx: MoveCtx;
  setup: BoardSetup;
  col: ColumnId;
  busy: boolean;
  canPick: boolean;
  picked: boolean;
  onPick: () => void;
  onOpen: () => void;
  onMove: (m: Move) => void;
}) {
  const main = movesFor(o, ctx)[0];
  const pay = paymentChip(o);
  const kitchenOwns = inKitchen(o, ctx);
  // A merged column (e.g. Ready inside Preparing) says where the order is.
  const showStage = !DONE_STAGES.includes(o.stage) ? columnOf(o.stage, setup.by) !== o.stage && o.stage !== "in_transit" && o.stage !== "out_for_delivery" : col === "done";
  return (
    <article className={`flex flex-col gap-2 rounded-bo-card border-2 bg-bo-card p-3 shadow-sm ${o.stage === "new" ? "border-bo-accent" : picked ? "border-bo-ink" : "border-bo-border"}`}>
      <div className="flex items-start gap-2">
        {canPick && (
          <input
            type="checkbox"
            checked={picked}
            onChange={onPick}
            aria-label={fill(L.card.select, { number: o.number })}
            className="mt-1 h-5 w-5 shrink-0 accent-bo-accent"
          />
        )}
        <button type="button" onClick={onOpen} aria-label={fill(L.card.open, { number: o.number })} className="flex min-w-0 flex-1 flex-col items-start gap-1 text-start">
          <span className="flex w-full items-baseline justify-between gap-2">
            <span className="font-bo-heading text-lg font-bold">{o.number}</span>
            <span className="shrink-0 text-xs text-bo-muted" suppressHydrationWarning>{ago(o.createdAt, now)}</span>
          </span>
          {o.name && <span className="max-w-full truncate text-sm font-semibold">{o.name}</span>}
          <span className="text-sm text-bo-muted">
            {L.card.types[o.method]}
            {o.time && o.day ? ` · ${fill(L.card.forTime, { day: o.day, time: o.time })}` : ""}
            {o.area ? ` · ${o.area}` : ""}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold tabular-nums">{formatPrice(o.total)}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${pay.tone}`}>{pay.text}</span>
            {o.refused > 0 && (
              <span className="rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{fill(L.card.refused, { n: o.refused })}</span>
            )}
            {kitchenOwns && <span className="rounded-full bg-bo-ink px-2 py-0.5 text-xs font-bold text-white">{L.card.inKitchen}</span>}
            {showStage && !kitchenOwns && (
              <span className="rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">{stageLabel(o.stage, o, setup.by)}</span>
            )}
          </span>
        </button>
      </div>
      {main && (
        <button type="button" disabled={busy} onClick={() => onMove(main)} className={o.stage === "new" ? btnMain : btn}>
          {moveLabel(main, o, setup.by)}
        </button>
      )}
    </article>
  );
}

function BulkBar({
  col, orders, ctx, setup, busy, onClear, onRun,
}: {
  col: ColumnId;
  orders: LiveCard[];
  ctx: MoveCtx;
  setup: BoardSetup;
  busy: boolean;
  onClear: () => void;
  onRun: (a: BulkAction) => void;
}) {
  const actions = bulkFor(col, setup.by);
  return (
    <div role="region" aria-label={L.bulk.bar} className="sticky bottom-20 z-10 flex flex-wrap items-center gap-2 rounded-bo-card border border-bo-border bg-bo-card p-3 shadow-lg md:bottom-4">
      <p className="me-auto font-semibold">{plural(orders.length, L.bulk.selected)}</p>
      {actions.map((a) => {
        const misfits = orders.filter((o) => !bulkFits(a, o, ctx)).length;
        return (
          <span key={a} className="flex flex-col items-end">
            <button type="button" disabled={busy || misfits > 0} onClick={() => onRun(a)} className={btnMain}>
              {bulkLabel(a, setup.by)}
            </button>
            {misfits > 0 && <span className="text-xs text-bo-muted">{plural(misfits, L.bulk.notFit)}</span>}
          </span>
        );
      })}
      <button type="button" onClick={onClear} className={btn}>{L.bulk.clear}</button>
      {/* On the way: the cash to collect from the driver / the delivery company before pressing Delivered. */}
      {col === "on_way" && (() => {
        const cash = cashToCollect(orders);
        return (
          <p role="status" className="w-full rounded-xl bg-bo-attention-bg px-3 py-2 text-bo-attention-text">
            <span className="font-semibold">{setup.by === "company" ? L.bulk.cashCompany : setup.by === "own" ? L.bulk.cashDriver : L.bulk.cashBoth}</span>{" "}
            <span className="font-bo-heading text-lg font-bold tabular-nums">{formatPrice(cash.amount)}</span>{" "}
            <span className="text-sm">{plural(cash.count, L.bulk.cashCount)}</span>
          </p>
        );
      })()}
    </div>
  );
}

function OrderPanel({
  orderId, card, version, ctx, setup, busy, onClose, onMove, onCancel,
}: {
  orderId: string;
  card: LiveCard | null;
  version: number;
  ctx: MoveCtx;
  setup: BoardSetup;
  busy: boolean;
  onClose: () => void;
  onMove: (o: { id: string; kitchen: boolean }, m: Move, prep?: number) => Promise<boolean>;
  onCancel: (why: string) => Promise<boolean>;
}) {
  const [d, setD] = useState<LiveDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [prep, setPrep] = useState(PREP_CHOICES.includes(setup.defaultPrep) ? setup.defaultPrep : 20);
  const [cancelling, setCancelling] = useState(false);
  const [why, setWhy] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    let alive = true;
    getOrderDetailAction(orderId)
      .then((x) => alive && setD(x))
      .catch(() => {})
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [orderId, version, card?.stage, card?.status]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const o = d && d.stage ? { stage: d.stage, method: d.method, kitchen: d.kitchen } : null;
  const moves = o ? movesFor(o, ctx) : [];
  const final = d ? d.statusValue === "cancelled" || d.statusValue === "refused" || (d.stage !== null && DONE_STAGES.includes(d.stage)) : true;

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" aria-label={L.panel.close} onClick={onClose} className="absolute inset-0 bg-black/30" />
      <aside className="absolute inset-y-0 end-0 flex w-full flex-col overflow-y-auto bg-bo-card shadow-xl sm:w-[390px]">
        <header className="sticky top-0 flex items-center justify-between gap-2 border-b border-bo-border bg-bo-card px-4 py-3">
          <h2 id={titleId} className="font-bo-heading text-lg font-semibold">{fill(L.panel.title, { number: d?.number ?? card?.number ?? "" })}</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={L.panel.close} className="flex h-11 w-11 items-center justify-center rounded-full text-xl hover:bg-bo-page">×</button>
        </header>

        {!d ? (
          <p className="p-4 text-bo-muted">{loading ? L.panel.loading : L.errors.generic}</p>
        ) : (
          <div className="flex flex-col gap-4 p-4">
            {d.stage && (
              <p className="flex flex-wrap gap-1.5">
                <span className="rounded-full bg-bo-page px-2.5 py-1 text-xs font-bold">{stageLabel(d.stage, { method: d.method, kitchen: d.kitchen }, setup.by)}</span>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${paymentChip({ status: d.statusValue, stage: d.stage, payment: d.paymentMethod, method: d.method }).tone}`}>
                  {paymentChip({ status: d.statusValue, stage: d.stage, payment: d.paymentMethod, method: d.method }).text}
                </span>
              </p>
            )}

            <section className="flex flex-col gap-1">
              <h3 className="text-xs font-bold uppercase text-bo-muted">{L.panel.customer}</h3>
              <p className="font-semibold">{d.customer ?? "—"}</p>
              {d.phone && (
                <div className="flex flex-wrap gap-2">
                  <a href={`tel:${d.phone}`} className={btn}>{L.panel.call} {d.phone}</a>
                  <a href={waLink(d.phone)} target="_blank" rel="noopener noreferrer" className={btn}>{L.panel.whatsapp}</a>
                </div>
              )}
              {d.refused > 0 && (
                <p role="note" className="rounded-xl bg-status-refused-bg p-2 text-sm font-semibold text-status-refused-fg">{plural(d.refused, L.panel.refusedWarn)}</p>
              )}
            </section>

            <section className="flex flex-col gap-1">
              <h3 className="text-xs font-bold uppercase text-bo-muted">{L.panel.address}</h3>
              {d.method === "delivery" ? (
                d.fullAddress.map((line, i) => <p key={i} className={i === 0 ? "font-semibold" : "text-sm"}>{line}</p>)
              ) : (
                <p>{d.method === "pickup" ? L.panel.pickup : L.card.types.dine_in}</p>
              )}
              {d.pin && (
                <a href={googleMapsLink(d.pin)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{L.panel.maps}</a>
              )}
              {d.time && d.day && <p className="rounded-lg bg-bo-attention-bg px-3 py-1.5 text-sm font-bold text-bo-attention-text">{fill(L.card.forTime, { day: d.day, time: d.time })}</p>}
            </section>

            <section className="flex flex-col gap-1">
              <h3 className="text-xs font-bold uppercase text-bo-muted">{L.panel.items}</h3>
              <ul className="flex flex-col gap-1.5">
                {d.priced.map((l, i) => (
                  <li key={i} className="flex justify-between gap-3 text-sm">
                    <span>
                      <strong>{l.quantity} ×</strong> {l.name}{l.option ? ` · ${l.option}` : ""}
                      {l.extras.length > 0 && <span className="block text-xs text-bo-muted">{l.extras.join(" · ")}</span>}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatPrice(l.total)}</span>
                  </li>
                ))}
              </ul>
              <dl className="mt-1 flex flex-col gap-0.5 border-t border-bo-border pt-2 text-sm">
                <div className="flex justify-between"><dt>{L.panel.subtotal}</dt><dd className="tabular-nums">{formatPrice(d.subtotal)}</dd></div>
                {d.method === "delivery" && <div className="flex justify-between"><dt>{L.panel.delivery}</dt><dd className="tabular-nums">{formatPrice(d.deliveryFee)}</dd></div>}
                {d.extraFees.map((x, i) => <div key={i} className="flex justify-between"><dt>{x.label}</dt><dd className="tabular-nums">{formatPrice(x.amount)}</dd></div>)}
                <div className="flex justify-between font-bold"><dt>{L.panel.total}</dt><dd className="tabular-nums">{formatPrice(d.total)}</dd></div>
              </dl>
              <p className="text-sm"><span className="text-bo-muted">{L.panel.payment}:</span> {d.payment}</p>
              {d.notes && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{fill(L.panel.notes, { text: d.notes })}</p>}
            </section>

            {/* The next step(s): the main one first. */}
            {o && moves.length > 0 && (
              <section className="flex flex-col gap-2">
                {moves[0] === "confirmed" && d.kitchen && (
                  <div role="radiogroup" aria-label={fill(L.prepFor, { number: d.number })} className="flex flex-wrap gap-1.5">
                    {PREP_CHOICES.map((n) => (
                      <button key={n} type="button" role="radio" aria-checked={prep === n} onClick={() => setPrep(n)}
                        className={`min-h-11 min-w-11 rounded-lg border px-2 text-sm font-semibold ${prep === n ? "border-bo-ink bg-bo-ink text-white" : "border-bo-border"}`}>
                        {n}
                      </button>
                    ))}
                  </div>
                )}
                {moves.map((m, i) => (
                  <button key={m} type="button" disabled={busy} onClick={() => void onMove({ id: d.id, kitchen: d.kitchen }, m, prep)} className={i === 0 ? btnMain : btn}>
                    {moveLabel(m, { method: d.method, kitchen: d.kitchen }, setup.by)}
                  </button>
                ))}
              </section>
            )}
            {inKitchen({ stage: d.stage ?? "new", method: d.method, kitchen: d.kitchen }, ctx) && <p className="text-sm font-semibold text-bo-muted">{L.card.inKitchen}</p>}

            <section className="flex flex-wrap gap-x-4">
              {d.kitchen && (
                <a href={`/dashboard/kitchen/ticket/${d.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{L.panel.printTicket}</a>
              )}
              <a href={`/dashboard/kitchen/receipt/${d.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{L.panel.printReceipt}</a>
              <Link href={`/dashboard/invoices/${d.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{L.panel.fullInvoice}</Link>
            </section>

            {!final && <p className="text-xs text-bo-muted">{L.panel.moreSoon}</p>}

            {!final && (d.statusValue === "paid" ? (
              <p className="text-sm text-bo-muted">{L.panel.paidNoCancel}</p>
            ) : !cancelling ? (
              <button type="button" onClick={() => setCancelling(true)} className={`${btn} text-status-refused-fg`}>{L.panel.cancel}</button>
            ) : (
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void onCancel(why).then((ok) => ok && setCancelling(false));
                }}
              >
                <label className="flex flex-col gap-1 text-sm font-semibold">
                  {L.panel.cancelReason}
                  <textarea value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} rows={2} required className="rounded-xl border border-bo-border p-2 font-normal" />
                </label>
                <div className="flex gap-2">
                  <button type="submit" disabled={busy || !why.trim()} className={`${btnMain} bg-status-refused-fg`}>{L.panel.cancelGo}</button>
                  <button type="button" onClick={() => setCancelling(false)} className={btn}>{L.panel.cancelKeep}</button>
                </div>
              </form>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}
