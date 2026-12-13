"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { tableRewardAction } from "@/app/[slug]/table/actions";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { blockText, rewardTitle, type RewardOption } from "@/lib/loyalty/reward";

/**
 * "Use a reward on this bill" (Step 10b++ Part 2): the phone's rewards (My orders link) for the
 * table bill. One reward per bill; it's spread over the rounds and used when the bill closes.
 */
const L = t.loyalty.table;
const day = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", timeZone: "Asia/Beirut" });

export function TableRewards({ slug, points, options, chosen }: {
  slug: string;
  points: number;
  options: RewardOption[];
  chosen: { label: string; amount: number } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(pick: RewardOption["pick"] | null) {
    setError(null);
    start(async () => {
      const r = await tableRewardAction(slug, pick);
      if (!r.ok) setError(r.error ?? t.table.errors.generic);
      router.refresh();
    });
  }

  return (
    <section aria-labelledby="tb-rewards" className="flex flex-col gap-3 rounded-3xl border border-sf-border bg-sf-surface p-5">
      <div>
        <h2 id="tb-rewards" className="text-lg font-semibold">{L.title}</h2>
        <p className="text-sm text-sf-muted">{L.intro}</p>
      </div>
      {chosen && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-sf-accent p-3">
          <span className="font-semibold">
            🎁 {fill(L.chosen, { label: chosen.label })}
            {chosen.amount > 0 && <span className="block text-sm font-normal text-sf-muted">{fill(L.amountNow, { amount: formatPrice(chosen.amount) })}</span>}
          </span>
          <button type="button" disabled={pending} onClick={() => run(null)} className="min-h-11 rounded-full border border-sf-border px-4 text-sm font-semibold">
            {L.remove}
          </button>
        </div>
      )}
      {!chosen && (
        <ul className="flex flex-col gap-2">
          {options.map((o) => {
            const block = o.cost !== null && points < o.cost ? "points" as const
              : o.kind === "free_item" && o.itemState === "gone" ? "gone" as const
              : o.kind === "free_item" && !o.itemTypes.includes("dine_in") ? "not_for_type" as const : null;
            return (
              <li key={o.key} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sf-border p-3">
                <span className="min-w-0">
                  <span className="block font-semibold">{rewardTitle(o)}</span>
                  <span className="text-sm text-sf-muted">
                    {o.cost !== null ? fill(t.loyalty.checkout.cost, { n: o.cost }) : o.expiresAt ? fill(t.loyalty.checkout.until, { date: day.format(Date.parse(o.expiresAt)) }) : null}
                  </span>
                  {block && <span className="block text-sm text-sf-muted">{blockText(block, o, "dine_in")}</span>}
                </span>
                {!block && (
                  <button type="button" disabled={pending} onClick={() => run(o.pick)} className="min-h-11 rounded-full bg-sf-accent px-4 text-sm font-semibold text-sf-on-accent">
                    {L.use}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="sf-notice rounded-xl p-3 text-sm font-semibold">{error}</p>}
    </section>
  );
}
