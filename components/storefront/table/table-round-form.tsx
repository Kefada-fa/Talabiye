"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useState } from "react";
import { sendRoundAction, type RoundState } from "@/app/[slug]/table/actions";
import { keyOf, useCart } from "@/lib/cart/cart";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { normalizeLebanesePhone } from "@/lib/phone";
import { shopHref } from "@/lib/storefront/shop-url";
import type { Lang } from "@/lib/i18n/owner-text";
import { ChoiceLines } from "../choice-lines";
import { refreshTable, useTableBill } from "./table-ui";

const tb = t.table;
const initial: RoundState = { error: null };
const inputClass =
  "w-full rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-base outline-none focus:border-sf-accent focus:ring-2 focus:ring-sf-accent/25";

/**
 * Table mode's checkout = "Send this round": the round's lines, optional
 * first name / phone / kitchen note, "Pay at your table…", then a waiting
 * screen (held for a waiter's OK) or "In the kitchen · Round N".
 */
export function TableRoundForm({
  slug,
  base,
  table,
  firstRound,
  paused,
  formToken,
  language,
  eta,
}: {
  slug: string;
  base: string;
  table: string;
  firstRound: boolean; // this phone hasn't sent a round on this bill yet
  paused: boolean;
  formToken: string;
  language: Lang;
  eta: string | null; // "Ready in 15–20 min"
}) {
  const { items, hydrated, subtotal, clear, applyStockProblems, applyPriceChanges } = useCart(slug);
  const [state, formAction, pending] = useActionState(sendRoundAction, initial);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // Sent: the round left this phone's cart.
  const done = state.done;
  useEffect(() => {
    if (done) {
      clear();
      refreshTable();
    }
  }, [done, clear]);
  // The cart needs fixing (stock / prices): the same one tap as the checkout.
  useEffect(() => {
    if (state.stockProblems?.length || state.priceChanges?.length) {
      applyStockProblems(state.stockProblems ?? []);
      applyPriceChanges(state.priceChanges ?? []);
    }
  }, [state, applyStockProblems, applyPriceChanges]);

  if (done) return <RoundSent slug={slug} base={base} orderId={done.orderId} round={done.round} held={done.held} eta={eta} />;

  if (state.ended) {
    return (
      <div className="sf-notice flex flex-col items-start gap-3">
        <p className="font-semibold">{tb.ended}</p>
        <a href={shopHref(base, "/table/leave")} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{t.common.backToShop}</a>
      </div>
    );
  }

  if (hydrated && items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-2xl bg-sf-surface p-5">
        <p>{tb.empty}</p>
        <Link href={shopHref(base)} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{tb.backToMenu}</Link>
      </div>
    );
  }

  const cartPayload = JSON.stringify(
    items.map((i) => ({ productId: i.productId, variantId: i.variantId, quantity: i.quantity, unitPrice: i.unitPrice, ...(i.choices ? { choices: i.choices, key: keyOf(i) } : {}) })),
  );

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (phone.trim() && !normalizeLebanesePhone(phone)) return setPhoneError(tb.errors.phone);
    setPhoneError(null);
    const data = new FormData(e.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="cart" value={cartPayload} />
      <input type="hidden" name="form_token" value={formToken} />
      <input type="hidden" name="language" value={language} />
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          {t.checkout.honeypotLabel}
          <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>

      <section aria-label={tb.thisRound} className="flex flex-col gap-3 rounded-2xl border border-sf-border bg-sf-surface p-4">
        <ul className="flex flex-col divide-y divide-sf-border">
          {items.map((i) => (
            <li key={keyOf(i)} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-semibold">
                  {i.quantity} × {i.name}
                  {i.optionText && <span className="font-normal text-sf-muted"> · {i.optionText}</span>}
                </p>
                <ChoiceLines lines={i.choiceLines} />
              </div>
              <span className="shrink-0 tabular-nums">{formatPrice(i.unitPrice * i.quantity)}</span>
            </li>
          ))}
        </ul>
        <p className="flex justify-between border-t border-sf-border pt-3 text-lg font-bold">
          <span>{tb.thisRound}</span>
          <span className="tabular-nums">{formatPrice(subtotal)}</span>
        </p>
      </section>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="tr-name" className="font-semibold">{tb.firstName}</label>
        <input id="tr-name" name="name" maxLength={40} autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-describedby="tr-name-hint" />
        <p id="tr-name-hint" className="text-sm text-sf-muted">{tb.firstNameHint}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="tr-phone" className="font-semibold">{tb.phone}</label>
        <input id="tr-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="70 123 456" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} aria-describedby="tr-phone-hint" aria-invalid={!!phoneError} />
        <p id="tr-phone-hint" className="text-sm text-sf-muted">{tb.phoneHint}</p>
        {phoneError && <p role="alert" className="text-sm font-semibold text-sf-accent-text">{phoneError}</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="tr-notes" className="font-semibold">{tb.note}</label>
        <textarea id="tr-notes" name="notes" maxLength={500} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
      </div>

      <p className="rounded-2xl border border-sf-positive bg-sf-positive/10 p-4 text-sm font-semibold">{fill(tb.payBox, { table })}</p>
      {firstRound && <p className="text-sm text-sf-muted">{tb.firstOk}</p>}
      {paused && <p role="status" className="sf-notice font-semibold">{tb.paused}</p>}

      {state.error && <p role="alert" className="sf-notice font-semibold">{state.error}</p>}
      <button type="submit" disabled={pending || paused || !hydrated} className="min-h-14 rounded-full bg-sf-accent px-6 text-lg font-bold text-sf-on-accent disabled:opacity-50">
        {pending ? tb.sending : tb.send}
      </button>
    </form>
  );
}

/** After sending: waiting for a waiter's OK (held) → "In the kitchen · Round N". */
function RoundSent({ slug, base, orderId, round, held, eta }: { slug: string; base: string; orderId: string; round: number; held: boolean; eta: string | null }) {
  const { bill } = useTableBill(slug, held ? 5_000 : 60_000);
  const mine = bill?.rounds.find((r) => r.id === orderId);
  const state = mine?.state ?? (held ? "waiting" : "sent");
  const failed = state === "expired" || state === "rejected";
  const waiting = state === "waiting";
  return (
    <div className="flex flex-col items-center gap-4 rounded-3xl bg-sf-surface p-6 text-center" role="status" aria-live="polite">
      {waiting ? (
        <>
          <span aria-hidden className="h-12 w-12 animate-spin rounded-full border-4 border-sf-border border-t-sf-accent motion-reduce:animate-none" />
          <p className="text-xl font-bold">{tb.waiting}</p>
          <p className="text-sm text-sf-muted">{tb.waitingHint}</p>
        </>
      ) : failed ? (
        <p className="text-xl font-bold">{tb.notConfirmed}</p>
      ) : (
        <>
          <span aria-hidden className="grid h-14 w-14 place-items-center rounded-full bg-sf-positive text-3xl text-sf-on-positive">✓</span>
          <p className="text-xl font-bold">{fill(tb.inKitchen, { n: mine?.round ?? round })}</p>
          {eta && <p className="text-sf-muted">{eta}</p>}
        </>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Link href={shopHref(base)} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{tb.orderMore}</Link>
        <Link href={shopHref(base, "/table")} className="min-h-11 content-center rounded-full border border-sf-border px-5 font-semibold">{tb.seeBill}</Link>
      </div>
    </div>
  );
}
