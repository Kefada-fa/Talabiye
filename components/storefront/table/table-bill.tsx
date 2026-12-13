"use client";

import Link from "next/link";
import { useState } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { lbpAmount } from "@/lib/storefront/view";
import { shopHref } from "@/lib/storefront/shop-url";
import { liveRounds, type RoundStateName } from "@/lib/restaurant/table-bill";
import { tableCallAction } from "@/app/[slug]/table/actions";
import { lineExtras, refreshTable, roundsText, useTableBill } from "./table-ui";

const tb = t.table;
const time = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

const CHIP: Record<RoundStateName, string> = {
  served: "bg-sf-positive text-sf-on-positive",
  kitchen: "bg-sf-accent-2 text-sf-on-accent-2",
  sent: "bg-sf-bg text-sf-text border border-sf-border",
  waiting: "bg-sf-bg text-sf-text border border-sf-border",
  expired: "bg-sf-bg text-sf-muted border border-sf-border",
  rejected: "bg-sf-bg text-sf-muted border border-sf-border",
};

/** "Your table's bill": rounds, total so far (≈ LBP), Ask for the bill / Call waiter. */
export function TableBill({ slug, base, table, lbpRate }: { slug: string; base: string; table: string; lbpRate: number | null }) {
  const { bill, ended, loaded } = useTableBill(slug, 15_000);
  const [asked, setAsked] = useState(false);
  const [phone, setPhone] = useState("");
  const [phoneSaved, setPhoneSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(what: "waiter" | "bill", withPhone?: string) {
    setBusy(true);
    setError(null);
    const r = await tableCallAction(slug, what, withPhone).catch(() => ({ ok: false, error: tb.errors.generic }));
    setBusy(false);
    if (!r.ok) {
      setError(r.error ?? tb.errors.generic);
      return false;
    }
    refreshTable();
    return true;
  }

  if (ended) {
    return (
      <div className="sf-notice flex flex-col items-start gap-3">
        <p className="font-semibold">{tb.ended}</p>
        <a href={shopHref(base, "/table/leave")} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{t.common.backToShop}</a>
      </div>
    );
  }
  if (!loaded) return <p className="py-10 text-center text-sf-muted">{t.common.loading}</p>;
  if (!bill) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-2xl bg-sf-surface p-5">
        <p>{tb.noRounds}</p>
        <Link href={shopHref(base)} className="min-h-11 content-center rounded-full bg-sf-accent px-5 font-semibold text-sf-on-accent">{tb.backToMenu}</Link>
      </div>
    );
  }

  const live = liveRounds(bill);
  const lbp = lbpAmount(bill.total, lbpRate);
  const isAsked = asked || bill.billAsked;
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1 rounded-3xl bg-sf-text p-5 text-sf-bg" aria-live="polite">
        <p className="text-xs font-bold uppercase tracking-widest opacity-80">{tb.totalSoFar}</p>
        <p className="font-sf-heading text-4xl font-bold tabular-nums">{formatPrice(bill.total)}</p>
        {lbp && <p className="text-sm opacity-80">≈ {lbp} LBP</p>}
        <p className="text-sm opacity-80">{fill(tb.shares, { rounds: roundsText(live.length), table: bill.table || table })}</p>
      </section>

      {!bill.open && <p className="sf-notice font-semibold">{tb.closed}</p>}

      <ul className="flex flex-col gap-3">
        {bill.rounds.map((r) => (
          <li key={r.id} className={`flex flex-col gap-2 rounded-2xl border border-sf-border bg-sf-surface p-4 ${r.state === "expired" || r.state === "rejected" ? "opacity-70" : ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {fill(tb.round, { n: r.round, time: time.format(Date.parse(r.at)) })}
                {r.mine && <span className="ms-2 text-xs font-normal text-sf-muted">· {tb.yours}</span>}
              </p>
              <span className={`rounded-full px-3 py-0.5 text-xs font-bold ${CHIP[r.state]}`}>{tb.states[r.state]}</span>
            </div>
            {(r.state === "expired" || r.state === "rejected") && <p className="text-sm text-sf-muted">{tb.notConfirmed}</p>}
            <ul className="flex flex-col gap-1">
              {r.lines.map((l, i) => (
                <li key={i} className="flex items-start justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p>{l.quantity} × {l.name}{l.option && <span className="text-sf-muted"> · {l.option}</span>}</p>
                    {lineExtras(l).map((x, j) => <p key={j} className="text-xs text-sf-muted">{x}</p>)}
                  </div>
                  <span className="shrink-0 tabular-nums">{formatPrice(l.total)}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      <section className="flex flex-col gap-1 rounded-2xl bg-sf-surface p-4 text-sm">
        <p className="flex justify-between"><span>{tb.subtotal}</span><span className="tabular-nums">{formatPrice(bill.subtotal)}</span></p>
        {bill.reward && bill.reward.amount > 0 && (
          <p className="flex justify-between gap-3 font-semibold text-sf-accent-text"><span className="min-w-0">{fill(t.loyalty.checkout.line, { label: bill.reward.label })}</span><span className="tabular-nums">−{formatPrice(bill.reward.amount)}</span></p>
        )}
        {bill.service > 0 && <p className="flex justify-between"><span>{fill(tb.service, { pct: bill.servicePct })}</span><span className="tabular-nums">{formatPrice(bill.service)}</span></p>}
        {bill.tva && bill.tva.amount > 0 && <p className="flex justify-between"><span>{tvaLabel(bill.tva.rate, bill.tva.included)}</span><span className="tabular-nums">{tvaValue(bill.tva.amount, bill.tva.included)}</span></p>}
        <p className="flex justify-between border-t border-sf-border pt-2 text-base font-bold"><span>{tb.total}</span><span className="tabular-nums">{formatPrice(bill.total)}</span></p>
      </section>

      {bill.open && (
        <section className="flex flex-col gap-3">
          <p className="text-sm text-sf-muted">{tb.payText}</p>
          {isAsked ? (
            <>
              <p role="status" className="rounded-full bg-sf-positive px-5 py-3 text-center font-bold text-sf-on-positive">{tb.billComing}</p>
              {phoneSaved ? (
                <p className="text-sm text-sf-muted">{tb.billPhoneSaved}</p>
              ) : (
                <form
                  className="flex flex-col gap-1.5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await call("bill", phone)) setPhoneSaved(true);
                  }}
                >
                  <label htmlFor="tb-phone" className="font-semibold">{tb.billPhone}</label>
                  <div className="flex gap-2">
                    <span className="content-center rounded-xl border border-sf-border bg-sf-bg px-3 text-sm">+961</span>
                    <input id="tb-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder={tb.billPhoneHint} value={phone} onChange={(e) => setPhone(e.target.value)}
                      className="min-h-11 w-full min-w-0 rounded-xl border border-sf-border bg-sf-surface px-3" />
                    <button type="submit" disabled={busy || !phone.trim()} className="min-h-11 shrink-0 rounded-full bg-sf-accent px-4 font-semibold text-sf-on-accent disabled:opacity-50">{tb.billPhoneSend}</button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <button type="button" disabled={busy || live.length === 0} onClick={async () => setAsked(await call("bill"))}
              className="min-h-14 rounded-full bg-sf-accent px-6 text-lg font-bold text-sf-on-accent disabled:opacity-50">
              {tb.askBill}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void call("waiter")} className="min-h-11 rounded-full border border-sf-border px-5 font-semibold">
            {bill.waiterCalled ? tb.waiterComing : tb.callWaiter}
          </button>
          {error && <p role="alert" className="sf-notice font-semibold">{error}</p>}
        </section>
      )}
      <Link href={shopHref(base)} className="self-start text-sm font-semibold underline underline-offset-4">{tb.orderMore}</Link>
    </div>
  );
}
