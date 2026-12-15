"use client";

import { owedAfterEdit } from "@/lib/orders/edit";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import type { LiveCard } from "@/lib/orders/live";
import type { Partner } from "@/lib/orders/delivery";
import { blockedOrders, type ReachList } from "@/lib/delivery/price-lists";
import { NO_COMPANY } from "@/lib/orders/balances";
import type { HandoverResult } from "@/app/dashboard/live/actions";
import { countsAsRefusal, restockDefault, RETURN_REASONS, returnOutcome, type ReturnReason } from "@/lib/orders/returns";
import { PrintButton } from "@/components/backoffice/print-sheet";

/* Step 11 B1/B3 on the Live board: hand-over dialog, balance banner, tracking + company fee, returns. */
const D = t.backoffice.live.delivery;
const L = t.backoffice.live;
const B = t.backoffice.live.balances;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold hover:bg-bo-page disabled:opacity-60";
const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-3 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60";
const input = "min-h-11 w-full rounded-xl border border-bo-border bg-white px-3";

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
  orders, kind, partners, reach = {}, onSubmit, onTell, onClose,
}: {
  orders: LiveCard[];
  kind: HandKind;
  /** The shop's ACTIVE companies or drivers. */
  partners: Partner[];
  /** Where each company delivers: a company never takes an order it doesn't deliver to. */
  reach?: Record<string, ReachList>;
  onSubmit: (partnerId: string | null, tracking: Record<string, string>, ids: string[]) => Promise<HandoverResult>;
  onTell: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [partner, setPartner] = useState<string | null>(partners.length === 1 ? partners[0].id : null);
  const [tracking, setTracking] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; number: number } | null>(null);
  const groupName = useId();
  // Per company: the chosen orders it doesn't deliver to (never for drivers).
  const blocked = useMemo(() => {
    const m = new Map<string, ReturnType<typeof blockedOrders>>();
    if (kind === "company") for (const p of partners) m.set(p.id, blockedOrders(reach[p.id] ?? null, orders));
    return m;
  }, [kind, partners, reach, orders]);
  const blockedNow = partner ? blocked.get(partner) ?? [] : [];
  const going = orders.filter((o) => !blockedNow.some((b) => b.id === o.id));
  const ids = going.map((o) => o.id);
  const places = (list: { where: string }[]) => [...new Set(list.map((b) => b.where).filter(Boolean))].join(", ");

  if (done) {
    return (
      <Sheet title={D.handTitle[kind]} onClose={onClose}>
        <p role="status" className="rounded-xl bg-status-paid-bg p-3 font-semibold text-status-paid-fg">{fill(D.saved, { n: done.number })}</p>
        <div className="flex flex-wrap gap-2">
          <PrintButton href={`/dashboard/live/handover/${done.id}`} className={btnMain} label={<>{kind === "company" ? D.printPickup : D.printRun}</>} />
          <a href={`/dashboard/live/handover/${done.id}/csv`} className={btn}>{D.csv}</a>
          <button type="button" className={btn} onClick={() => onTell(ids)}>{D.tellNext}</button>
        </div>
        <button type="button" onClick={onClose} className={`${btn} w-full`}>{D.close}</button>
      </Sheet>
    );
  }

  const submit = async () => {
    if (ids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await onSubmit(partner, Object.fromEntries(Object.entries(tracking).filter(([id]) => ids.includes(id))), ids);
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
          {partners.map((p) => {
            const no = blocked.get(p.id) ?? [];
            const none = no.length > 0 && no.length === orders.length; // it delivers to none of them
            return (
              <label key={p.id} className={`flex min-h-11 flex-wrap items-center gap-x-3 rounded-xl border px-3 py-1.5 ${none ? "cursor-not-allowed opacity-60" : "cursor-pointer"} ${partner === p.id ? "border-bo-ink bg-bo-page" : "border-bo-border"}`}>
                <input type="radio" name={groupName} disabled={none} checked={partner === p.id} onChange={() => setPartner(p.id)} className="h-5 w-5 accent-bo-accent" />
                <span className="font-semibold">{p.name}</span>
                {p.phone && <span className="ms-auto text-xs text-bo-muted" dir="ltr">{p.phone}</span>}
                {no.length > 0 && (
                  <span className="basis-full ps-8 text-xs font-semibold text-status-refused-fg">
                    {fill(D.noReach, { places: places(no) })}
                  </span>
                )}
              </label>
            );
          })}
        </fieldset>
      )}
      {blockedNow.length > 0 && going.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 rounded-xl bg-bo-attention-bg p-3 text-sm">
          <p className="font-semibold">
            {plural(blockedNow.length, D.blocked, { company: partners.find((p) => p.id === partner)?.name ?? "", list: blockedNow.map((b) => `${b.number} ${b.where}`.trim()).join(", ") })}
          </p>
          <p>{D.blockedHint}</p>
        </div>
      )}
      {kind === "company" && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">{D.tracking}</p>
          {going.map((o) => (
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
        <button type="button" disabled={busy || (partners.length > 0 && !partner) || ids.length === 0} onClick={() => void submit()} className={`${btnMain} flex-1`}>
          {blockedNow.length > 0 ? plural(going.length, D.handRest) : D.confirm[kind]}
        </button>
        <button type="button" onClick={onClose} className={btn}>{D.cancel}</button>
      </div>
    </Sheet>
  );
}

/** "$X due from delivery companies" above the board → Delivery balances. */
export function BalanceBanner({ balances }: { balances: { due: number; count: number } }) {
  if (balances.count === 0) return null;
  const owe = balances.due < 0;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-bo-card border border-bo-border bg-bo-attention-bg px-3 py-2 text-bo-attention-text">
      <p className="me-auto font-semibold">
        {fill(owe ? B.bannerOwe : B.banner, { amount: formatPrice(Math.abs(balances.due)) })}{" "}
        <span className="text-sm font-normal">· {plural(balances.count, B.parcels)}</span>
      </p>
      <Link href="/dashboard/live/balances" className={btnMain}>{B.link}</Link>
    </div>
  );
}

/** Panel: who has the order, the tracking number (editable), the hand-over sheet. */
export function DeliveryBox({
  d, busy, onSaveTracking, onSaveFee,
}: {
  d: {
    method: string; stage: string | null; partner: string | null; tracking: string | null; handover: { id: string; number: number } | null; company: boolean;
    balance: { open: boolean; companyId: string | null; fee: number | null; collectionId: string | null; check?: boolean };
  };
  busy: boolean;
  onSaveTracking: (v: string) => Promise<boolean>;
  onSaveFee: (v: string) => Promise<boolean>;
}) {
  const [v, setV] = useState(d.tracking ?? "");
  const [saved, setSaved] = useState(false);
  const fieldId = useId();
  if (d.method !== "delivery" || (!d.partner && !d.handover && !d.balance.open && !["in_transit", "delivered"].includes(d.stage ?? ""))) return null;
  const settle = d.balance.open && (d.stage === "delivered" || d.stage === "returned");
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
      {d.partner && <p className="font-semibold">{fill(d.company ? D.withCompany : D.withDriver, { name: d.partner })}</p>}
      {d.handover && (
        <p className="flex flex-wrap gap-x-4 text-sm">
          <PrintButton href={`/dashboard/live/handover/${d.handover.id}`} className="inline-flex min-h-11 items-center font-semibold text-bo-accent underline underline-offset-4" label={<>{fill(D.batch, { n: d.handover.number })}</>} />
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
      {d.balance.open && <CompanyFee key={d.stage ?? ""} stage={d.stage} fee={d.balance.fee} check={d.balance.check === true} busy={busy} onSave={onSaveFee} />}
      {settle && (
        <Link href={`/dashboard/live/balances/${d.balance.companyId ?? NO_COMPANY}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
          {B.inBalances}
        </Link>
      )}
      {d.balance.collectionId && (
        <Link href={`/dashboard/live/balances/collection/${d.balance.collectionId}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
          {B.seeCollection}
        </Link>
      )}
    </section>
  );
}

/** Panel: the company fee of an order still open with its company (until collected). */
function CompanyFee({ stage, fee, check, busy, onSave }: { stage: string | null; fee: number | null; check: boolean; busy: boolean; onSave: (v: string) => Promise<boolean> }) {
  const start = fee === null ? "" : String(fee);
  const [v, setV] = useState(start);
  const [saved, setSaved] = useState(false);
  const fieldId = useId();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(v).then((ok) => setSaved(ok));
      }}
    >
      <label htmlFor={fieldId} className="flex flex-1 flex-col gap-1 text-sm font-semibold">
        <span className="flex flex-wrap items-center gap-2">
          {stage === "returned" ? B.returnFee : B.fee}
          {check && !saved && <CheckFeeChip />}
        </span>
        <input id={fieldId} className={`${input} font-normal`} value={v} inputMode="decimal" dir="ltr" maxLength={7}
          onChange={(e) => { setV(e.target.value); setSaved(false); }} />
      </label>
      <button type="submit" disabled={busy || v.trim() === start || v.trim() === ""} className={btn}>{B.feeSave}</button>
      <span className={`w-full text-xs ${saved ? "font-semibold text-status-paid-fg" : "text-bo-muted"}`} role={saved ? "status" : undefined}>
        {saved ? B.feeSaved : B.feeHint}
      </span>
    </form>
  );
}

/** The company's price list had no fee for this order: the customer's fee was used — check it. */
export function CheckFeeChip() {
  return (
    <span title={B.checkFeeHint} className="rounded-full bg-bo-attention-bg px-2 py-0.5 text-xs font-bold text-bo-ink">{B.checkFee}</span>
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
          {reason && <li>{countsAsRefusal(reason) ? R.willCounted : R.willNotCounted}</li>}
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
export function ReturnChips({ o }: { o: { returned: { reason: ReturnReason } | null; refundOwed: number | null; depositKept: number | null;
  status?: string; total?: number; paidBefore?: number | null; deposit?: { status: string; amount: number } } }) {
  // An edit raised the total of a paid order: "Customer owes $X" (Step 12 Part 5).
  const owes = o.status !== undefined && o.total !== undefined
    ? owedAfterEdit({ status: o.status, total: o.total, paidBefore: o.paidBefore ?? null, depositPaid: o.deposit?.status === "paid" ? o.deposit.amount : 0 })
    : null;
  if (!o.returned && o.refundOwed === null && o.depositKept === null && owes === null) return null;
  return (
    <>
      {owes !== null && <span className="rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{fill(R.owes, { amount: formatPrice(owes) })}</span>}
      {o.returned && <span className="rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{fill(R.chip, { reason: R.reasons[o.returned.reason] })}</span>}
      {o.refundOwed !== null && <span className="rounded-full bg-bo-attention px-2 py-0.5 text-xs font-bold text-bo-ink">{fill(R.refundOwed, { amount: formatPrice(o.refundOwed) })}</span>}
      {o.depositKept !== null && <span className="rounded-full bg-bo-page px-2 py-0.5 text-xs font-bold">{fill(R.depositKept, { amount: formatPrice(o.depositKept) })}</span>}
    </>
  );
}
