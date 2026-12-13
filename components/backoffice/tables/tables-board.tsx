"use client";

import { PrintButton } from "@/components/backoffice/print-sheet";
import { BillLoyaltyBox } from "./bill-loyalty";
import { usePoll } from "@/lib/backoffice/use-poll";
import { waLink } from "@/lib/whatsapp";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t, plural } from "@/lib/i18n";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import {
  addItemsAction, billHistoryAction, blockPhoneAction, cancelLineAction, clearCallAction, closeBillAction, confirmRoundAction,
  editLineAction, getTablesBoardAction, moveBillAction, moveRoundAction, newTableCodeAction, pauseTablesAction, priceLineAction,
  rejectRoundAction, reopenBillAction, roundStageAction, unblockPhoneAction, type BoardResult,
} from "@/app/dashboard/tables/actions";
import { liveBillRounds, tableState, type BoardBill, type BoardHistory, type BoardLine, type BoardRound, type BoardTable, type Picker, type TableState, type TablesBoard } from "@/lib/backoffice/tables-types";
import { ItemPicker, PicksForm, btn, btnMain, input, itemOf, picksFromLine, type Picks } from "./picks-form";

const tt = t.backoffice.tables;
const POLL_MS = 8000;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

export type QrCard = { id: string; name: string; zone: string | null; visible: boolean; url: string; svg: string };

const TILE: Record<TableState, string> = {
  free: "border-bo-border bg-status-cancelled-bg text-status-cancelled-fg",
  needs_ok: "border-bo-attention bg-status-unconfirmed-bg text-status-unconfirmed-fg",
  open: "border-status-paid-fg/30 bg-status-paid-bg text-status-paid-fg",
  bill: "border-status-refused-fg/30 bg-status-refused-bg text-status-refused-fg",
  waiter: "border-status-pending-fg/30 bg-status-pending-bg text-status-pending-fg",
};
const STATES: TableState[] = ["free", "needs_ok", "open", "bill", "waiter"];

const minutes = (from: string, now: number) => Math.max(0, Math.round((now - Date.parse(from)) / 60_000));
const held = (r: BoardRound) => r.kitchen === "held" && r.status === "unconfirmed";
/** A round's stage buttons: kitchen screen off = Preparing / Ready / Served; on = Served once the kitchen says Ready. */
function roundMoves(r: BoardRound, kitchenOn: boolean): ("preparing" | "ready" | "served")[] {
  if (r.status === "cancelled" || r.status === "refused" || held(r)) return [];
  if (r.stage === "ready") return ["served"];
  if (kitchenOn) return [];
  if (r.stage === "confirmed") return ["preparing", "ready"];
  if (r.stage === "preparing") return ["ready"];
  return [];
}

/** "Something needs staff": held rounds, waiter calls, bill asked (for the sound). */
function alerts(b: TablesBoard): Set<string> {
  const out = new Set<string>();
  for (const bill of b.bills) {
    for (const r of bill.rounds) if (held(r)) out.add(`r:${r.id}`);
    if (bill.billAsked) out.add(`b:${bill.id}`);
  }
  for (const tb of b.tables) if (tb.waiterCalled) out.add(`w:${tb.id}`);
  return out;
}

export function TablesBoardView({ initial, picker, qrs, active = true }: { initial: TablesBoard; picker: Picker; qrs: QrCard[]; active?: boolean }) {
  const [board, setBoard] = useState(initial);
  const [tab, setTab] = useState<"tables" | "qr">("tables");
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [now, setNow] = useState(() => Date.parse(initial.at));
  useEffect(() => {
    // After the first paint: the browser's clock (the server's would be stale; using it first avoids a hydration mismatch).
    const id = window.setTimeout(() => setNow(Date.now()), 0);
    return () => window.clearTimeout(id);
  }, []);
  const [pending, startTransition] = useTransition();
  const seen = useRef(alerts(initial));

  const take = useCallback((r: BoardResult) => {
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    setError(null);
    const fresh = [...alerts(r.board)].filter((k) => !seen.current.has(k));
    seen.current = alerts(r.board);
    // (The sounds come from Live's "Start (sound + alerts)".)
    if (fresh.length > 0) setAnnounce(tt.alert);
    setBoard(r.board);
    return true;
  }, []);

  // Refresh at once when this tab is shown (another tab may have moved orders), then every few seconds.
  // One timer, never two requests at once, paused while the browser tab is hidden (usePoll).
  usePoll(async () => {
    setNow(Date.now());
    try {
      const r = await getTablesBoardAction();
      setOffline(false);
      take(r);
    } catch {
      setOffline(true);
    }
  }, POLL_MS, active);

  /** Runs an action, shows its error, returns true when it worked. */
  const act = (fn: () => Promise<BoardResult>, after?: () => void) =>
    new Promise<boolean>((resolve) =>
      startTransition(async () => {
        try {
          const ok = take(await fn());
          if (ok) after?.();
          resolve(ok);
        } catch {
          setError(tt.errors.generic);
          resolve(false);
        }
      }),
    );

  const billOf = (tableId: string) => board.bills.find((b) => b.tableId === tableId);
  const counts = STATES.map((s) => [s, board.tables.filter((tb) => tb.visible && tableState(tb, billOf(tb.id)) === s).length] as const);
  const sel = board.tables.find((tb) => tb.id === selected) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <p className="sr-only" aria-live="assertive">{announce}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label={tt.title} className="flex gap-1 rounded-xl border border-bo-border bg-bo-card p-1">
          {(["tables", "qr"] as const).map((x) => (
            <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}
              className={`min-h-11 rounded-lg px-4 text-sm font-semibold ${tab === x ? "bg-bo-ink text-white" : ""}`}>
              {x === "tables" ? tt.tabTables : tt.tabQr}
            </button>
          ))}
        </div>
        <label className="ms-auto inline-flex min-h-11 items-center gap-2 rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-semibold">
          <input type="checkbox" checked={board.paused} disabled={pending} onChange={(e) => void act(() => pauseTablesAction(e.target.checked))} className="h-5 w-5" />
          {tt.pause}
        </label>
      </div>
      {board.paused && <p role="status" className="rounded-xl bg-bo-attention-bg p-3 text-sm font-semibold text-bo-attention-text">{tt.pausedNote}</p>}
      {offline && <p role="status" className="text-sm text-bo-muted">{t.backoffice.restaurant.kitchen.offline}</p>}
      {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm font-semibold text-status-refused-fg">{error}</p>}

      {tab === "qr" ? (
        <QrTab qrs={qrs} owner={board.owner} pending={pending} onNewCode={(id) => act(() => newTableCodeAction(id), () => window.location.reload())} />
      ) : board.tables.length === 0 ? (
        <p className="rounded-xl border border-bo-border bg-bo-card p-5 text-bo-muted">
          {tt.noTables} <Link href="/dashboard/settings/restaurant" className="font-semibold text-bo-accent underline">{tt.addTables}</Link>
        </p>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <ul className="flex flex-wrap gap-2" aria-label={tt.legend}>
              {counts.map(([s, n]) => (
                <li key={s} className={`rounded-full border px-3 py-1 text-sm font-semibold ${TILE[s]}`}>{tt.states[s]} · {n}</li>
              ))}
            </ul>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {board.tables.filter((tb) => tb.visible || billOf(tb.id)).map((tb) => {
                const bill = billOf(tb.id);
                const st = tableState(tb, bill);
                const live = bill ? liveBillRounds(bill) : [];
                return (
                  <li key={tb.id}>
                    <button type="button" onClick={() => setSelected(tb.id)} aria-pressed={selected === tb.id}
                      className={`flex min-h-28 w-full flex-col items-start gap-1 rounded-2xl border-2 p-3 text-start ${TILE[st]} ${selected === tb.id ? "outline outline-3 outline-offset-2 outline-bo-ink" : ""}`}>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="font-bo-heading text-3xl font-bold">{tb.name}</span>
                        <span className="rounded-full bg-bo-card/80 px-2 py-0.5 text-xs font-bold">{tt.states[st]}</span>
                      </span>
                      {bill ? (
                        <>
                          <span className="text-lg font-bold tabular-nums">{formatPrice(bill.total)}</span>
                          <span className="text-xs" suppressHydrationWarning>{fill(tt.tileInfo, { rounds: plural(live.length, tt.rounds), min: minutes(bill.openedAt, now) })}</span>
                        </>
                      ) : (
                        <span className="text-xs">{tb.seats ? plural(tb.seats, tt.seats) : ""}{tb.zone ? ` · ${tb.zone}` : ""}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <ClosedToday board={board} pending={pending} act={act} />
            <BlockedList board={board} pending={pending} act={act} />
          </div>
          {sel && (
            <aside className="w-full shrink-0 rounded-2xl border border-bo-border bg-bo-card p-4 lg:sticky lg:top-4 lg:w-[380px]" aria-label={fill(tt.tableN, { name: sel.name })}>
              <Panel key={sel.id} table={sel} bill={billOf(sel.id)} board={board} picker={picker} now={now} pending={pending} act={act} onClose={() => setSelected(null)} />
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<BoardResult>, after?: () => void) => Promise<boolean>;

/** A small "why?" form (reasons are kept in the bill's history). */
function ReasonForm({ label, submit, busy, onSubmit, onCancel, required = true }: { label: string; submit: string; busy: boolean; onSubmit: (r: string) => void; onCancel: () => void; required?: boolean }) {
  const [r, setR] = useState("");
  return (
    <form className="flex flex-col gap-2 rounded-xl border border-bo-border bg-bo-page p-3" onSubmit={(e) => { e.preventDefault(); if (!required || r.trim()) onSubmit(r.trim()); }}>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {label}
        <input className={input} value={r} maxLength={300} onChange={(e) => setR(e.target.value)} autoFocus required={required} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnMain} disabled={busy || (required && !r.trim())}>{submit}</button>
        <button type="button" className={btn} onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </form>
  );
}

type Mode =
  | null
  | { k: "add"; orderId: string | null }
  | { k: "edit"; line: BoardLine }
  | { k: "cancelLine"; line: BoardLine }
  | { k: "price"; line: BoardLine }
  | { k: "moveRound"; round: BoardRound }
  | { k: "moveBill" }
  | { k: "reject"; round: BoardRound }
  | { k: "block"; round: BoardRound }
  | { k: "close" }
  | { k: "history"; rows: BoardHistory[] | null };

function Panel({ table, bill, board, picker, now, pending, act, onClose }: { table: BoardTable; bill: BoardBill | undefined; board: TablesBoard; picker: Picker; now: number; pending: boolean; act: Act; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>(null);
  const [paid, setPaid] = useState<"cash" | "card" | "whish" | null>(null);
  const done = () => setMode(null);
  const st = tableState(table, bill);
  const waiting = bill?.rounds.filter(held) ?? [];
  const rounds = bill?.rounds.filter((r) => !held(r)) ?? [];
  const productOf = (id: string | null) => picker.products.find((p) => p.id === id);

  const lineRow = (l: BoardLine, editable: boolean) => (
    <li key={l.id} className="flex flex-col gap-1 border-t border-bo-border py-2 first:border-t-0">
      <div className="flex items-start justify-between gap-2 text-sm">
        <div className="min-w-0">
          <p className="font-semibold">{l.quantity} × {l.name}{l.option ? <span className="font-normal text-bo-muted"> · {l.option}</span> : null}</p>
          {[...l.deal.map((d) => `${d.step}: ${d.item}`), ...l.addons.map((a) => a.name), ...l.removals.map((x) => fill(t.dish.without, { name: x })), ...(l.note ? [fill(t.dish.noteLine, { note: l.note })] : [])].map((x, i) => (
            <p key={i} className="text-xs text-bo-muted">{x}</p>
          ))}
        </div>
        <span className="shrink-0 tabular-nums">{formatPrice(l.unitPrice * l.quantity)}</span>
      </div>
      {editable && (
        <div className="flex flex-wrap gap-1">
          <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "edit", line: l })}>{tt.edit}</button>
          <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "cancelLine", line: l })}>{tt.cancelLine}</button>
          {board.owner && <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "price", line: l })}>{tt.price}</button>}
        </div>
      )}
      {mode?.k === "edit" && mode.line.id === l.id && (() => {
        const p = productOf(l.productId);
        if (!p) return <p className="text-sm text-bo-muted">{tt.noProduct}</p>;
        const start = picksFromLine(l, p, picker);
        return (
          <PicksForm product={p} picker={picker} start={start} lockOption submitLabel={tt.save} busy={pending}
            onCancel={done}
            onSubmit={(x: Picks) => {
              const same = JSON.stringify({ ...start, quantity: 0 }) === JSON.stringify({ ...x, quantity: 0 });
              void act(() => editLineAction(l.id, x.quantity, same ? null : itemOf(p.id, x).choices, ""), done);
            }} />
        );
      })()}
      {mode?.k === "cancelLine" && mode.line.id === l.id && (
        <ReasonForm label={tt.cancelWhy} submit={tt.cancelLine} busy={pending} onCancel={done} onSubmit={(why) => void act(() => cancelLineAction(l.id, why), done)} />
      )}
      {mode?.k === "price" && mode.line.id === l.id && <PriceForm line={l} busy={pending} onCancel={done} onSubmit={(price, why) => void act(() => priceLineAction(l.id, price, why), done)} />}
    </li>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-bo-heading text-2xl font-bold">{fill(tt.tableN, { name: table.name })}</h2>
          <p className="text-sm text-bo-muted">
            {tt.states[st]}
            {bill ? ` · ${fill(tt.check, { n: bill.checkNumber })} · ${fill(tt.openedAt, { time: clock.format(Date.parse(bill.openedAt)), min: minutes(bill.openedAt, now) })}` : ""}
          </p>
        </div>
        <button type="button" className={btn} onClick={onClose} aria-label={tt.closePanel}>×</button>
      </div>

      {table.waiterCalled && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-status-pending-bg p-3 text-status-pending-fg">
          <p className="font-semibold">{tt.waiterCalled}</p>
          <button type="button" className={btn} disabled={pending} onClick={() => void act(() => clearCallAction(table.id, "waiter"))}>{tt.done}</button>
        </div>
      )}
      {bill?.billAsked && (
        <div className="flex flex-col gap-2 rounded-xl bg-status-refused-bg p-3 text-status-refused-fg">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">{tt.billAsked}</p>
            <button type="button" className={btn} disabled={pending} onClick={() => void act(() => clearCallAction(table.id, "bill"))}>{tt.done}</button>
          </div>
          {bill.receiptPhone && (
            <a className={btn} target="_blank" rel="noopener noreferrer" href={waLink(bill.receiptPhone, billText(bill, table.name))}>
              {fill(tt.sendWhatsapp, { phone: bill.receiptPhone })}
            </a>
          )}
        </div>
      )}

      {waiting.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded-xl border-2 border-bo-attention bg-bo-attention-bg p-3 text-bo-attention-text">
          <p className="font-semibold">{fill(tt.needsOk, { n: r.round, time: clock.format(Date.parse(r.at)) })}{r.guest ? ` · ${r.guest}` : ""}{r.phone ? ` · ${r.phone}` : ""}</p>
          <p className="text-xs">{fill(tt.expiresIn, { n: Math.max(0, board.holdMinutes - minutes(r.at, now)) })}</p>
          <ul className="rounded-lg bg-bo-card px-2 text-bo-ink">{r.lines.map((l) => lineRow(l, false))}</ul>
          {r.notes && <p className="text-sm">{fill(t.backoffice.restaurant.kitchen.notes, { text: r.notes })}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnMain} disabled={pending} onClick={() => void act(() => confirmRoundAction(r.id))}>{tt.confirm}</button>
            <button type="button" className={btn} disabled={pending} onClick={() => setMode({ k: "reject", round: r })}>{tt.reject}</button>
            {r.fromPhone && <button type="button" className={btn} disabled={pending} onClick={() => setMode({ k: "block", round: r })}>{tt.block}</button>}
          </div>
          {mode?.k === "reject" && mode.round.id === r.id && (
            <ReasonForm label={tt.rejectWhy} submit={tt.reject} busy={pending} required={false} onCancel={done} onSubmit={(why) => void act(() => rejectRoundAction(r.id, why), done)} />
          )}
          {mode?.k === "block" && mode.round.id === r.id && (
            <ReasonForm label={tt.blockWhy} submit={tt.block} busy={pending} onCancel={done} onSubmit={(why) => void act(() => blockPhoneAction(r.id, why), done)} />
          )}
        </div>
      ))}

      {rounds.map((r) => {
        const live = r.status !== "cancelled" && r.status !== "refused";
        return (
          <section key={r.id} className={`flex flex-col gap-1 rounded-xl border border-bo-border p-3 ${live ? "" : "opacity-60"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">{fill(tt.round, { n: r.round, time: clock.format(Date.parse(r.at)) })}{r.guest ? ` · ${r.guest}` : ""}</p>
              <span className="rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">{live ? tt.kitchen[r.kitchen ?? "done"] : tt.cancelled}</span>
            </div>
            {r.changed && live && <p className="text-xs font-bold text-bo-attention-text">{tt.changed}</p>}
            {!live && r.cancelReason && <p className="text-xs text-bo-muted">{r.cancelReason}</p>}
            <ul>{r.lines.map((l) => lineRow(l, live && bill?.status === "open"))}</ul>
            {r.notes && <p className="text-sm text-bo-muted">{fill(t.backoffice.restaurant.kitchen.notes, { text: r.notes })}</p>}
            {live && (
              <div className="flex flex-wrap gap-1">
                <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "add", orderId: r.id })}>{tt.addToRound}</button>
                <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "moveRound", round: r })}>{tt.moveRound}</button>
                {r.fromPhone && <button type="button" className={`${btn} min-h-9 px-3 text-xs`} onClick={() => setMode({ k: "block", round: r })}>{tt.block}</button>}
                {r.changed && <PrintButton href={`/dashboard/kitchen/ticket/${r.id}`} className={`${btn} min-h-9 px-3 text-xs`} label={<>{tt.reprint}</>} />}
                {/* Kitchen screen off: the round's own Preparing → Ready; Served once it's at the table. */}
                {roundMoves(r, board.kitchenOn).map((m) => (
                  <button key={m} type="button" disabled={pending} className={`${m === "served" ? btnMain : btn} min-h-9 px-3 text-xs`} onClick={() => void act(() => roundStageAction(r.id, m))}>
                    {tt.stage[m]}
                  </button>
                ))}
                {!board.kitchenOn && r.stage === "confirmed" && (
                  <PrintButton href={`/dashboard/kitchen/ticket/${r.id}`} className={`${btn} min-h-9 px-3 text-xs`} label={<>{tt.printTicket}</>} />
                )}
              </div>
            )}
            {mode?.k === "add" && mode.orderId === r.id && (
              <ItemPicker picker={picker} busy={pending} onCancel={done} onAdd={(p, x) => void act(() => addItemsAction(table.id, r.id, [itemOf(p.id, x)]), done)} />
            )}
            {mode?.k === "moveRound" && mode.round.id === r.id && (
              <MovePicker board={board} from={table.id} busy={pending} onCancel={done} onPick={(to) => void act(() => moveRoundAction(r.id, to), done)} />
            )}
            {mode?.k === "block" && mode.round.id === r.id && (
              <ReasonForm label={tt.blockWhy} submit={tt.block} busy={pending} onCancel={done} onSubmit={(why) => void act(() => blockPhoneAction(r.id, why), done)} />
            )}
          </section>
        );
      })}

      {bill && bill.status === "open" && <BillLoyaltyBox billId={bill.id} busy={pending} act={act} />}

      {bill && (
        <section className="flex flex-col gap-1 rounded-xl bg-bo-page p-3 text-sm">
          <p className="flex justify-between"><span>{tt.subtotal}</span><span className="tabular-nums">{formatPrice(bill.subtotal)}</span></p>
          {bill.service > 0 && <p className="flex justify-between"><span>{fill(tt.service, { pct: bill.servicePct })}</span><span className="tabular-nums">{formatPrice(bill.service)}</span></p>}
          {bill.tvaRate !== null && bill.tva > 0 && <p className="flex justify-between"><span>{tvaLabel(bill.tvaRate, bill.tvaIncluded)}</span><span className="tabular-nums">{tvaValue(bill.tva, bill.tvaIncluded)}</span></p>}
          <p className="flex justify-between border-t border-bo-border pt-1 text-base font-bold"><span>{tt.total}</span><span className="tabular-nums">{formatPrice(bill.total)}</span></p>
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setMode({ k: "add", orderId: null })}>{tt.addItem}</button>
        {bill && <button type="button" className={btn} onClick={() => setMode({ k: "moveBill" })}>{tt.moveTable}</button>}
        {bill && <PrintButton href={`/dashboard/tables/check/${bill.id}`} className={btn} label={<>{tt.printCheck}</>} />}
        {bill && <button type="button" className={btn} onClick={async () => { setMode({ k: "history", rows: null }); setMode({ k: "history", rows: await billHistoryAction(bill.id) }); }}>{tt.history}</button>}
      </div>
      {mode?.k === "add" && mode.orderId === null && (
        <ItemPicker picker={picker} busy={pending} onCancel={done} onAdd={(p, x) => void act(() => addItemsAction(table.id, null, [itemOf(p.id, x)]), done)} />
      )}
      {mode?.k === "moveBill" && bill && (
        <MovePicker board={board} from={table.id} busy={pending} whole onCancel={done} onPick={(to) => void act(() => moveBillAction(bill.id, to), done)} />
      )}
      {mode?.k === "history" && (
        <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto rounded-xl border border-bo-border p-3 text-sm">
          {mode.rows === null ? <li className="text-bo-muted">{t.common.loading}</li> : mode.rows.length === 0 ? <li className="text-bo-muted">{tt.noHistory}</li> : mode.rows.map((h, i) => (
            <li key={i} className="flex flex-col">
              <span className="font-semibold">{h.action}</span>
              <span className="text-xs text-bo-muted">{clock.format(Date.parse(h.at))} · {h.who}</span>
              {(h.before || h.after) && <span className="text-xs">{h.before ?? "—"} → {h.after ?? "—"}</span>}
              {h.reason && <span className="text-xs italic">{fill(tt.reason, { text: h.reason })}</span>}
            </li>
          ))}
        </ul>
      )}

      {bill && (
        mode?.k === "close" ? (
          <div className="flex flex-col gap-2 rounded-xl border-2 border-status-refused-fg/40 p-3">
            <p className="font-semibold">{fill(tt.closeTotal, { total: formatPrice(bill.total) })}</p>
            <div role="radiogroup" aria-label={tt.paidWith} className="grid grid-cols-3 gap-2">
              {(["cash", "card", "whish"] as const).map((m) => (
                <button key={m} type="button" role="radio" aria-checked={paid === m} onClick={() => setPaid(m)}
                  className={`min-h-11 rounded-xl border text-sm font-semibold ${paid === m ? "border-bo-ink bg-bo-ink text-white" : "border-bo-border bg-bo-card"}`}>
                  {tt.paid[m]}
                </button>
              ))}
            </div>
            <button type="button" disabled={!paid || pending} onClick={() => paid && void act(() => closeBillAction(bill.id, paid), () => { setMode(null); setPaid(null); })}
              className="min-h-12 rounded-xl bg-status-paid-fg px-4 font-bold text-white disabled:opacity-50">
              {tt.confirmClose}
            </button>
            <button type="button" className={btn} onClick={done}>{t.common.cancel}</button>
          </div>
        ) : (
          <button type="button" onClick={() => setMode({ k: "close" })} disabled={waiting.length > 0}
            className="min-h-12 rounded-xl bg-status-refused-fg px-4 font-bold text-white disabled:opacity-50">
            {tt.closeBill}
          </button>
        )
      )}
      {bill && waiting.length > 0 && <p className="text-xs text-bo-muted">{tt.closeWaiting}</p>}
    </div>
  );
}

function PriceForm({ line, busy, onSubmit, onCancel }: { line: BoardLine; busy: boolean; onSubmit: (price: number, why: string) => void; onCancel: () => void }) {
  const [price, setPrice] = useState(String(line.unitPrice));
  const [why, setWhy] = useState("");
  const n = Number(price.replace(",", "."));
  return (
    <form className="flex flex-col gap-2 rounded-xl border border-bo-border bg-bo-page p-3" onSubmit={(e) => { e.preventDefault(); if (Number.isFinite(n) && why.trim()) onSubmit(n, why.trim()); }}>
      <label className="flex flex-col gap-1 text-sm font-semibold">{tt.unitPrice}<input className={input} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm font-semibold">{tt.priceWhy}<input className={input} value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} required /></label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnMain} disabled={busy || !why.trim() || !Number.isFinite(n) || n < 0}>{tt.save}</button>
        <button type="button" className={btn} onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </form>
  );
}

/** Another table: free (opens a bill there) or with an open bill (joins / merges; its service % stays). */
function MovePicker({ board, from, busy, whole = false, onPick, onCancel }: { board: TablesBoard; from: string; busy: boolean; whole?: boolean; onPick: (tableId: string) => void; onCancel: () => void }) {
  const [to, setTo] = useState<string | null>(null);
  const target = board.tables.find((x) => x.id === to);
  const tBill = to ? board.bills.find((b) => b.tableId === to) : undefined;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-bo-border bg-bo-page p-3">
      <p className="text-sm font-semibold">{whole ? tt.moveBillTo : tt.moveRoundTo}</p>
      <div className="flex flex-wrap gap-2">
        {board.tables.filter((x) => x.id !== from && x.visible).map((x) => {
          const has = board.bills.some((b) => b.tableId === x.id);
          return (
            <button key={x.id} type="button" aria-pressed={to === x.id} onClick={() => setTo(x.id)}
              className={`min-h-11 rounded-xl border px-3 text-sm font-semibold ${to === x.id ? "border-bo-ink bg-bo-ink text-white" : has ? "border-status-paid-fg/40 bg-status-paid-bg" : "border-bo-border bg-bo-card"}`}>
              {x.name}{has ? " •" : ""}
            </button>
          );
        })}
      </div>
      {target && (
        <p className="text-sm">
          {tBill
            ? fill(whole ? tt.mergeNote : tt.joinNote, { name: target.name, pct: tBill.servicePct })
            : fill(tt.freeNote, { name: target.name })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnMain} disabled={!to || busy} onClick={() => to && onPick(to)}>{tt.confirmMove}</button>
        <button type="button" className={btn} onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </div>
  );
}

function ClosedToday({ board, pending, act }: { board: TablesBoard; pending: boolean; act: Act }) {
  const [reopening, setReopening] = useState<string | null>(null);
  if (board.closedToday.length === 0) return null;
  const name = (id: string) => board.tables.find((x) => x.id === id)?.name ?? "";
  return (
    <details className="rounded-2xl border border-bo-border bg-bo-card p-4">
      <summary className="min-h-11 cursor-pointer content-center font-semibold">{fill(tt.closedToday, { n: board.closedToday.length })}</summary>
      <ul className="mt-2 flex flex-col gap-2">
        {board.closedToday.map((b) => (
          <li key={b.id} className="flex flex-col gap-2 border-t border-bo-border pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{fill(tt.closedRow, { name: name(b.tableId), n: b.checkNumber, time: b.closedAt ? clock.format(Date.parse(b.closedAt)) : "", paid: b.paidWith ? tt.paid[b.paidWith] : "" })}</span>
              <span className="font-bold tabular-nums">{formatPrice(b.total)}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <PrintButton href={`/dashboard/tables/check/${b.id}`} className={btn} label={<>{tt.printCheck}</>} />
              {board.owner && <button type="button" className={btn} onClick={() => setReopening(b.id)}>{tt.reopen}</button>}
            </div>
            {reopening === b.id && (
              <ReasonForm label={tt.reopenWhy} submit={tt.reopen} busy={pending} onCancel={() => setReopening(null)} onSubmit={(why) => void act(() => reopenBillAction(b.id, why), () => setReopening(null))} />
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function BlockedList({ board, pending, act }: { board: TablesBoard; pending: boolean; act: Act }) {
  if (board.blocked.length === 0) return null;
  return (
    <details className="rounded-2xl border border-bo-border bg-bo-card p-4">
      <summary className="min-h-11 cursor-pointer content-center font-semibold">{fill(tt.blockedTitle, { n: board.blocked.length })}</summary>
      <ul className="mt-2 flex flex-col gap-2 text-sm">
        {board.blocked.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-bo-border pt-2">
            <span>{fill(tt.blockedRow, { reason: b.reason, when: clock.format(Date.parse(b.at)), order: b.order ?? "—", table: b.table ?? "—" })}</span>
            {board.owner ? (
              <button type="button" className={btn} disabled={pending} onClick={() => void act(() => unblockPhoneAction(b.id))}>{tt.unblock}</button>
            ) : (
              <span className="text-xs text-bo-muted">{tt.ownersUnblock}</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function QrTab({ qrs, owner, pending, onNewCode }: { qrs: QrCard[]; owner: boolean; pending: boolean; onNewCode: (id: string) => void }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  async function copy(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
    } catch {
      /* no clipboard (http on another device): Open link still works */
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <PrintButton href="/dashboard/tables/qr" className={btnMain} label={<>{tt.printAll}</>} />
        <p className="text-sm text-bo-muted">{tt.qrNote}</p>
      </div>
      {qrs.length === 0 ? (
        <p className="rounded-xl border border-bo-border bg-bo-card p-5 text-bo-muted">{tt.noTables}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {qrs.map((q) => (
            <li key={q.id} className={`flex flex-col items-center gap-2 rounded-2xl border border-bo-border bg-bo-card p-3 ${q.visible ? "" : "opacity-60"}`}>
              <p className="font-bo-heading text-xl font-bold">{fill(tt.tableN, { name: q.name })}</p>
              {/* The SVG is made on our server by the qrcode package from the table's link. */}
              <div className="w-full max-w-[180px] [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: q.svg }} role="img" aria-label={fill(tt.qrAlt, { name: q.name })} />
              {q.zone && <p className="text-xs text-bo-muted">{q.zone}</p>}
              {/* The same link the QR code holds: open it on this computer to test like a customer. */}
              <div className="flex flex-wrap justify-center gap-1">
                <a href={q.url} target="_blank" rel="noopener" className={btn}>{tt.openLink}</a>
                <button type="button" className={btn} onClick={() => copy(q.id, q.url)} aria-live="polite">
                  {copied === q.id ? tt.copied : tt.copyLink}
                </button>
              </div>
              {owner && (asking === q.id ? (
                <div className="flex flex-col gap-1 text-center text-xs">
                  <p>{tt.newCodeWarn}</p>
                  <div className="flex gap-1">
                    <button type="button" className={btnMain} disabled={pending} onClick={() => { setAsking(null); onNewCode(q.id); }}>{tt.newCode}</button>
                    <button type="button" className={btn} onClick={() => setAsking(null)}>{t.common.cancel}</button>
                  </div>
                </div>
              ) : (
                <button type="button" className={btn} onClick={() => setAsking(q.id)}>{tt.newCode}</button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The bill as a WhatsApp message (when the customer left a phone for it). */
function billText(b: BoardBill, table: string): string {
  const lines = [fill(tt.wa.title, { table, n: b.checkNumber })];
  for (const r of liveBillRounds(b)) {
    lines.push(fill(tt.wa.round, { n: r.round }));
    for (const l of r.lines) lines.push(`• ${l.quantity} × ${l.name}${l.option ? ` (${l.option})` : ""} — ${formatPrice(l.unitPrice * l.quantity)}`);
  }
  if (b.service > 0) lines.push(`${fill(tt.service, { pct: b.servicePct })}: ${formatPrice(b.service)}`);
  if (b.tvaRate !== null && b.tva > 0) lines.push(`${tvaLabel(b.tvaRate, b.tvaIncluded)} ${tvaValue(b.tva, b.tvaIncluded)}`);
  lines.push(`${tt.total}: ${formatPrice(b.total)}`);
  return lines.join("\n");
}
