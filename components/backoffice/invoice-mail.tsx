"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, t } from "@/lib/i18n";
import type { InvoiceMailState } from "@/lib/orders/live";
import { resendInvoiceEmailAction } from "@/app/dashboard/live/actions";

const M = t.backoffice.invoiceSheet.mail;
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });
const fmt = (iso: string | null) => (iso ? when.format(Date.parse(iso)) : "");

/**
 * Step 13.5: the customer's invoice email on the Live panel / invoice page — sent (to whom, when), on its way,
 * retrying (why, next try) or failed — and "Resend invoice email" (right email_resend). Nothing for orders
 * without an email, unconfirmed orders or table rounds.
 */
export function InvoiceMail({ orderId, mail, email, confirmed, allowed, onSent }: {
  orderId: string;
  mail: InvoiceMailState | null;
  /** The order's current email (null = none). */
  email: string | null;
  confirmed: boolean;
  allowed: boolean;
  onSent?: () => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  if (!email || !confirmed) return null;

  const line = !mail
    ? M.none
    : mail.state === "sent"
      ? fill(M.sent, { email: mail.to, time: fmt(mail.at) })
      : mail.state === "retry"
        ? fill(M.retry, { error: mail.error ?? "", time: fmt(mail.at) })
        : mail.state === "failed"
          ? fill(M.failed, { error: mail.error ?? "" })
          : fill(M.waiting, { email: mail.to });
  const waiting = queued || (mail !== null && (mail.state === "waiting" || mail.state === "retry"));
  const tone = mail?.state === "failed" ? "text-status-refused-fg font-semibold" : "text-bo-muted";

  const resend = () => start(async () => {
    setError(null);
    const r = await resendInvoiceEmailAction(orderId);
    if (!r.ok) { setError(r.error); return; }
    setQueued(true);
    router.refresh();
    onSent?.();
  });

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p className={`me-auto break-all ${tone}`} dir="auto">{queued ? M.queued : line}</p>
      {allowed && !waiting && (
        <button type="button" disabled={busy} onClick={resend}
          className="inline-flex min-h-11 items-center rounded-lg border border-bo-border px-3 font-semibold disabled:opacity-60">
          {mail ? M.resend : M.send}
        </button>
      )}
      {error && <p role="alert" className="w-full font-semibold text-status-refused-fg">{error}</p>}
    </div>
  );
}
