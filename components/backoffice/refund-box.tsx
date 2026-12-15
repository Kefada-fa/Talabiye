"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { refundSentAction } from "@/app/dashboard/invoices/refund-actions";

/**
 * "Refund owed $X" → the shop sends it on Whish, then presses "Refund sent by Whish" (asked again in the page, with an
 * optional Whish reference). Shown on the Live panel and the invoice page. Also shows what was already refunded.
 */
export function RefundBox({ orderId, owed, refunded, later = null, allowed = true, onSent }: {
  orderId: string;
  owed: number | null;
  refunded: number;
  /** An exchange's refund that opens once the exchange is picked up / delivered (shown as a note until then). */
  later?: number | null;
  allowed?: boolean;
  onSent?: () => void;
}) {
  const R = t.backoffice.newOrder.refund;
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const due = owed !== null && owed > 0 ? owed : 0;
  const waiting = due === 0 && refunded <= 0 && later !== null && later > 0 ? later : 0;
  if (due === 0 && refunded <= 0 && waiting === 0) return null;

  const send = () => start(async () => {
    setError(null);
    const r = await refundSentAction(orderId, note);
    if (!r.ok) { setError(r.error); return; }
    setAsking(false);
    setNote("");
    router.refresh();
    onSent?.();
  });

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-bo-border p-3 text-sm">
      <h3 className="text-xs font-bold uppercase text-bo-muted">{R.title}</h3>
      {waiting > 0 && <p className="font-semibold">{fill(t.backoffice.newOrder.exchange.refundLater, { amount: formatPrice(waiting) })}</p>}
      {refunded > 0 && <p className="font-semibold text-status-paid-fg">{fill(R.done, { amount: formatPrice(refunded) })}</p>}
      {due > 0 && (
        <>
          <p className="rounded-lg bg-bo-attention-bg p-2 font-semibold text-bo-attention-text">{fill(R.owed, { amount: formatPrice(due) })}</p>
          {allowed && !asking && (
            <>
              <p className="text-bo-muted">{fill(R.sendHint, { amount: formatPrice(due) })}</p>
              <button type="button" className="min-h-11 rounded-lg bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover" onClick={() => setAsking(true)}>
                {R.send}
              </button>
            </>
          )}
          {allowed && asking && (
            <div className="flex flex-col gap-2">
              <label className="flex flex-col gap-1 font-semibold">
                {R.note}
                <input className="min-h-11 rounded-lg border border-bo-border px-3 font-normal" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} className="min-h-11 rounded-lg bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60" onClick={send}>
                  {fill(R.confirm, { amount: formatPrice(due) })}
                </button>
                <button type="button" disabled={busy} className="min-h-11 rounded-lg border border-bo-border px-4 font-semibold" onClick={() => setAsking(false)}>
                  {R.cancel}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className="font-semibold text-status-cancelled-fg">{error}</p>}
    </section>
  );
}
