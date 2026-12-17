"use client";

import { loyaltyLine } from "@/lib/loyalty/rules";
import { PrintButton, printSilently } from "@/components/backoffice/print-sheet";
import { ShareInvoice } from "@/components/backoffice/share-invoice";
import { InvoiceMail } from "@/components/backoffice/invoice-mail";
import { usePoll } from "@/lib/backoffice/use-poll";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { formatPrice } from "@/lib/format";
import { whishDue } from "@/lib/orders/whish-split";
import { fill, plural, t } from "@/lib/i18n";
import { googleMapsLink } from "@/lib/maps/config";
import { waLink } from "@/lib/whatsapp";
import type { LiveBoard, LiveCard, LiveDetail } from "@/lib/orders/live";
import { boardColumns, bulkFits, bulkFor, cashToCollect, columnOf, DONE_STAGES, inKitchen, movesFor, type BulkAction, type ColumnId, type DeliveryBy, type Move, type MoveCtx } from "@/lib/orders/stages";
import { bulkLabel, columnLabel, moveLabel, stageLabel } from "@/lib/orders/labels";
import {
  bulkOrdersAction, cancelOrderAction, depositPaidAction, getLiveBoardAction, getOrderDetailAction, moveOrderAction, proofUrlAction,
  requestDepositAction, reviewLinkAction, whishReceivedAction, whishToCashAction, type BoardResult,
  handoverAction, returnOrderAction, setCompanyFeeAction, setTrackingAction, setOrderEmailAction,
} from "@/app/dashboard/live/actions";
import { EmailLine } from "./email-fix";
import type { Partner } from "@/lib/orders/delivery";
import type { ReachList } from "@/lib/delivery/price-lists";
import { BalanceBanner, DeliveryBox, HandoverDialog, ReturnChips, ReturnForm, type HandKind } from "./delivery-bits";
import { canReturn } from "@/lib/orders/returns";
import { totalsView } from "@/lib/orders/exchange";
import { isOnlineOrder, type OrderSource } from "@/lib/orders/sources";
import { RefundBox } from "@/components/backoffice/refund-box";
import { messageLink, messagesFor, type MsgOrder, type MsgSetup } from "@/lib/orders/messages";
import type { MsgMoney } from "@/lib/whatsapp-messages";

const L = t.backoffice.live;
const POLL_MS = 8000;
const PREP_CHOICES = [10, 15, 20, 30, 45, 60];
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold hover:bg-bo-page disabled:opacity-60";
const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-3 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60";

export type BoardSetup = {
  by: DeliveryBy;
  /** An order whose panel opens at once (?open=<id>). */
  openId?: string;
  kitchenOn: boolean;
  /** Kitchen screen off: open the kitchen ticket(s) when restaurant orders are confirmed. */
  printOnConfirm: boolean;
  /** Rights (lib/backoffice/rights.ts), worked out on the server. */
  canDownload: boolean;
  canShare: boolean;
  canResend: boolean;
  canPack: boolean;
  restaurant: boolean;
  defaultPrep: number;
  /** WhatsApp texts, shop name, Whish details, deposit "how to pay" (Step 11 A2). */
  msg: MsgSetup;
  /** The deposit amount offered first: the shop's fixed amount, or the order's delivery fee. */
  deposit: { type: "fixed" | "delivery_fee"; amount: number | null };
  /** The shop's ACTIVE delivery companies and drivers (Step 11 B1). */
  partners: { companies: Partner[]; drivers: Partner[] };
  /** Where each company delivers (its price list): a company never takes an order it doesn't deliver to. */
  reach: Record<string, ReachList>;
};

/** Handing over opens the dialog (who takes it + tracking) instead of moving at once. */
const handKind = (m: Move | BulkAction): HandKind | null =>
  m === "in_transit" || m === "handed" ? "company" : m === "out_for_delivery" || m === "out" ? "driver" : null;

const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
const historyTime = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

const cardMsg = (o: LiveCard): MsgOrder => ({
  number: o.number, name: o.name, phone: o.phone, lang: o.lang, stage: o.stage, status: o.status, method: o.method,
  total: o.total, whish: o.whish, deposit: o.deposit, trackToken: o.trackToken, hasEmail: o.hasEmail, reviewed: o.reviewed,
  courierPays: o.courierPays, courierFee: o.courierFee, paidBefore: o.paidBefore,
});

function ago(from: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(from)) / 60_000));
  if (m === 0) return L.card.justNow;
  if (m < 60) return fill(L.card.ago, { n: m });
  return fill(L.card.agoH, { h: Math.floor(m / 60), m: m % 60 });
}

function paymentChip(
  o: { status: string; stage: string | null; payment: "cod" | "whish"; method: string; total?: number; whish?: { status: string; dueAt: string | null } | null },
  now: number,
): { text: string; tone: string } | null {
  if (o.stage === "returned" && o.status !== "paid") return null; // the Returned chip says it all
  if (o.status === "paid") return { text: L.card.paid, tone: "bg-status-paid-bg text-status-paid-fg" };
  if (o.total === 0 && o.method !== "dine_in") return { text: t.payment.nothing, tone: "bg-status-paid-bg text-status-paid-fg" }; // a free order
  if (o.payment === "whish") {
    if (o.whish?.status === "proof") return { text: L.money.whishCheck, tone: "bg-bo-attention text-bo-ink" };
    if (o.whish?.dueAt && Date.parse(o.whish.dueAt) < now) return { text: L.money.whishOverdue, tone: "bg-status-refused-bg text-status-refused-fg" };
    return { text: L.money.whishWaiting, tone: "bg-status-pending-bg text-status-pending-fg" };
  }
  if (o.stage === "delivered" && o.method === "delivery") return { text: L.card.cashWithCompany, tone: "bg-status-pending-bg text-status-pending-fg" };
  return { text: L.card.cash, tone: "bg-bo-page text-bo-ink" };
}

/** Kitchen tickets open in a new tab: the window is opened during the tap (pop-up blockers), filled after the save. */
const ticketUrl = (ids: string[]) => (ids.length === 1 ? `/dashboard/kitchen/ticket/${ids[0]}` : `/dashboard/kitchen/tickets?ids=${ids.join(",")}`);

export function OrdersBoard({ initial, setup, active = true }: { initial: LiveBoard; setup: BoardSetup; active?: boolean }) {
  const [board, setBoard] = useState(initial);
  const [now, setNow] = useState(() => Date.parse(initial.at));
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  // ?open=<id> (e.g. right after "+ New order"): that order's panel opens.
  const [open, setOpen] = useState<string | null>(setup.openId ?? null);
  const [picked, setPicked] = useState<{ col: ColumnId; ids: Set<string> } | null>(null);
  const [pending, startTransition] = useTransition();
  const [panelVersion, setPanelVersion] = useState(0);
  /** After "Handed to…" / "Out for delivery" in bulk: the orders to tell (optional). */
  const [tell, setTell] = useState<string[] | null>(null);
  const [hand, setHand] = useState<{ kind: HandKind; ids: string[] } | null>(null);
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
  // One timer, never two requests at once, paused while the browser tab is hidden (usePoll).
  usePoll(async () => {
    setNow(Date.now());
    try {
      const r = await getLiveBoardAction();
      setOffline(false);
      take(r);
    } catch {
      setOffline(true);
    }
  }, POLL_MS, active);

  /** Runs an action; opens kitchen tickets for confirmed restaurant orders when the setting asks for it. */
  const run = (fn: () => Promise<BoardResult>, printIds: string[] = []) =>
    new Promise<boolean>((resolve) => {
      const autoPrint = setup.printOnConfirm && !setup.kitchenOn && printIds.length > 0;
      startTransition(async () => {
        try {
          const ok = take(await fn());
          // Straight to the print dialog on this page (hidden frame), no new tab.
          if (ok && autoPrint) printSilently(ticketUrl(printIds));
          setPanelVersion((v) => v + 1);
          resolve(ok);
        } catch {
          setError(L.errors.generic);
          resolve(false);
        }
      });
    });

  const move = (o: { id: string; kitchen: boolean }, m: Move, prep?: number) => {
    const kind = handKind(m);
    if (kind) {
      setHand({ kind, ids: [o.id] });
      return Promise.resolve(true);
    }
    return run(() => moveOrderAction(o.id, m, m === "confirmed" && o.kitchen ? prep ?? setup.defaultPrep : undefined), m === "confirmed" && o.kitchen ? [o.id] : []);
  };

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
      <BalanceBanner balances={board.balances} />
      {board.orders.length === 0 && <p className="rounded-bo-card bg-bo-card p-6 text-center text-bo-muted">{L.none}</p>}

      {/* Tablet landscape first: the columns side by side; narrower screens swipe sideways. */}
      {/* relative: the hidden "Select all in …" labels stay INSIDE this strip — pinned to the page they
          stretched it to 1180 px on phones (zoomed out, bottom tabs gone). scroll-px-4: columns snap with room. */}
      <div className="relative -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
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
            const kind = handKind(a);
            if (kind) return setHand({ kind, ids });
            const print = a === "confirm" ? pickedOrders.filter((o) => o.kitchen).map((o) => o.id) : [];
            void run(() => bulkOrdersAction(ids, a), print).then((ok) => {
              if (!ok) return;
              setPicked(null);
              if (a === "handed" || a === "out") setTell(ids);
            });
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
          onRun={(fn) => run(fn)}
          now={now}
        />
      )}

      {hand && (
        <HandoverDialog
          orders={board.orders.filter((o) => hand.ids.includes(o.id))}
          kind={hand.kind}
          partners={(hand.kind === "company" ? setup.partners.companies : setup.partners.drivers).filter((p) => p.active)}
          reach={setup.reach}
          onSubmit={async (partner, tracking, ids) => {
            const r = await handoverAction(ids, hand.kind, partner, tracking);
            if (r.ok) {
              take({ ok: true, board: r.board });
              setPicked(null);
              setPanelVersion((v) => v + 1);
            }
            return r;
          }}
          onTell={(ids) => {
            setHand(null);
            setTell(ids);
          }}
          onClose={() => setHand(null)}
        />
      )}

      {tell && (
        <TellCustomers orders={board.orders.filter((o) => tell.includes(o.id))} setup={setup} onClose={() => setTell(null)} />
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
  const pay = paymentChip(o, now);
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
            {pay && <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${pay.tone}`}>{pay.text}</span>}
            <ReturnChips o={o} />
            {o.deposit.status !== "none" && o.status !== "paid" && (
              <span className="rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">{o.deposit.status === "paid" ? L.money.depositPaidChip : L.money.depositChip}</span>
            )}
            {o.refused > 0 && (
              <span className="rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{fill(L.card.refused, { n: o.refused })}</span>
            )}
            {kitchenOwns && <span className="rounded-full bg-bo-ink px-2 py-0.5 text-xs font-bold text-white">{L.card.inKitchen}</span>}
            {o.partner && (o.stage === "in_transit" || o.stage === "out_for_delivery" || o.stage === "delivered") && (
              <span className="max-w-full truncate rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">
                {fill(o.partnerKind === "driver" ? L.delivery.withDriver : L.delivery.withCompany, { name: o.partner })}
                {o.tracking ? ` · ${o.tracking}` : ""}
              </span>
            )}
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
  // Only the actions at least one ticked order can do (e.g. ready orders never show "Ready" again).
  const actions = bulkFor(col, setup.by)
    .map((a) => ({ a, misfits: orders.filter((o) => !bulkFits(a, o, ctx)).length }))
    .filter((x) => x.misfits < orders.length);
  const mixed = actions.filter((x) => x.misfits > 0);
  return (
    <div role="region" aria-label={L.bulk.bar} className="sticky bottom-20 z-10 flex flex-wrap items-center gap-2 rounded-bo-card border border-bo-border bg-bo-card p-3 shadow-lg md:bottom-4">
      <p className="me-auto font-semibold">{plural(orders.length, L.bulk.selected)}</p>
      {actions.map(({ a, misfits }) => (
        <button key={a} type="button" disabled={busy || misfits > 0} onClick={() => onRun(a)} className={btnMain}>
          {bulkLabel(a, setup.by)}
        </button>
      ))}
      {!setup.restaurant && setup.canPack && col === "confirmed" && (
        <PrintButton href={`/dashboard/live/packing?ids=${orders.map((o) => o.id).join(",")}`} className={btn} label={<>{t.backoffice.invoiceSheet.packingMany} ({orders.length})</>} />
      )}
      <button type="button" onClick={onClear} className={btn}>{L.bulk.clear}</button>
      {actions.length === 0 && <p className="w-full text-sm text-bo-muted">{L.bulk.noneFit}</p>}
      {mixed.map(({ a, misfits }) => (
        <p key={a} className="w-full text-sm text-bo-muted">
          {bulkLabel(a, setup.by)}: {plural(misfits, L.bulk.notFit)}
        </p>
      ))}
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
  orderId, card, version, ctx, setup, busy, onClose, onMove, onCancel, onRun, now,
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
  onRun: (fn: () => Promise<BoardResult>) => Promise<boolean>;
  now: number;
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
  const tv = d ? totalsView(d) : { credit: 0, discount: 0, fee: 0, free: false };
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
            {d.stage && (() => {
              const pay = paymentChip({ status: d.statusValue, stage: d.stage, payment: d.paymentMethod, method: d.method, total: d.total, whish: d.whish }, now);
              return (
                <p className="flex flex-wrap gap-1.5">
                  {d.stage !== "returned" && <span className="rounded-full bg-bo-page px-2.5 py-1 text-xs font-bold">{stageLabel(d.stage, { method: d.method, kitchen: d.kitchen }, setup.by)}</span>}
                  {pay && <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${pay.tone}`}>{pay.text}</span>}
                  <ReturnChips o={{ ...d, status: d.statusValue }} />
                </p>
              );
            })()}
            {d.returned?.note && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{d.returned.note}</p>}

            <section className="flex flex-col gap-1">
              <h3 className="text-xs font-bold uppercase text-bo-muted">{L.panel.customer}</h3>
              <p className="font-semibold">
                {d.customer ?? "—"}
                {d.loyalty && loyaltyLine(d.loyalty) && <span className="font-normal text-bo-muted"> · {loyaltyLine(d.loyalty)}</span>}
              </p>
              {d.phone && (
                <div className="flex flex-wrap gap-2">
                  <a href={`tel:${d.phone}`} className={btn}>{L.panel.call} {d.phone}</a>
                  <a href={waLink(d.phone)} target="_blank" rel="noopener noreferrer" className={btn}>{L.panel.whatsapp}</a>
                </div>
              )}
              {d.method !== "dine_in" && (
                <EmailLine key={d.email.value ?? ""} email={d.email} source={d.source} busy={busy} onSave={(v) => onRun(() => setOrderEmailAction(d.id, v))} />
              )}
              {d.method !== "dine_in" && d.statusValue !== "unconfirmed" && (
                <InvoiceMail key={`${d.email.value ?? ""}-${d.invoiceMail?.state ?? ""}`} orderId={d.id} mail={d.invoiceMail} email={d.email.value} confirmed allowed={setup.canResend} onSent={() => void onRun(() => getLiveBoardAction())} />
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
                      {l.free && <span className="ms-1 rounded-full bg-status-paid-bg px-2 text-xs font-bold text-status-paid-fg">{t.loyalty.free}</span>}
                      {l.extras.length > 0 && <span className="block text-xs text-bo-muted">{l.extras.join(" · ")}</span>}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatPrice(l.total)}</span>
                  </li>
                ))}
              </ul>
              <dl className="mt-1 flex flex-col gap-0.5 border-t border-bo-border pt-2 text-sm">
                <div className="flex justify-between"><dt>{L.panel.subtotal}</dt><dd className="tabular-nums">{formatPrice(d.subtotal)}</dd></div>
                {tv.credit > 0 && (
                  <div className="flex justify-between gap-3">
                    <dt>{fill(t.backoffice.restaurant.kitchen.receipt.exchangeCredit, { number: d.exchangeOf ?? "" })}</dt>
                    <dd className="tabular-nums">−{formatPrice(tv.credit)}</dd>
                  </div>
                )}
                {tv.discount > 0 && (
                  <div className="flex justify-between gap-3">
                    <dt>{tv.free ? t.backoffice.restaurant.kitchen.receipt.freeOrder : t.backoffice.restaurant.kitchen.receipt.discount}</dt>
                    <dd className="tabular-nums">−{formatPrice(tv.discount)}</dd>
                  </div>
                )}
                {d.reward && <div className="flex justify-between gap-3 font-semibold text-status-paid-fg"><dt>{fill(t.loyalty.checkout.line, { label: d.reward.label })}</dt><dd className="tabular-nums">−{formatPrice(d.reward.amount)}</dd></div>}
                {d.method === "delivery" && !d.courier && <div className="flex justify-between"><dt>{d.exchangeOf ? t.backoffice.restaurant.kitchen.receipt.exchangeFee : L.panel.delivery}</dt><dd className="tabular-nums">{formatPrice(tv.fee)}</dd></div>}
                {d.extraFees.map((x, i) => <div key={i} className="flex justify-between"><dt>{x.label}</dt><dd className="tabular-nums">{formatPrice(x.amount)}</dd></div>)}
                <div className="flex justify-between font-bold"><dt>{L.panel.total}</dt><dd className="tabular-nums">{formatPrice(d.total)}</dd></div>
              </dl>
              <p className="text-sm"><span className="text-bo-muted">{L.panel.payment}:</span> {d.payment}</p>
              {d.cash && <p className="text-sm text-bo-muted">{fill(t.backoffice.pages.invoice.cash, { usd: formatPrice(d.cash.usd), change: d.cash.changeText })}</p>}
              {d.exchangeKept !== null && d.exchangeKept > 0 && <p className="text-sm text-bo-muted">{fill(t.backoffice.newOrder.exchange.kept, { amount: formatPrice(d.exchangeKept) })}</p>}
              <RefundBox orderId={d.id} owed={d.refundOwed} refunded={d.refunded} later={d.statusValue === "cancelled" || d.statusValue === "refused" || d.stage === "returned" ? null : d.exchangeRefund} onSent={() => onRun(() => getLiveBoardAction())} />
              {d.notes && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{fill(d.source && !isOnlineOrder(d.source as OrderSource) ? L.panel.shopNotes : L.panel.notes, { text: d.notes })}</p>}
            </section>

            <DeliveryBox
              key={d.tracking ?? ""}
              d={{ ...d, company: d.partnerKind === "company" || (d.partnerKind === null && (d.stage === "in_transit" || d.stage === "delivered")) }}
              busy={busy}
              onSaveTracking={(v) => onRun(() => setTrackingAction(d.id, v))}
              onSaveFee={(v) => onRun(() => setCompanyFeeAction(d.id, v))}
            />
            <MoneyBox d={d} setup={setup} now={now} busy={busy} onRun={onRun} />
            <WaBox d={d} setup={setup} />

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

            {d.editable && (
              <Link href={`/dashboard/live/edit/${d.id}`} className={btn}>{L.panel.edit}</Link>
            )}
            {d.history.length > 0 && (
              <details className="rounded-xl border border-bo-border">
                <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-semibold">{fill(L.panel.history, { n: d.history.length })}</summary>
                <ol className="flex flex-col gap-2 px-3 pb-3 text-sm">
                  {d.history.map((h, i) => (
                    <li key={i}>
                      <span className="text-bo-muted">{historyTime.format(Date.parse(h.at))} · {h.who}</span>
                      <p>{h.text}</p>
                    </li>
                  ))}
                </ol>
              </details>
            )}

            <section className="flex flex-wrap gap-x-4">
              {d.kitchen && (
                <PrintButton href={`/dashboard/kitchen/ticket/${d.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" label={<>{L.panel.printTicket}</>} />
              )}
              {!setup.restaurant && (
                <PrintButton href={`/dashboard/invoices/${d.id}/print`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" label={<>{t.backoffice.invoiceSheet.invoice}</>} />
              )}
              {!setup.restaurant && d.gift && (
                <PrintButton href={`/dashboard/invoices/${d.id}/gift`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" label={<>{t.backoffice.invoiceSheet.giftSlip}</>} />
              )}
              {/* Packing slip: only while the order waits to be packed (Confirmed column). */}
              {!setup.restaurant && setup.canPack && d.stage && columnOf(d.stage, setup.by) === "confirmed" && (
                <PrintButton href={`/dashboard/live/packing?ids=${d.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" label={<>{t.backoffice.invoiceSheet.packing}</>} />
              )}
              {setup.canDownload && (
                <a href={`/dashboard/invoices/${d.id}/pdf`} download className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{t.backoffice.invoiceSheet.pdf}</a>
              )}
              {setup.canShare && d.invoiceToken && setup.msg.shopBase && (
                <ShareInvoice token={d.invoiceToken} shopBase={setup.msg.shopBase} shopName={setup.msg.shopName} number={d.number} name={d.customer} phone={d.phone} lang={d.lang} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" />
              )}
              <PrintButton href={`/dashboard/kitchen/receipt/${d.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4" label={<>{L.panel.printReceipt}</>} />
              <Link href={`/dashboard/invoices/${d.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{L.panel.fullInvoice}</Link>
            </section>

            {canReturn({ method: d.method, stage: d.stage, status: d.statusValue }) && (
              <ReturnForm
                o={{ status: d.statusValue, total: d.total, deposit: d.deposit }}
                busy={busy}
                onSubmit={(reason, restock, note) => onRun(() => returnOrderAction(d.id, reason, restock, note))}
              />
            )}

            {!final && !canReturn({ method: d.method, stage: d.stage, status: d.statusValue }) && (d.statusValue === "paid" ? (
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

/** How much the customer sends on Whish (the order's snapshot) — and why ("full amount (incl. delivery)"). */
function WhishAmount({ d }: { d: LiveDetail }) {
  const due = whishDue({
    payment: d.paymentMethod, itemsOnly: d.whishItemsOnly, shopTotal: d.total, courierFee: d.courierFee ?? null,
    deliveryFee: d.deliveryFee, depositPaid: (d.deposit.status === "paid" ? d.deposit.amount : 0) + (d.paidBefore ?? 0),
  });
  if (!due) return null;
  return (
    <div className="text-sm">
      <p className="font-semibold">{fill(due.full ? L.money.whishFull : L.money.whishAmount, { amount: formatPrice(due.amount) })}</p>
      {due.cashFee > 0 && <p className="text-bo-muted">{fill(L.money.whishCashFee, { fee: formatPrice(due.cashFee) })}</p>}
    </div>
  );
}

/** Whish (received / to cash) or the cash order's deposit (ask / received). */
function MoneyBox({
  d, setup, now, busy, onRun,
}: {
  d: LiveDetail;
  setup: BoardSetup;
  now: number;
  busy: boolean;
  onRun: (fn: () => Promise<BoardResult>) => Promise<boolean>;
}) {
  const M = L.money;
  const first = setup.deposit.type === "delivery_fee" ? d.deliveryFee : setup.deposit.amount;
  const [asking, setAsking] = useState(false);
  const [amount, setAmount] = useState(first ? String(first) : "");
  const open = d.statusValue === "unconfirmed" || d.statusValue === "pending";
  if (!open) return null;

  if (d.whish && d.whish.status !== "received") {
    const late = d.whish.dueAt !== null && Date.parse(d.whish.dueAt) < now;
    const proofs = d.whish.proofs;
    return (
      <section className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
        <h3 className="text-xs font-bold uppercase text-bo-muted">{M.title}</h3>
        <WhishAmount d={d} />
        {d.whish.dueAt && !late && <p className="text-sm">{fill(M.whishDue, { time: clock.format(Date.parse(d.whish.dueAt)) })}</p>}
        {late && d.whish.dueAt && <p className="rounded-lg bg-status-refused-bg p-2 text-sm font-semibold text-status-refused-fg">{fill(M.whishLate, { time: clock.format(Date.parse(d.whish.dueAt)) })}</p>}
        <p className="text-sm">{d.whish.hasProof ? M.whishProof : M.whishNoProof}</p>
        {d.whish.hasProof && (
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: Math.max(1, proofs) }, (_, i) => (
              <button
                key={i}
                type="button"
                className={btn}
                onClick={() => {
                  const win = window.open("about:blank", "_blank");
                  void proofUrlAction(d.id, i).then((url) => {
                    if (url && win) win.location.href = url;
                    else win?.close();
                  });
                }}
              >
                {proofs > 1 ? fill(M.seeProofN, { n: i + 1 }) : M.seeProof}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={btnMain} onClick={() => void onRun(() => whishReceivedAction(d.id))}>{M.whishReceived}</button>
          <button type="button" disabled={busy} className={btn} onClick={() => void onRun(() => whishToCashAction(d.id))}>{M.toCash}</button>
        </div>
      </section>
    );
  }
  if (d.paymentMethod !== "cod") return null;

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
      <h3 className="text-xs font-bold uppercase text-bo-muted">{M.title}</h3>
      {d.stage === "delivered" && d.statusValue === "pending" && (
        <>
          <p className="text-sm font-semibold">{L.card.cashWithCompany}: {formatPrice(Math.max(0, d.total - (d.deposit.status === "paid" ? d.deposit.amount : 0) - (d.paidBefore ?? 0)))}</p>
        </>
      )}
      {d.deposit.status === "paid" && (
        <p className="text-sm font-semibold">
          {fill(M.depositPaid, { amount: formatPrice(d.deposit.amount), rest: formatPrice(Math.max(0, d.total - d.deposit.amount)) })}
        </p>
      )}
      {d.deposit.status === "requested" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{fill(M.depositAsked, { amount: formatPrice(d.deposit.amount) })}</p>
          <button type="button" disabled={busy} className={btnMain} onClick={() => void onRun(() => depositPaidAction(d.id))}>{M.depositPaidBtn}</button>
        </div>
      )}
      {d.deposit.status === "none" && !asking && d.stage !== "delivered" && d.total > 0 && (
        <button type="button" className={btn} onClick={() => setAsking(true)}>{M.depositAsk}</button>
      )}
      {d.deposit.status === "none" && asking && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void onRun(() => requestDepositAction(d.id, Number(amount.replace(",", ".")))).then((ok) => ok && setAsking(false));
          }}
        >
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {M.depositAmount}
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required className="min-h-11 w-32 rounded-xl border border-bo-border px-3 font-normal" />
          </label>
          <button type="submit" disabled={busy} className={btnMain}>{M.depositSend}</button>
          <button type="button" onClick={() => setAsking(false)} className={btn}>{M.cancel}</button>
        </form>
      )}
    </section>
  );
}

/** The money lines under the items in a WhatsApp message (same as the panel's totals: they add up to the total). */
function moneyLines(d: LiveDetail): MsgMoney[] {
  const tv = totalsView(d);
  const out: MsgMoney[] = [];
  if (tv.credit > 0) out.push({ kind: "credit", amount: -tv.credit, label: d.exchangeOf ?? undefined });
  if (tv.discount > 0) out.push({ kind: "discount", amount: -tv.discount });
  if (d.reward) out.push({ kind: "reward", amount: -d.reward.amount });
  if (d.method === "delivery" && !d.courier) out.push({ kind: "delivery", amount: tv.fee });
  for (const x of d.extraFees) out.push({ kind: "fee", amount: x.amount, label: x.label });
  if (d.tva && !d.tva.included && d.tva.amount > 0) out.push({ kind: "tva", amount: d.tva.amount });
  return out;
}

/** The WhatsApp messages that fit this order now, in the customer's language. */
function WaBox({ d, setup }: { d: LiveDetail; setup: BoardSetup }) {
  const W = L.wa;
  const [note, setNote] = useState<string | null>(null);
  const o: MsgOrder = {
    number: d.number, name: d.customer, phone: d.phone, lang: d.lang, stage: d.stage, status: d.statusValue, method: d.method,
    total: d.total, whish: d.whish, deposit: d.deposit, trackToken: d.trackToken, hasEmail: d.hasEmail, reviewed: d.reviewed,
    courierPays: d.courier, courierFee: d.courierFee, paidBefore: d.paidBefore,
    lines: d.priced.map((l) => ({ quantity: l.quantity, name: l.name, option: l.option, total: l.total })),
    money: moneyLines(d),
    address: d.fullAddress,
  };
  const keys = messagesFor(o, setup.msg.whish !== null);
  if (keys.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-bold uppercase text-bo-muted">{W.title} · {W.lang[d.lang]}</h3>
      {!d.phone ? (
        <p className="text-sm text-bo-muted">{W.noPhone}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {keys.map((k) =>
            k === "review" ? (
              <button
                key={k}
                type="button"
                className={btn}
                onClick={() => {
                  const win = window.open("about:blank", "_blank");
                  void reviewLinkAction(d.id).then((link) => {
                    const href = link ? messageLink("review", o, setup.msg, link) : null;
                    if (href && win) win.location.href = href;
                    else {
                      win?.close();
                      setNote(W.reviewNotYet);
                    }
                  });
                }}
              >
                {W.review}
              </button>
            ) : (
              <a key={k} href={messageLink(k, o, setup.msg) ?? "#"} target="_blank" rel="noopener noreferrer" className={btn}>
                {W[k]}
              </a>
            ),
          )}
        </div>
      )}
      {note && <p role="status" className="text-sm text-bo-muted">{note}</p>}
    </section>
  );
}

/** After a bulk hand-over: one "On its way" WhatsApp button per customer (optional). */
function TellCustomers({ orders, setup, onClose }: { orders: LiveCard[]; setup: BoardSetup; onClose: () => void }) {
  const T = L.tell;
  const [sent, setSent] = useState<Set<string>>(new Set());
  const titleId = useId();
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" aria-label={L.panel.close} onClick={onClose} className="absolute inset-0 bg-black/30" />
      <div className="absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-3xl bg-bo-card p-4 shadow-xl sm:inset-auto sm:start-1/2 sm:top-1/2 sm:w-[440px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl rtl:sm:translate-x-1/2">
        <h2 id={titleId} className="font-bo-heading text-lg font-semibold">{T.title}</h2>
        <p className="mt-1 text-sm text-bo-muted">{T.intro}</p>
        <ul className="mt-3 flex flex-col gap-2">
          {orders.map((o) => {
            const key = o.stage === "in_transit" ? "onway_company" : "onway_own";
            const href = messageLink(key, cardMsg(o), setup.msg);
            return (
              <li key={o.id} className="flex items-center justify-between gap-2 rounded-xl border border-bo-border p-2">
                <span className="min-w-0 truncate text-sm"><strong>{o.number}</strong>{o.name ? ` · ${o.name}` : ""}</span>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" onClick={() => setSent((s) => new Set(s).add(o.id))} className={sent.has(o.id) ? btn : btnMain}>
                    {sent.has(o.id) ? T.sent : fill(T.send, { name: o.name ?? o.number })}
                  </a>
                ) : (
                  <span className="text-xs text-bo-muted">{L.wa.noPhone}</span>
                )}
              </li>
            );
          })}
        </ul>
        <button type="button" onClick={onClose} className={`${btn} mt-3 w-full`}>{T.done}</button>
      </div>
    </div>
  );
}
