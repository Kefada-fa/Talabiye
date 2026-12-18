"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, plural, t } from "@/lib/i18n";
import { blockCustomerAction, unblockCustomerAction } from "@/app/dashboard/customers/actions";
import type { CustomerBlock as Block } from "@/lib/customers/data";

const T = t.backoffice.customers;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:opacity-50";
const dayTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Step 14.3: the red "Blocked: …" box + Unblock, or Block (with a reason) + the "Refused N× — block?" hint. */
export function CustomerBlockBox({ personId, blocked, refusedHere, canBlock }: {
  personId: string; blocked: Block | null; refusedHere: number; canBlock: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const done = (r: { ok: true } | { ok: false; error: string }) => {
    if (!r.ok) { setError(r.error); return; }
    setOpen(false); setReason(""); setError(null);
    router.refresh();
  };

  if (blocked) {
    return (
      <div role="status" className="flex flex-col gap-2 rounded-bo-card border-2 border-status-refused-fg bg-status-refused-bg p-4 text-status-refused-fg">
        <p className="font-bo-heading text-lg font-semibold" dir="auto">{fill(T.blockedLine, { reason: blocked.reason })}</p>
        <p className="text-sm">{fill(T.blockedBy, { name: blocked.by ?? "—", date: blocked.at ? dayTime.format(Date.parse(blocked.at)) : "" })}</p>
        <p className="text-sm">{T.blockedHint}</p>
        {error && <p role="alert" className="text-sm font-semibold">{error}</p>}
        {canBlock && (
          <button type="button" disabled={busy} onClick={() => start(async () => done(await unblockCustomerAction(personId)))}
            className={`${btn} self-start border border-status-refused-fg bg-white text-status-refused-fg`}>{T.unblock}</button>
        )}
      </div>
    );
  }
  if (!canBlock) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {!open && <button type="button" onClick={() => setOpen(true)} className={`${btn} border border-status-refused-fg bg-bo-card text-status-refused-fg`}>{T.block}</button>}
        {!open && refusedHere >= 3 && <span className="text-sm font-semibold text-status-refused-fg">{plural(refusedHere, T.refusedHint)}</span>}
      </div>
      {open && (
        <form
          className="flex flex-col gap-3 rounded-bo-card border border-status-refused-fg bg-bo-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length < 3) { setError(T.blockShort); return; }
            start(async () => done(await blockCustomerAction(personId, reason)));
          }}
        >
          <p className="font-semibold">{T.blockTitle}</p>
          <p className="text-sm text-bo-muted">{T.blockedHint}</p>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {T.blockReason}
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder={T.blockReasonHint} dir="auto"
              className="min-h-11 rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-normal" />
          </label>
          {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={`${btn} bg-status-refused-fg text-white`}>{T.blockConfirm}</button>
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setError(null); }} className={`${btn} border border-bo-border bg-bo-card`}>{T.cancel}</button>
          </div>
        </form>
      )}
    </div>
  );
}
