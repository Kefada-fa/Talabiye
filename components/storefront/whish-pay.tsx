"use client";

import { useId, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { formatLebanesePhone } from "@/lib/phone";
import { ImageError, prepareImage, PROOF_ACCEPT_ATTR } from "@/lib/settings/image";
import type { ProofResult } from "@/lib/checkout/proof-upload";

const w = t.order.whish;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

/**
 * After a Whish order: "Now send $X on Whish" — who to send to, by when,
 * and the screenshot upload (shrunk in the browser first, max 300 KB).
 */
export function WhishPay({
  amount, dueAt, overdue = false, name, number, orderNumber, note, upload, cashFee = 0,
}: {
  amount: number;
  /** Whish = items only: the delivery fee the customer pays in cash to the driver. */
  cashFee?: number;
  /** The order's number (KF-0012): customers write it in the Whish note. */
  orderNumber: string;
  dueAt: string | null;
  /** The time has passed (worked out on the server): "as soon as possible" — same rule as the WhatsApp reminder. */
  overdue?: boolean;
  name: string;
  number: string;
  note: string | null;
  upload: (form: FormData) => Promise<ProofResult>;
}) {
  const [copied, setCopied] = useState<"number" | "order" | null>(null);
  const [done, setDone] = useState(false);
  const [left, setLeft] = useState(2);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fileId = useId();
  const shown = formatLebanesePhone(number);

  const copy = async (what: "number" | "order") => {
    try {
      await navigator.clipboard.writeText(what === "number" ? shown.replace(/\s/g, "") : orderNumber);
      setCopied(what);
    } catch {
      // no clipboard: it is on screen
    }
  };

  const send = (file: File) =>
    start(async () => {
      setError(null);
      try {
        const img = await prepareImage(file, "proof");
        const form = new FormData();
        form.set("file", new File([img.blob], `proof.${img.ext}`, { type: img.type }));
        const r = await upload(form);
        if (r.ok) {
          setDone(true);
          setLeft(r.left);
        } else setError(r.error);
      } catch (e) {
        setError(e instanceof ImageError ? e.message : w.error);
      }
    });

  return (
    <section className="flex flex-col gap-3 rounded-2xl border-2 border-sf-accent bg-sf-surface p-4" aria-labelledby={`${fileId}-t`}>
      <h2 id={`${fileId}-t`} className="font-sf-heading text-xl font-semibold">{fill(w.title, { amount: formatPrice(amount) })}</h2>
      {cashFee > 0 && <p className="text-sm font-semibold">{fill(w.cashFee, { fee: formatPrice(cashFee) })}</p>}
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm">
        <dt className="text-sf-muted">{w.to}</dt>
        <dd className="font-semibold">{name}</dd>
        <dt className="text-sf-muted">{w.number}</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span className="font-semibold tabular-nums" dir="ltr">{shown}</span>
          <button type="button" onClick={() => void copy("number")} aria-label={w.copyNumberLabel} className="min-h-11 rounded-full border border-sf-border px-3 text-sm font-semibold">
            {copied === "number" ? w.copied : w.copy}
          </button>
        </dd>
        <dt className="text-sf-muted">{w.orderNumber}</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span className="font-semibold tabular-nums" dir="ltr">{orderNumber}</span>
          <button type="button" onClick={() => void copy("order")} aria-label={w.copyOrderLabel} className="min-h-11 rounded-full border border-sf-border px-3 text-sm font-semibold">
            {copied === "order" ? w.copied : w.copy}
          </button>
        </dd>
      </dl>
      {dueAt && <p className="text-sm font-semibold">{overdue ? w.dueLate : fill(w.due, { time: clock.format(Date.parse(dueAt)) })}</p>}
      {note && <p className="whitespace-pre-line text-sm text-sf-muted">{note}</p>}

      {done ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="sf-notice text-sm font-semibold">{w.done}</p>
          {left > 0 && (
            <button type="button" onClick={() => setDone(false)} className="min-h-11 w-fit rounded-full border border-sf-border px-4 text-sm font-semibold">
              {w.another}
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor={fileId} className="text-sm font-semibold">{w.upload}</label>
          <input
            id={fileId}
            type="file"
            accept={PROOF_ACCEPT_ATTR}
            disabled={pending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) send(f);
              e.target.value = "";
            }}
            className="min-h-11 text-sm file:me-3 file:min-h-11 file:rounded-full file:border-0 file:bg-sf-accent file:px-4 file:font-semibold file:text-sf-on-accent"
          />
          {pending && <p role="status" className="text-sm text-sf-muted">{w.uploading}</p>}
          {error && <p role="alert" className="w-fit rounded-md bg-red-50 px-2 py-0.5 text-sm text-red-800">{error}</p>}
          <p className="text-xs text-sf-muted">{w.maxTwo} {w.orWhatsapp}</p>
        </div>
      )}
    </section>
  );
}
