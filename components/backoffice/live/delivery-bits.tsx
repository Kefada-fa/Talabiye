"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import type { LiveCard } from "@/lib/orders/live";
import type { CashOrder, Partner } from "@/lib/orders/delivery";
import type { HandoverResult } from "@/app/dashboard/live/actions";
import { restockDefault, RETURN_REASONS, returnOutcome, type ReturnReason } from "@/lib/orders/returns";

/* Step 11 B1 on the Live board: hand-over dialog, cash with companies, tracking. */
const D = t.backoffice.live.delivery;
const L = t.backoffice.live;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold hover:bg-bo-page disabled:opacity-60";
const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-3 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60";
const input = "min-h-11 w-full rounded-xl border border-bo-border bg-white px-3";
const day = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", timeZone: "Asia/Beirut" });

export type HandKind = "company" | "driver";

/** A dialog that closes on Escape / the dim background and starts focused. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, button, a")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" aria-label={D.close} onClick={onClose} className="absolute inset-0 bg-black/30" />
      <div ref={ref} className="absolute inset-x-0 bottom-0 flex max-h-[88vh] flex-col gap-3 overflow-y-auto rounded-t-3xl bg-bo-card p-4 shadow-xl sm:inset-auto sm:start-1/2 sm:top-1/2 sm:w-[480px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl rtl:sm:translate-x-1/2">
        <h2 id={titleId} className="font-bo-heading text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * Hand orders to a delivery company (with tracking numbers) or send them out
 * with a driver. After saving: print the sheet, download the CSV, tell customers.
 */
export function HandoverDialog({
  orders, kind, partners, onSubmit, onTell, onClose,
}: {
  orders: LiveCard[];
  kind: HandKind;
  /** The shop's ACTIVE companies or drivers. */
  partners: Partner[];
  onSubmit: (partnerId: string | null, tracking: Record<string, string>) => Promise<HandoverResult>;
  onTell: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [partner, setPartner] = useState<string | null>(partners.length === 1 ? partners[0].id : null);
  const [tracking, setTracking] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; number: number } | null>(null);
  const ids = useMemo(() => orders.map((o) => o.id), [orders]);
  const groupName = useId();

  if (done) {
    return (
      <Sheet title={D.handTitle[kind]} onClose={onClose}>
        <p role="status" className="rounded-xl bg-status-paid-bg p-3 font-semibold text-status-paid-fg">{fill(D.saved, { n: done.number })}</p>
        <div className="flex flex-wrap gap-2">
          <a href={`/dashboard/live/handover/${done.id}`} target="_blank" rel="noopener" className={btnMain}>{kind === "company" ? D.printPickup : D.printRun}</a>
          <a href={`/dashboard/live/handover/${done.id}/csv`} className={btn}>{D.csv}</a>
          <button type="button" className={btn} onClick={() => onTell(ids)}>{D.tellNext}</button>
        </div>
        <button type="button" onClick={onClose} className={`${btn} w-full`}>{D.close}</button>
      </Sheet>
    );
  }

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await onSubmit(partner, tracking);
      if (r.ok) setDone(r.handover);
      else setError(r.error);
    } catch {
      setError(L.errors.generic);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={D.handTitle[kind]} onClose={onClose}>
      <p className="text-sm text-bo-muted">{plural(orders.length, D.handIntro)}: {orders.map((o) => o.number).join(", ")}</p>
      {partners.length === 0 ? (
        <p className="rounded-xl bg-bo-page p-3 text-sm">
          {D.noneYet[kind]}{" "}
          <Link href="/dashboard/settings/delivery" className="font-semibold text-bo-accent underline underline-offset-4">{D.addInSettings}</Link>
        </p>
      ) : (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-semibold">{D.who[kind]}</legend>
          {partners.map((p) => (
            <label key={p.id} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 ${partner === p.id ? "border-bo-ink bg-bo-page" : "border-bo-border"}`}>
              <input type="radio" name={groupName} checked={partner === p.id} onChange={() => setPartner(p.id)} className="h-5 w-5 accent-bo-accent" />
              <span className="font-semibold">{p.name}</span>
              {p.phone && <span className="ms-auto text-xs text-bo-muted" dir="ltr">{p.phone}</span>}
            </label>
          ))}
        </fieldset>
      )}
      {kind === "company" && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">{D.tracking}</p>
          {orders.map((o) => (
            <label key={o.id} className="grid grid-cols-[5.5rem_1fr] items-center gap-2 text-sm">
              <span className="font-semibold">{o.number}</span>
              <input
                className={input}
                value={tracking[o.id] ?? o.tracking ?? ""}
                maxLength={40}
                dir="ltr"
                aria-label={fill(D.trackingFor, { number: o.number })}
                onChange={(e) => setTracking((x) => ({ ...x, [o.id]: e.target.value }))}
              />
            </label>
          ))}
        </div>
      )}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy || (partners.length > 0 && !partner)} onClick={() => void submit()} className={`${btnMain} flex-1`}>
          {D.confirm[kind]}
        </button>
        <button type="button" onClick={onClose} className={btn}>{D.cancel}</button>
      </div>
    </Sheet>
  );
}

/** "$X still with delivery companies — Collect" above the board. */
export function CashBanner({ cash, onOpen }: { cash: CashOrder[]; onOpen: () => void }) {
  if (cash.length === 0) return null;
  const total = cash.reduce((a, o) => a + Math.round(o.toCollect * 100), 0) / 100;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-bo-card border border-bo-border bg-bo-attention-bg px-3 py-2 text-bo-attention-text">
      <p className="me-auto font-semibold">
        {fill(D.cashBanner, { amount: formatPrice(total) })} <span className="text-sm font-normal">· {plural(cash.length, L.card.count)}</span>
      </p>
      <button type="button" onClick={onOpen} className={btnMain}>{D.cashOpen}</button>
    </div>
  );
}

/** Tick what the company handed back, check the total, Mark paid (+ note). */
export function CashSheet({
  cash, busy, onMarkPaid, onClose,
}: {
  cash: CashOrder[];
  busy: boolean;
  onMarkPaid: (ids: string[], note: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [done, setDone] = useState<number | null>(null);
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; orders: CashOrder[] }>();
    for (const o of cash) {
      const k = o.companyId ?? "";
      if (!m.has(k)) m.set(k, { name: o.company ?? D.cashNoCompany, orders: [] });
      m.get(k)!.orders.push(o);
    }
    return [...m.entries()];
  }, [cash]);
  const picked = cash.filter((o) => ticked.has(o.id));
  const total = picked.reduce((a, o) => a + Math.round(o.toCollect * 100), 0) / 100;
  const flip = (ids: string[], on: boolean) =>
    setTicked((s) => {
      const n = new Set(s);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });

  return (
    <Sheet title={D.cashTitle} onClose={onClose}>
      <p className="text-sm text-bo-muted">{D.cashIntro}</p>
      {done !== null && <p role="status" className="rounded-xl bg-status-paid-bg p-3 font-semibold text-status-paid-fg">{plural(done, D.markedPaid)}</p>}
      {cash.length === 0 ? (
        <p className="text-bo-muted">{D.cashNone}</p>
      ) : (
        groups.map(([k, g]) => {
          const all = g.orders.every((o) => ticked.has(o.id));
          const sum = g.orders.reduce((a, o) => a + Math.round(o.toCollect * 100), 0) / 100;
          return (
            <section key={k} className="flex flex-col gap-1.5 rounded-xl border border-bo-border p-2">
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input type="checkbox" checked={all} onChange={() => flip(g.orders.map((o) => o.id), !all)} className="h-5 w-5 accent-bo-accent"
                  aria-label={fill(D.selectGroup, { name: g.name })} />
                <span className="me-auto">{g.name}</span>
                <span className="tabular-nums">{formatPrice(sum)}</span>
              </label>
              <ul className="flex flex-col gap-1">
                {g.orders.map((o) => (
                  <li key={o.id}>
                    <label className="flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm hover:bg-bo-page">
                      <input type="checkbox" checked={ticked.has(o.id)} onChange={(e) => flip([o.id], e.target.checked)} className="h-5 w-5 accent-bo-accent" />
                      <span className="min-w-0 flex-1 truncate">
                        <strong>{o.number}</strong>{o.name ? ` · ${o.name}` : ""}{o.tracking ? ` · ${fill(D.trackingShort, { code: o.tracking })}` : ""}
                        <span className="block text-xs text-bo-muted">{fill(D.cashSince, { day: day.format(Date.parse(o.deliveredAt)) })}</span>
                      </span>
                      <span className="tabular-nums">{formatPrice(o.toCollect)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
      {cash.length > 0 && (
        <>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {D.cashNote}
            <input className={`${input} font-normal`} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </label>
          <p className="rounded-xl bg-bo-attention-bg px-3 py-2 text-bo-attention-text" role="status">
            <span className="font-semibold">{D.cashTotal}</span>{" "}
            <span className="font-bo-heading text-lg font-bold tabular-nums">{formatPrice(total)}</span>
          </p>
          <button
            type="button"
            disabled={busy || picked.length === 0}
            className={btnMain}
            onClick={() =>
              void onMarkPaid(picked.map((o) => o.id), note).then((ok) => {
                if (!ok) return;
                setDone(picked.length);
                setTicked(new Set());
                setNote("");
              })
            }
          >
            {picked.length ? plural(picked.length, D.markPaidN) : D.markPaid}
          </button>
        </>
      )}
      <button type="button" onClick={onClose} className={`${btn} w-full`}>{D.close}</button>
    </Sheet>
  );
}

/** Panel: who has the order, the tracking number (editable), the hand-over sheet. */
export function DeliveryBox({
  d, busy, onSaveTracking,
}: {
  d: { method: string; stage: string | null; partner: string | null; tracking: string | null; handover: { id: string; number: number } | null; company: boolean };
  busy: boolean;
  onSaveTracking: (v: string) => Promise<boolean>;
}) {
  const [v, setV] = useState(d.tracking ?? "");
  const [saved, setSaved] = useState(false);
  const fieldId = useId();
  if (d.method !== "delivery" || (!d.partner && !d.handover && !["in_transit", "delivered"].includes(d.stage ?? ""))) return null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
      {d.partner && <p className="font-semibold">{fill(d.company ? D.withCompany : D.withDriver, { name: d.partner })}</p>}
      {d.handover && (
        <p className="flex flex-wrap gap-x-4 text-sm">
          <a href={`/dashboard/live/handover/${d.handover.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-semibold text-bo-accent underline underline-offset-4">
            {fill(D.batch, { n: d.handover.number })}
          </a>
        </p>
      )}
      {d.company && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void onSaveTracking(v).then((ok) => setSaved(ok));
          }}
        >
          <label htmlFor={fieldId} className="flex flex-1 flex-col gap-1 text-sm font-semibold">
            {D.editTracking}
            <input id={fieldId} className={`${input} font-normal`} value={v} maxLength={40} dir="ltr" onChange={(e) => { setV(e.target.value); setSaved(false); }} />
          </label>
          <button type="submit" disabled={busy || v.trim() === (d.tracking ?? "")} className={btn}>{D.saveTracking}</button>
          {saved && <span role="status" className="w-full text-sm font-semibold text-status-paid-fg">{D.trackingSaved}</span>}
        </form>
      )}
    </section>
  );
}

/** Panel: one delivered order whose cash is with the company → Mark paid (+ note). */
export function CashBox({ busy, onMarkPaid }: { busy: boolean; onMarkPaid: (note: string) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {D.cashNote}
        <input className={`${input} font-normal`} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="button" disabled={busy} className={btnMain} onClick={() => void onMarkPaid(note)}>{D.markPaid}</button>
    </div>
  );
}

const R = t.backoffice.live.returns;

/**
 * Panel: "Returned / failed…" → why, put back in stock (ticked, except
 * damaged), a note, and what happens to the money — then Mark returned.
 */
export function ReturnForm({
  o, busy, onSubmit,
}: {
  o: { status: string; total: number; deposit: { status: string; amount: number } };
  busy: boolean;
  onSubmit: (reason: ReturnReason, restock: boolean, note: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReturnReason | null>(null);
  const [restock, setRestock] = useState(true);
  const [touched, setTouched] = useState(false);
  const [note, setNote] = useState("");
  const group = useId();
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className={`${btn} text-status-refused-fg`}>{R.open}</button>;
  }
  const out = reason ? returnOutcome(o, reason) : null;
  const needNote = reason === "other" && !note.trim();
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-bo-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason && !needNote) void onSubmit(reason, restock, note).then((ok) => ok && setOpen(false));
      }}
    >
      <h3 className="font-bo-heading font-semibold">{R.title}</h3>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm font-semibold">{R.why}</legend>
        {RETURN_REASONS.map((r) => (
          <label key={r} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 ${reason === r ? "border-bo-ink bg-bo-page" : "border-bo-border"}`}>
            <input
              type="radio"
              name={group}
              checked={reason === r}
              onChange={() => {
                setReason(r);
                if (!touched) setRestock(restockDefault(r));
              }}
              className="h-5 w-5 accent-bo-accent"
            />
            <span className="font-semibold">{R.reasons[r]}</span>
          </label>
        ))}
        <p className="text-xs text-bo-muted">{R.refusalNote}</p>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {R.note}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} required={reason === "other"} className="rounded-xl border border-bo-border p-2 font-normal" />
      </label>
      <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">
        <input type="checkbox" checked={restock} onChange={(e) => { setRestock(e.target.checked); setTouched(true); }} className="h-5 w-5 accent-bo-accent" />
        {R.restock}
      </label>
      {reason === "damaged" && !restock && <p className="-mt-2 text-xs text-bo-muted">{R.restockDamaged}</p>}
      {out && (
        <ul className="flex flex-col gap-1 rounded-xl bg-bo-page p-2 text-sm">
          {out.status === "paid" && out.refundOwed !== null && <li>{fill(R.willPaid, { amount: formatPrice(out.refundOwed) })}</li>}
          {out.status === "refused" && <li>{R.willRefused}</li>}
          {out.status === "cancelled" && <li>{R.willCancelled}</li>}
          {out.depositKept !== null && <li>{fill(R.willDeposit, { amount: formatPrice(out.depositKept) })}</li>}
        </ul>
      )}
      {needNote && <p className="text-sm text-bo-muted">{R.noteNeeded}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !reason || needNote} className={`${btnMain} bg-status-refused-fg`}>{R.go}</button>
        <button type="button" onClick={() => setOpen(false)} className={btn}>{R.keep}</button>
      </div>
    </form>
  );
}

/** "Returned · Refused at the door", "Refund owed $X", "Deposit kept $X" (cards, panel, invoice). */
export function ReturnChips({ o }: { o: { returned: { reason: ReturnReason } | null; refundOwed: number | null; depositKept: number | null } }) {
  if (!o.returned && o.refundOwed === null && o.depositKept === null) return null;
  return (
    <>
      {o.returned && <span className="rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{fill(R.chip, { reason: R.reasons[o.returned.reason] })}</span>}
      {o.refundOwed !== null && <span className="rounded-full bg-bo-attention px-2 py-0.5 text-xs font-bold text-bo-ink">{fill(R.refundOwed, { amount: formatPrice(o.refundOwed) })}</span>}
      {o.depositKept !== null && <span className="rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">{fill(R.depositKept, { amount: formatPrice(o.depositKept) })}</span>}
    </>
  );
}
