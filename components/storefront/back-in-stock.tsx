"use client";

import { useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { askBackInStockAction } from "@/app/[slug]/p/[productId]/actions";
import { cleanPhoneInput, type WaitChoice } from "@/lib/storefront/back-in-stock";
import { Honeypot } from "./honeypot";

const B = t.backInStock;

/**
 * Step 14.4 "Tell me when it's back" (theme tokens only). Opens a small form in the page: which option (when there
 * are several sold out), WhatsApp number, spam trap. Never pre-fills a phone. The choice the customer is looking at
 * comes first.
 */
export function BackInStock({ slug, productId, choices, current, optionNames, buttonClass, quiet = false }: {
  slug: string; productId: string; choices: WaitChoice[]; current: string | null; optionNames: string[]; buttonClass: string;
  /** Some options are still available: a small link instead of a big button. */
  quiet?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const startPick = choices.some((c) => c.variantId === current) ? current : choices[0]?.variantId ?? null;
  const [pick, setPick] = useState<string | null>(startPick);
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  if (choices.length === 0) return null;
  const label = (c: WaitChoice) => c.label ?? (optionNames.length ? fill(B.any, { option: optionNames.join(" / ") }) : B.anyPlain);

  if (!open && quiet) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center self-start text-start text-sm font-semibold text-sf-accent-text underline underline-offset-4">
        🔔 {fill(B.someSoldOut, { options: choices.filter((c) => c.label).map((c) => c.label).join(", ") })}
      </button>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${buttonClass} min-h-12 w-full text-base`}>
        🔔 {B.button}
      </button>
    );
  }
  if (result?.ok) {
    return <p role="status" className="sf-notice">{result.text}</p>;
  }
  return (
    <form
      className="relative flex flex-col gap-3 rounded-2xl border border-sf-border bg-sf-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const website = String(new FormData(e.currentTarget).get("website") ?? "");
        setResult(null);
        start(async () => {
          const r = await askBackInStockAction(slug, productId, pick, phone, website);
          setResult(r.ok ? { ok: true, text: r.already ? B.already : B.done } : { ok: false, text: r.error });
        });
      }}
    >
      <p className="font-sf-heading text-lg font-semibold">{B.title}</p>
      <p className="text-sm text-sf-muted">{B.intro}</p>
      {choices.length > 1 && (
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {B.which}
          <select value={pick ?? ""} onChange={(e) => setPick(e.target.value || null)}
            className="min-h-11 rounded-xl border border-sf-border bg-sf-bg px-3 text-base font-normal">
            {choices.map((c) => <option key={c.variantId ?? "any"} value={c.variantId ?? ""}>{label(c)}</option>)}
          </select>
        </label>
      )}
      {choices.length === 1 && choices[0].label && <p className="text-sm font-semibold">{choices[0].label}</p>}
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {B.phone}
        <input type="tel" inputMode="tel" dir="ltr" autoComplete="tel" required maxLength={20} value={phone}
          onChange={(e) => setPhone(cleanPhoneInput(e.target.value))}
          className="min-h-11 rounded-xl border border-sf-border bg-sf-bg px-3 text-base font-normal" />
        <span className="font-normal text-sf-muted">{B.phoneHint}</span>
      </label>
      <Honeypot />
      {result && !result.ok && <p role="alert" className="text-sm font-semibold text-sf-accent-text">{result.text}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={`${buttonClass} min-h-11 flex-1 disabled:opacity-45`}>{busy ? B.sending : B.send}</button>
        <button type="button" onClick={() => { setOpen(false); setResult(null); }} className="min-h-11 rounded-xl border border-sf-border px-4 text-sm font-semibold">{B.close}</button>
      </div>
    </form>
  );
}
