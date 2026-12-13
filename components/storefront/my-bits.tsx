"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { t } from "@/lib/i18n";
import { addressLines } from "@/lib/orders/address";
import type { MyAddress } from "@/lib/storefront/my-orders";
import { deleteAddressAction, saveAddressAction, signOutAction, type AddressInput } from "@/app/[slug]/account/actions";

/* My account: edit / remove a saved address, sign out. */
const M = t.my;
const btn = "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold";
const input = "min-h-11 w-full rounded-xl border border-sf-border bg-sf-bg px-3 text-sf-text";
const FIELDS: (keyof AddressInput)[] = ["label", "street", "building", "floor", "apartment", "landmark", "details"];
const MAX: Record<keyof AddressInput, number> = { label: 40, street: 200, building: 60, floor: 30, apartment: 30, details: 500, landmark: 120 };

export function AddressCard({ slug, a, floorWord }: { slug: string; a: MyAddress; floorWord: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState<AddressInput>(() => ({
    label: a.label ?? "", street: a.street ?? "", building: a.building ?? "", floor: a.floor ?? "",
    apartment: a.apartment ?? "", details: a.details ?? "", landmark: a.landmark ?? "",
  }));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const lines = addressLines(a, floorWord);

  if (!editing) {
    return (
      <li className="flex flex-wrap items-start gap-3 rounded-2xl border border-sf-border bg-sf-surface p-4">
        <div className="me-auto min-w-0 text-sm">
          {a.label && <p className="font-semibold">{a.label}</p>}
          {lines.map((l, i) => <p key={i} className={!a.label && i === 0 ? "font-semibold" : "text-sf-muted"}>{l}</p>)}
          {msg && <p role={msg.ok ? "status" : "alert"} className="mt-1 font-semibold">{msg.text}</p>}
        </div>
        <div className="flex gap-2">
          <button type="button" className={`${btn} border border-sf-border`} onClick={() => setEditing(true)}>{M.edit}</button>
          <ConfirmButton
            label={M.remove}
            question={M.removeConfirm}
            yes={M.remove}
            busy={pending}
            className={`${btn} border border-sf-border`}
            onYes={() =>
              start(async () => {
                const r = await deleteAddressAction(slug, a.id);
                if (!r.ok) return setMsg({ ok: false, text: r.error });
                router.refresh();
              })
            }
          />
        </div>
      </li>
    );
  }
  return (
    <li className="rounded-2xl border border-sf-border bg-sf-surface p-4">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          setMsg(null);
          start(async () => {
            const r = await saveAddressAction(slug, a.id, v);
            if (!r.ok) return setMsg({ ok: false, text: r.error });
            setEditing(false);
            setMsg({ ok: true, text: M.saved });
            router.refresh();
          });
        }}
      >
        {FIELDS.map((k) => (
          <label key={k} htmlFor={`${id}-${k}`} className={`flex flex-col gap-1 text-sm font-semibold ${k === "details" || k === "label" ? "sm:col-span-2" : ""}`}>
            {M.fields[k]}
            <input id={`${id}-${k}`} className={input} value={v[k]} maxLength={MAX[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </label>
        ))}
        {msg && !msg.ok && <p role="alert" className="font-semibold sm:col-span-2">{msg.text}</p>}
        <div className="flex gap-2 sm:col-span-2">
          <button type="submit" disabled={pending} className={`${btn} bg-sf-accent text-sf-on-accent`}>{M.save}</button>
          <button type="button" className={`${btn} border border-sf-border`} onClick={() => setEditing(false)}>{M.cancel}</button>
        </div>
      </form>
    </li>
  );
}

/** "Sign out" (this device only): the session row goes, the cookie goes, the page shows the sign-in again. */
export function SignOutButton({ slug, label, className }: { slug: string; label: string; className?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-center gap-1">
      <button
        type="button"
        disabled={pending}
        className={className ?? `${btn} border border-sf-border`}
        onClick={() =>
          start(async () => {
            const r = await signOutAction(slug);
            if (!r.ok) return setError(r.error);
            router.refresh();
          })
        }
      >
        {label}
      </button>
      {error && <span role="alert" className="text-sm font-semibold">{error}</span>}
    </span>
  );
}

/**
 * A button that asks first, IN the page (never window.confirm / alert:
 * Instagram / Facebook in-app browsers block native dialogs). The question
 * replaces the button with "Yes" + "Keep it"; focus moves to the question.
 */
function ConfirmButton({ label, question, yes, busy, className, onYes }: {
  label: string; question: string; yes: string; busy: boolean; className: string; onYes: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const id = useId();
  if (!asking) {
    return <button type="button" disabled={busy} className={className} onClick={() => setAsking(true)}>{label}</button>;
  }
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-3">
      <p id={id} tabIndex={-1} ref={(el) => el?.focus()} className="text-sm font-semibold outline-none">{question}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={`${btn} bg-sf-accent text-sf-on-accent`} onClick={() => { setAsking(false); onYes(); }}>{yes}</button>
        <button type="button" className={`${btn} border border-sf-border`} onClick={() => setAsking(false)}>{M.keep}</button>
      </div>
    </div>
  );
}
