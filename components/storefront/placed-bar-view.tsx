"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { fill, t } from "@/lib/i18n";

/** Hidden where it would repeat the page itself (order received, tracking, review, invoice) and on My account (its own list; the bar there read as "signed in"). */
const SKIP = /\/(order|track|review|invoice)\/|\/account(\/|$)/;

export function PlacedBarView({ orders }: { orders: { number: string; href: string }[] }) {
  const path = usePathname() ?? "";
  if (SKIP.test(path)) return null;
  return (
    <nav aria-label={t.order.placedBar} className="mx-auto w-full max-w-[1200px] px-4 pt-3">
      <ul className="flex flex-col gap-2">
        {orders.map((o) => (
          <li key={o.href}>
            <Link
              href={o.href}
              prefetch={false}
              aria-label={fill(t.order.placedTrackLabel, { number: o.number })}
              className="flex min-h-11 items-center justify-between gap-3 rounded-full border border-sf-border bg-sf-surface ps-4 pe-2 text-sm"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="h-2 w-2 shrink-0 sf-pulse-dot rounded-full bg-sf-accent" aria-hidden />
                <span className="truncate font-semibold">{fill(t.order.placedOne, { number: o.number })}</span>
              </span>
              <span className="shrink-0 rounded-full bg-sf-accent px-3 py-1.5 font-semibold text-sf-on-accent">
                {t.order.placedTrack} <span className="inline-block rtl:-scale-x-100" aria-hidden>→</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
