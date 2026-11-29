"use client";

import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { isOpenNow, type Hours } from "@/lib/storefront/hours";

/** "Open now" / "Closed now" (Lebanon time), refreshed every minute. */
export function OpenNowChip({ hours }: { hours: Hours }) {
  const [open, setOpen] = useState<boolean | null>(null); // decided in the browser (no stale cache)
  useEffect(() => {
    const tick = () => setOpen(isOpenNow(hours, Date.now()));
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [hours]);
  if (open === null) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${open ? "bg-sf-accent-2 text-sf-on-accent-2" : "bg-sf-text text-sf-bg"}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full bg-current ${open ? "sf-pulse-dot" : ""}`} />
      {open ? t.shop.contactPage.openNow : t.shop.contactPage.closedNow}
    </span>
  );
}
