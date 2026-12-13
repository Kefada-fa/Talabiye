"use client";

import { useEffect, useState } from "react";
import {
  billAddEmailAction, billLoyaltyAction, billRemoveRewardAction, billSetCustomerAction,
  type BillLoyalty, type BoardResult,
} from "@/app/dashboard/tables/actions";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";

/**
 * Tables board → an open bill → "Loyalty": which customer earns (default: the first), "Add the
 * customer's email" (history keeps who added it), the reward and "Remove reward".
 */
const B = t.backoffice.loyalty.bill;
type Act = (fn: () => Promise<BoardResult>, after?: () => void) => Promise<boolean>;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-semibold";

export function BillLoyaltyBox({ billId, busy, act }: { billId: string; busy: boolean; act: Act }) {
  const [data, setData] = useState<BillLoyalty | null>(null);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");

  const [tick, setTick] = useState(0);
  const load = () => setTick((x) => x + 1);
  useEffect(() => {
    let on = true;
    void billLoyaltyAction(billId).then((d) => {
      if (on) setData(d);
    });
    return () => {
      on = false;
    };
  }, [billId, busy, tick]);

  if (!data || (data.kind === "off" && !data.reward)) return null;
  const run = (fn: () => Promise<BoardResult>, after?: () => void) => void act(fn, () => { after?.(); load(); });

  return (
    <section aria-label={B.title} className="flex flex-col gap-2 rounded-xl border border-bo-border p-3 text-sm">
      <h4 className="font-semibold">{B.title}</h4>
      {data.reward && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-status-paid-bg p-2 text-status-paid-fg">
          <span className="font-semibold">
            🎁 {fill(B.reward, { label: data.reward.label })} {data.reward.amount > 0 ? `−${formatPrice(data.reward.amount)}` : `(${B.notYet})`}
          </span>
          <button type="button" className={btn} disabled={busy} onClick={() => run(() => billRemoveRewardAction(billId))}>{B.removeReward}</button>
        </div>
      )}
      {data.customers.length === 0 ? (
        <p className="text-bo-muted">{B.none}</p>
      ) : (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-xs font-bold uppercase text-bo-muted">{B.earns}</legend>
          {data.customers.map((c) => (
            <label key={c.id} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="radio"
                name={`earns-${billId}`}
                className="h-5 w-5 accent-bo-accent"
                checked={data.customerId === c.id}
                disabled={busy || data.customers.length < 2}
                onChange={() => run(() => billSetCustomerAction(billId, c.id))}
              />
              <span>
                {c.name && <strong>{c.name} </strong>}<span dir="ltr">{c.email}</span>
                <span className="text-bo-muted">
                  {" · "}{c.addedBy ? fill(B.addedBy, { name: c.addedBy }) : B.fromLink}
                  {data.kind === "stamps" && c.stamps !== null && ` · ${fill(B.stamps, { n: c.stamps, of: data.perCard })}`}
                  {data.kind === "points" && c.points !== null && ` · ${fill(B.points, { n: c.points })}`}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {adding ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            run(() => billAddEmailAction(billId, email.trim()), () => { setAdding(false); setEmail(""); });
          }}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 font-semibold">
            {B.email}
            <input className="min-h-11 rounded-xl border border-bo-border px-3 font-normal" type="email" inputMode="email" dir="ltr" maxLength={254} value={email} onChange={(ev) => setEmail(ev.target.value)} required />
          </label>
          <button type="submit" className={`${btn} bg-bo-ink text-white`} disabled={busy}>{B.add}</button>
          <button type="button" className={btn} onClick={() => setAdding(false)}>{B.cancel}</button>
        </form>
      ) : (
        <button type="button" className={`${btn} w-fit border-dashed`} onClick={() => setAdding(true)}>+ {B.addEmail}</button>
      )}
    </section>
  );
}
