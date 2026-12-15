"use client";

import { useState } from "react";
import { fill, t } from "@/lib/i18n";
import { cleanEmail } from "@/lib/account/email";
import type { LiveDetail } from "@/lib/orders/live";
import { isOnlineOrder, sourceLabel, type OrderSource } from "@/lib/orders/sources";

/**
 * Live panel: the customer's email (rewards + My account). OWNERS can correct a wrong email until
 * the order has earned (the database checks it again and writes "Email corrected by <name>").
 */
const P = t.backoffice.live.panel;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-semibold";

export function EmailLine({ email, source, busy, onSave }: { email: LiveDetail["email"]; source: string | null; busy: boolean; onSave: (v: string) => Promise<boolean> }) {
  // Orders the SHOP entered never earn: say where it came from instead of "No email (no rewards…)" (S12-1).
  const shopEntered = source !== null && !isOnlineOrder(source as OrderSource);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(email.value ?? "");
  const [error, setError] = useState<string | null>(null);
  const canFix = email.owner && email.why === null;

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {shopEntered && <span className="w-full font-semibold">{fill(P.fromShop, { source: sourceLabel(source as OrderSource) })}</span>}
        {(email.value || !shopEntered) && <span className="me-auto break-all" dir="ltr">{email.value ? fill(P.email, { email: email.value }) : P.noEmail}</span>}
        {canFix && <button type="button" className={btn} disabled={busy} onClick={() => { setValue(email.value ?? ""); setEditing(true); }}>{P.emailFix}</button>}
        {email.owner && email.why && email.why !== "table" && <span className="w-full text-xs text-bo-muted">{P.emailLocked[email.why]}</span>}
      </div>
    );
  }
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const v = value.trim();
        if (v && !cleanEmail(v)) return setError(t.account.errors.email);
        setError(null);
        if (await onSave(v)) setEditing(false);
      }}
    >
      <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-semibold">
        {P.emailNew}
        <input type="email" inputMode="email" dir="ltr" maxLength={254} value={value} onChange={(e) => setValue(e.target.value)}
          className="min-h-11 rounded-xl border border-bo-border px-3 font-normal" />
      </label>
      <button type="submit" className={`${btn} bg-bo-ink text-white`} disabled={busy}>{P.emailSave}</button>
      <button type="button" className={btn} onClick={() => setEditing(false)}>{P.emailCancel}</button>
      {error && <p role="alert" className="w-full text-sm font-semibold text-status-refused-fg">{error}</p>}
    </form>
  );
}
