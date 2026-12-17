"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, plural, t } from "@/lib/i18n";
import { saveCustomerNoteAction } from "@/app/dashboard/customers/actions";
import { AdjustDialog, HistoryDialog } from "@/components/backoffice/settings/loyalty-customers";
import type { LoyaltyCustomer } from "@/lib/loyalty/customers";

const T = t.backoffice.customers;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold";

/** The private note (only the team sees it). */
export function CustomerNote({ personId, note, canEdit }: { personId: string; note: string | null; canEdit: boolean }) {
  const [text, setText] = useState(note ?? "");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const router = useRouter();
  const changed = text.trim() !== (note ?? "").trim();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!changed || busy) return;
        setError(null);
        start(async () => {
          const r = await saveCustomerNoteAction(personId, text);
          if (r.ok) {
            setSaved(true);
            router.refresh();
          } else setError(r.error);
        });
      }}
    >
      <label className="flex flex-col gap-1 text-sm font-semibold">
        <span className="sr-only">{T.note}</span>
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setSaved(false); }}
          maxLength={2000}
          rows={3}
          disabled={!canEdit}
          dir="auto"
          className="rounded-xl border border-bo-border bg-bo-card px-3 py-2 text-sm font-normal"
        />
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}
      {canEdit && (
        <div className="flex items-center gap-3">
          <button type="submit" disabled={!changed || busy} className={`${btn} bg-bo-accent text-white hover:bg-bo-accent-hover disabled:opacity-50`}>{T.noteSave}</button>
          {saved && !changed && <span role="status" className="text-sm text-bo-muted">✓ {T.noteSaved}</span>}
        </div>
      )}
    </form>
  );
}

/** Rewards card: the same History + Adjust windows as Settings → Loyalty → Customers with rewards. */
export function CustomerLoyalty({ customer, kind, perCard, isOwner }: {
  customer: LoyaltyCustomer; kind: "stamps" | "points"; perCard: number; isOwner: boolean;
}) {
  const [show, setShow] = useState<"history" | "adjust" | null>(null);
  const router = useRouter();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-lg font-semibold">
        {kind === "stamps" ? fill(T.stamps, { n: customer.stamps, of: perCard }) : plural(customer.points, T.points)}
        {customer.ready > 0 && <span className="ms-2 rounded-full bg-status-paid-bg px-2.5 py-1 text-xs font-semibold text-status-paid-fg">{plural(customer.ready, T.readyChip)}</span>}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setShow("history")} className={`${btn} border border-bo-border bg-bo-card hover:border-bo-accent`}>{T.history}</button>
        {isOwner && <button type="button" onClick={() => setShow("adjust")} className={`${btn} border border-bo-border bg-bo-card hover:border-bo-accent`}>{T.adjust}</button>}
      </div>
      {show === "history" && <HistoryDialog customer={customer} onClose={() => setShow(null)} />}
      {show === "adjust" && (
        <AdjustDialog customer={customer} unit={kind === "stamps" ? "stamp" : "point"} perCard={perCard} onClose={() => setShow(null)}
          onSaved={() => { setShow(null); router.refresh(); }} />
      )}
    </div>
  );
}
