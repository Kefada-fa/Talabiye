"use client";

import Link from "next/link";
import { fill, t } from "@/lib/i18n";
import { ownerText } from "@/lib/i18n/owner-text";
import { dealReady, soldOutNow } from "@/lib/restaurant/menu";
import type { RestaurantData } from "@/lib/restaurant/data";
import { formatPrice } from "@/lib/format";
import { Note, primaryButton } from "@/components/backoffice/settings/kit";

const d = t.backoffice.restaurant.deal;

/** Settings → Meal deals: the deals, whether each is complete, and how to add one. */
export function DealsList({ data, now }: { data: RestaurantData; now: number }) {
  const byId = new Map(data.products.map((p) => [p.id, p]));
  const deals = data.products.filter((p) => p.kind === "deal");
  return (
    <div className="flex flex-col gap-4">
      {!data.settings.dealsOn && <Note tone="warning">{d.off}</Note>}
      <section className="flex flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-bo-heading text-xl font-semibold">{t.backoffice.restaurant.dealsTitle}</h2>
            <p className="mt-1 text-sm text-bo-muted">{t.backoffice.restaurant.dealsIntro}</p>
          </div>
          <Link href="/dashboard/inventory/new" className={primaryButton}>{d.add}</Link>
        </div>
        <Note>{d.addHint}</Note>
        {deals.length === 0 ? (
          <p className="text-sm text-bo-muted">{d.empty}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-bo-border rounded-xl border border-bo-border">
            {deals.map((p) => {
              const steps = data.deals[p.id] ?? [];
              const ready = dealReady(steps.map((s) => ({ items: s.items.map((i) => ({ isActive: byId.get(i.productId)?.isActive ?? false, soldOut: soldOutNow(byId.get(i.productId)?.soldOutUntil, now) })) })));
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
                  <Link href={`/dashboard/inventory/${p.id}`} className="min-h-11 min-w-0 flex-1 py-2 font-semibold text-bo-accent hover:underline">{p.name}</Link>
                  <span className="tabular-nums">{formatPrice(p.price)}</span>
                  <span className="w-full text-sm text-bo-muted">
                    {fill(d.steps, { n: steps.length })}: {steps.map((s) => ownerText(s.name, "en")).join(" → ")}
                  </span>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${ready && p.isActive ? "bg-status-paid-bg text-status-paid-fg" : "bg-bo-attention-bg text-bo-attention-text"}`}>
                    {ready && p.isActive ? d.ready : d.notReady}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
