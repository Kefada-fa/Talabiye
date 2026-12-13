"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import { balanceTotals, needsNote } from "@/lib/orders/balances";
import type { BalanceRow } from "@/lib/orders/balances-data";
import { collectAction, undoCollectionAction } from "@/app/dashboard/live/actions";
import { dueText } from "./collection-list";
import { CheckFeeChip } from "./delivery-bits";

/* Delivery balances (Step 11 B3): collect from one company, undo a collection. */
const B = t.backoffice.live.balances;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold hover:bg-bo-page disabled:opacity-60";
const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-4 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60";
const input = "min-h-11 w-full rounded-xl border border-bo-border bg-white px-3 font-normal";
const day = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", timeZone: "Asia/Beirut" });

const money = (n: number) => n.toFixed(2);

/**
 * Every open line of one company, all ticked → amount received (prefilled
 * with the ticked total) → a note when it differs → Confirm.
 */
export function CollectForm({ companyKey, rows }: { companyKey: string; rows: BalanceRow[] }) {
  const router = useRouter();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(rows.map((r) => r.id)));
  const picked = useMemo(() => rows.filter((r) => ticked.has(r.id)), [rows, ticked]);
  const totals = balanceTotals(picked);
  const [amount, setAmount] = useState(() => money(balanceTotals(rows).due));
  const [edited, setEdited] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const amountId = useId();
  const noteId = useId();

  const received = Number(amount.trim().replace(",", "."));
  const amountOk = /^-?\d{1,6}([.,]\d{1,2})?$/.test(amount.trim());
  const diff = amountOk ? Math.round((received - totals.due) * 100) / 100 : 0;
  const noteMissing = amountOk && needsNote(totals.due, received) && !note.trim();

  const flip = (ids: string[], on: boolean) => {
    const next = new Set(ticked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setTicked(next);
    if (!edited) setAmount(money(balanceTotals(rows.filter((r) => next.has(r.id))).due));
  };
  const all = picked.length === rows.length;

  function confirm() {
    setError(null);
    if (!amountOk) return setError(B.badAmount);
    if (noteMissing) return setError(B.noteNeeded);
    start(async () => {
      const r = await collectAction(companyKey, picked.map((p) => p.id), amount, note);
      if (!r.ok) return setError(r.error);
      router.push(`/dashboard/live/balances/collection/${r.id}?saved=1`);
    });
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        confirm();
      }}
    >
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1 font-semibold">{B.pick}</legend>
        <label className="flex min-h-11 w-fit items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={all} onChange={() => flip(rows.map((r) => r.id), !all)} />
          {B.tickAll}
        </label>
        <div className="relative overflow-x-auto rounded-xl border border-bo-border">
          <table className="w-full min-w-[40rem] border-collapse text-sm">
            <thead className="bg-bo-page text-start">
              <tr>
                <th className="w-10 p-2"><span className="sr-only">{B.pick}</span></th>
                <th className="p-2 text-start">{B.cols.date}</th>
                <th className="p-2 text-start">{B.cols.order}</th>
                <th className="p-2 text-start">{B.cols.customer}</th>
                <th className="p-2 text-start">{B.cols.area}</th>
                <th className="p-2 text-end">{B.cols.collect}</th>
                <th className="p-2 text-end">{B.cols.fee}</th>
                <th className="p-2 text-end">{B.cols.due}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`border-t border-bo-border ${ticked.has(r.id) ? "" : "text-bo-muted"}`}>
                  <td className="p-1 text-center">
                    <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={ticked.has(r.id)} onChange={(e) => flip([r.id], e.target.checked)}
                      aria-label={r.number} />
                  </td>
                  <td className="p-2 whitespace-nowrap">{day.format(Date.parse(r.at))}</td>
                  <td className="p-2 font-semibold whitespace-nowrap">
                    {r.number}
                    {r.kind === "returned" && <span className="ms-1 rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{B.returnedRow}</span>}
                  </td>
                  <td className="p-2">{r.name ?? "—"}</td>
                  <td className="p-2">{r.area ?? "—"}</td>
                  <td className="p-2 text-end tabular-nums">{formatPrice(r.collect)}</td>
                  <td className="p-2 text-end tabular-nums">{formatPrice(r.fee)}{r.check && <span className="ms-1 inline-block"><CheckFeeChip /></span>}</td>
                  <td className={`p-2 text-end font-semibold tabular-nums ${r.due < 0 ? "text-status-refused-fg" : ""}`}>{dueText(r.due)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-bo-ink font-bold">
                <td />
                <td className="p-2" colSpan={4}>{plural(picked.length, t.backoffice.live.card.count)}</td>
                <td className="p-2 text-end tabular-nums">{formatPrice(totals.collect)}</td>
                <td className="p-2 text-end tabular-nums">{formatPrice(totals.fee)}</td>
                <td className="p-2 text-end tabular-nums">{dueText(totals.due)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label htmlFor={amountId} className="flex flex-col gap-1 text-sm font-semibold">
            {B.amount}
            <input id={amountId} className={input} value={amount} inputMode="decimal" dir="ltr" maxLength={10}
              onChange={(e) => { setAmount(e.target.value); setEdited(true); setError(null); }} />
          </label>
          <label htmlFor={noteId} className="flex flex-col gap-1 text-sm font-semibold">
            {B.note}
            <input id={noteId} className={input} value={note} maxLength={300} placeholder={B.noteHint} required={noteMissing}
              onChange={(e) => { setNote(e.target.value); setError(null); }} />
          </label>
        </div>
        {amountOk && diff !== 0 && (
          <p role="status" className="rounded-xl bg-bo-attention-bg px-3 py-2 text-sm font-semibold text-bo-attention-text">
            {fill(B.difference, { amount: `${diff > 0 ? "+" : "−"}${formatPrice(Math.abs(diff))}` })}
            {noteMissing && <span className="block font-normal">{B.noteNeeded}</span>}
          </p>
        )}
        {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
        <button type="submit" disabled={pending || picked.length === 0 || !amountOk || noteMissing} className={`${btnMain} w-full md:w-fit`}>
          {plural(picked.length || 1, B.confirm)}
        </button>
      </fieldset>
    </form>
  );
}

/** Owners, the same day: undo a collection made by mistake (a reason is required). */
export function UndoCollection({ id }: { id: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!open) return <button type="button" className={`${btn} text-status-refused-fg print:hidden`} onClick={() => setOpen(true)}>{B.undo}</button>;
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-bo-border p-3 print:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const r = await undoCollectionAction(id, why);
          if (!r.ok) return setError(r.error ?? B.undoWhy);
          setOpen(false);
          router.refresh();
        });
      }}
    >
      <p className="text-sm">{B.undoIntro}</p>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {B.undoReason}
        <textarea value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} rows={2} required className="rounded-xl border border-bo-border p-2 font-normal" />
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-red-800">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={pending || !why.trim()} className={`${btnMain} bg-status-refused-fg`}>{B.undoGo}</button>
        <button type="button" onClick={() => setOpen(false)} className={btn}>{B.undoKeep}</button>
      </div>
    </form>
  );
}
