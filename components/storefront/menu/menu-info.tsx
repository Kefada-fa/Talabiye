"use client";

import { useEffect, useState } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { busyNow, type RestaurantSettings } from "@/lib/restaurant/settings";
import { etaText, prepRange } from "@/lib/restaurant/slots";
import { readArea } from "@/lib/storefront/areas";
import { isOpenNow, nextOpening, openUntil, type Hours } from "@/lib/storefront/hours";
import { readOrderType, saveOrderType, type OrderType } from "@/lib/restaurant/order-type";
import { Stars } from "../kit";
import { TypeNotice, useOrderTypeGuard } from "../order-type-guard";

const d = t.dish;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
const weekday = new Intl.DateTimeFormat(t.locale, { weekday: "short", timeZone: "Asia/Beirut" });
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" });

/** "Open now · until 11 pm" / "Closed · opens Mon 12:00", worked out in the browser every minute. */
function OpenChip({ hours }: { hours: Hours }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, []);
  if (now === null) return null;
  const open = isOpenNow(hours, now);
  if (open === null) return null;
  let text: string;
  if (open) {
    const until = openUntil(hours, now);
    text = fill(d.openUntil, { time: clock.format(until) });
  } else {
    const at = nextOpening(hours, now);
    const sameDay = dayKey.format(at) === dayKey.format(now);
    text = fill(d.closedOpens, { when: sameDay ? clock.format(at) : `${weekday.format(at)} ${clock.format(at)}` });
  }
  return (
    <span role="status" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${open ? "bg-sf-positive text-sf-on-positive" : "bg-sf-text text-sf-bg"}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full bg-current ${open ? "sf-pulse-dot" : ""}`} />
      {text}
    </span>
  );
}

/**
 * Under the hero on Menu shops: open / closed, prep time (+ busy), delivery
 * fee, minimum order, rating, and the Delivery / Pickup / Dine-in switch
 * (remembered in this browser; the checkout starts from it).
 */
export function MenuInfo({
  slug,
  hours,
  settings,
  deliveryText,
  freeAbove,
  minOrder,
  rating,
  types,
  pausedText,
  serverNow,
  areaMinutes = [],
}: {
  slug: string;
  hours: Hours | null;
  settings: RestaurantSettings;
  deliveryText: string | null; // "Delivery $3" / "Delivery from $2"
  freeAbove: number | null;
  minOrder: number | null;
  rating: { avg: number; count: number } | null;
  types: OrderType[]; // the shop's order types, in order
  pausedText: string | null; // paused / closed by the owner
  serverNow: number;
  areaMinutes?: { id: string; extraMinutes: number }[]; // own delivery areas (the one chosen last adds its minutes)
}) {
  const [type, setType] = useState<OrderType | null>(null);
  const [extra, setExtra] = useState(0); // the remembered area's extra minutes
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from this browser's storage
    setType(readOrderType(slug, types));
    const id = readArea(slug, areaMinutes);
    setExtra(areaMinutes.find((a) => a.id === id)?.extraMinutes ?? 0);
  }, [slug, types, areaMinutes]);
  const guard = useOrderTypeGuard(slug);
  const busy = busyNow(settings, serverNow);
  const current = type ?? types[0] ?? "delivery";

  const facts: string[] = [];
  // The SAME wait-time text as the checkout (etaText).
  const eta = etaText(prepRange(settings, serverNow), current, extra);
  if (eta) facts.push(eta);
  if (current === "delivery" && deliveryText) facts.push(deliveryText);
  if (current === "delivery" && freeAbove !== null) facts.push(fill(d.freeAbove, { amount: formatPrice(freeAbove) }));
  if (minOrder !== null) facts.push(fill(d.minOrder, { amount: formatPrice(minOrder) }));

  return (
    <div className="flex flex-col gap-3 rounded-3xl border border-sf-border bg-sf-surface p-4 shadow-sm">
      {pausedText ? (
        <div role="status" className="sf-notice">
          <p className="font-semibold">{pausedText}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {hours && <OpenChip hours={hours} />}
        {busy > 0 && <span className="rounded-full bg-sf-accent px-3 py-1 text-sm font-bold text-sf-on-accent">{fill(d.busy, { n: busy })}</span>}
        {rating && <Stars avg={rating.avg} count={rating.count} size="md" />}
      </div>
      {facts.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-sf-muted">
          {facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {types.length > 1 && (
        <div role="radiogroup" aria-label={d.orderType} className="flex gap-1 rounded-full bg-sf-bg p-1">
          {types.map((x) => (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={current === x}
              onClick={() => {
                setType(x);
                saveOrderType(slug, x);
                void guard.check(x);
              }}
              className={`min-h-11 flex-1 whitespace-nowrap rounded-full px-3 text-sm font-semibold ${current === x ? "bg-sf-accent text-sf-on-accent shadow" : "text-sf-text"}`}
            >
              {d.types[x]}
            </button>
          ))}
        </div>
      )}
      {current === "pickup" && types.length > 1 && <p className="text-sm text-sf-muted">{d.pickupHint}</p>}
      <TypeNotice text={guard.notice} onClose={guard.clearNotice} />
      {current === "dine_in" && <p className="text-sm text-sf-muted">{d.dineInHint}</p>}
    </div>
  );
}
