"use client";

import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { CUR_COOKIE, type Currency } from "@/lib/storefront/currency";

/** Remember the choice (1 year), flip the frame at once, tell the other switches. */
function applyCurrency(cookiePath: string, next: Currency) {
  try {
    document.cookie = `${CUR_COOKIE}=${next}; path=${cookiePath}; max-age=31536000; samesite=lax`;
  } catch {
    /* cookies blocked: the switch still works for this page */
  }
  document.querySelectorAll<HTMLElement>(".sf-root").forEach((el) => (el.dataset.cur = next));
  window.dispatchEvent(new CustomEvent<Currency>("sf-cur", { detail: next }));
}

/**
 * "$ | LBP" display switch (only for shops with an LBP rate). Remembers the
 * choice (cookie on the shop's pages, 1 year) and flips data-cur on the
 * frame at once; prices are still charged in USD.
 */
export function CurrencySwitch({ cookiePath, current, className = "" }: { cookiePath: string; current: Currency; className?: string }) {
  const [cur, setCur] = useState<Currency>(current);
  const c = t.shop.currency;
  // Several switches on one page (item page + footer) stay in step.
  useEffect(() => {
    const sync = (e: Event) => setCur((e as CustomEvent<Currency>).detail);
    window.addEventListener("sf-cur", sync);
    return () => window.removeEventListener("sf-cur", sync);
  }, []);
  function pick(next: Currency) {
    setCur(next);
    applyCurrency(cookiePath, next);
  }
  return (
    <div role="group" aria-label={c.label} className={`inline-flex items-center gap-2 text-sm ${className}`}>
      <span className="text-sf-muted">{c.label}</span>
      <span className="inline-flex overflow-hidden rounded-full border border-sf-border">
        {(["usd", "lbp"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={cur === k}
            onClick={() => pick(k)}
            className={`min-h-11 min-w-12 px-3 font-semibold ${cur === k ? "bg-sf-accent text-sf-on-accent" : "text-sf-text"}`}
          >
            {c[k]}
          </button>
        ))}
      </span>
    </div>
  );
}
