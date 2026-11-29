"use client";

import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";

const msLeft = (endsAt: string) => Date.parse(endsAt) - Date.now();

/** Live "Ends in 1d 04h 12m 09s" (numbers only change — no motion). */
export function Countdown({ endsAt }: { endsAt: string }) {
  const [left, setLeft] = useState<number | null>(null); // null until the browser runs (no mismatch)
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, msLeft(endsAt)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [endsAt]);

  const s = Math.floor((left ?? 0) / 1000);
  const parts: [number, string][] = [
    [Math.floor(s / 86400), t.shop.countdown.d],
    [Math.floor((s % 86400) / 3600), t.shop.countdown.h],
    [Math.floor((s % 3600) / 60), t.shop.countdown.m],
    [s % 60, t.shop.countdown.s],
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-sf-muted">{t.shop.endsIn}</span>
      <span className="flex gap-1.5 font-mono tabular-nums" role="timer" aria-live="off">
        {parts.map(([n, unit], i) =>
          i === 0 && n === 0 ? null : (
            <span key={unit} className="flex min-w-12 flex-col items-center rounded-md bg-sf-text px-2 py-1.5 text-sf-bg">
              <span className="text-xl font-bold leading-none">{left === null ? "--" : String(n).padStart(2, "0")}</span>
              <span className="text-[10px] uppercase opacity-80">{unit}</span>
            </span>
          ),
        )}
      </span>
    </div>
  );
}

/** Shows its content only until `endsAt` (a flash deal hides itself). */
export function UntilEnd({ endsAt, children }: { endsAt: string; children: React.ReactNode }) {
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    // (timers longer than ~24 days aren't reliable; a reload catches those)
    const id = window.setTimeout(() => setEnded(true), Math.max(0, Math.min(msLeft(endsAt), 2_000_000_000)));
    return () => window.clearTimeout(id);
  }, [endsAt]);
  return ended ? null : <>{children}</>;
}
