"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import type { KitchenOrder } from "@/lib/restaurant/kitchen";
import { getKitchenAction, kitchenClearAction, kitchenReadyAction, type KitchenResult } from "@/app/dashboard/live/actions";
import { useLiveSound } from "./live-sound";

const k = t.backoffice.restaurant.kitchen;
const L = t.backoffice.live;
const POLL_MS = 8000;
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });

/**
 * Live → Kitchen (kitchen screen ON): what to cook from every order type —
 * delivery, pickup and table rounds — with no prices or phone numbers.
 * ONE button: Ready (the order moves on on the Orders / Tables boards too).
 */
export function KitchenTab({ initial, soundOn, active = true }: { initial: KitchenOrder[]; soundOn: boolean; active?: boolean }) {
  const [orders, setOrders] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [now, setNow] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  const seen = useRef(new Set(initial.map((o) => o.id)));
  const sound = useLiveSound();

  const take = useCallback((r: KitchenResult) => {
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    const fresh = r.orders.filter((o) => o.state !== "ready" && !seen.current.has(o.id));
    r.orders.forEach((o) => seen.current.add(o.id));
    if (fresh.length > 0) {
      if (soundOn) sound.play("order");
      setAnnounce(fresh.map((o) => fill(L.kitchen.newToCook, { number: o.number })).join(". "));
    }
    setOrders(r.orders);
  }, [soundOn, sound]);

  // Refresh at once when this tab is shown (another tab may have moved orders), then every few seconds.
  useEffect(() => {
    if (!active) return;
    const refresh = async () => {
      setNow(Date.now());
      try {
        const r = await getKitchenAction();
        setOffline(false);
        take(r);
      } catch {
        setOffline(true);
      }
    };
    const first = window.setTimeout(refresh, 0);
    const id = window.setInterval(refresh, POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [take, active]);

  const act = (fn: () => Promise<KitchenResult>) =>
    startTransition(async () => {
      try {
        take(await fn());
      } catch {
        setError(L.errors.generic);
      }
    });

  const cook = orders.filter((o) => o.state !== "ready");
  const ready = orders.filter((o) => o.state === "ready");

  return (
    <div className="flex flex-col gap-3">
      <p aria-live="polite" className="sr-only">{announce}</p>
      <p className="text-sm text-bo-muted">{L.kitchen.intro}</p>
      {!soundOn && <p role="status" className="rounded-xl bg-bo-attention-bg p-3 text-sm font-semibold text-bo-attention-text">{k.soundOffSettings}</p>}
      {offline && <p role="status" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{L.offline}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}

      <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
        {([["cook", cook], ["ready", ready]] as const).map(([c, list]) => (
          <section key={c} aria-labelledby={`kt-${c}`} className="flex min-w-0 flex-col gap-3">
            <h2 id={`kt-${c}`} className="flex items-center gap-2 font-bo-heading text-lg font-semibold">
              {L.kitchen.cols[c]}
              <span className="rounded-full bg-bo-card px-2 text-sm text-bo-muted">{list.length}</span>
            </h2>
            {list.length === 0 ? (
              <p className="rounded-bo-card border border-dashed border-bo-border p-4 text-center text-sm text-bo-muted">{c === "cook" ? L.kitchen.none : L.empty}</p>
            ) : (
              <div className={c === "cook" ? "grid gap-3 sm:grid-cols-2" : "flex flex-col gap-3"}>
                {list.map((o) => (
                  <Ticket key={o.id} o={o} now={now} busy={pending}
                    onReady={() => act(() => kitchenReadyAction(o.id))}
                    onClear={() => act(() => kitchenClearAction(o.id))} />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function Ticket({ o, now, busy, onReady, onClear }: { o: KitchenOrder; now: number | null; busy: boolean; onReady: () => void; onClear: () => void }) {
  const ago = now === null ? null : Math.max(0, Math.floor((now - Date.parse(o.createdAt)) / 60_000));
  const left = o.readyAt && now !== null ? Math.round((Date.parse(o.readyAt) - now) / 60_000) : null;
  const type = o.method === "dine_in" && o.table ? (o.round ? fill(k.tableRound, { table: o.table, n: o.round }) : fill(k.table, { table: o.table })) : k.types[o.method];
  const isReady = o.state === "ready";
  return (
    <article className={`flex flex-col gap-3 rounded-bo-card border-2 bg-bo-card p-4 shadow-sm ${isReady ? "border-status-paid-fg/40" : "border-bo-border"}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bo-heading text-xl font-bold">{o.number}</h3>
          <p className="text-sm text-bo-muted">{ago === null ? "" : ago === 0 ? k.justNow : fill(k.ago, { n: ago })}</p>
        </div>
        <span className="rounded-full bg-bo-ink px-3 py-1 text-sm font-bold text-white">{type}</span>
      </header>

      {o.changed !== null && (
        <p role="status" className="rounded-xl bg-bo-attention-bg p-2 text-sm font-semibold text-bo-attention-text">
          {k.changed}{o.changed ? ` — ${o.changed}` : ""}{" "}
          <a href={`/dashboard/kitchen/ticket/${o.id}`} target="_blank" rel="noopener" className="underline">{k.reprint}</a>
        </p>
      )}
      {o.time && o.day && <p className="rounded-lg bg-bo-attention-bg px-3 py-1.5 text-sm font-bold text-bo-attention-text">{fill(k.forTime, { day: o.day, time: o.time })}</p>}
      {!isReady && left !== null && (
        <p className={`text-sm font-semibold ${left < 0 ? "text-red-700" : "text-bo-muted"}`}>
          {left < 0 ? fill(k.late, { n: -left }) : fill(k.readyIn, { n: left })} · {fill(k.readyAt, { time: clock.format(Date.parse(o.readyAt!)) })}
        </p>
      )}

      {!isReady && (
        <ul className="flex flex-col gap-2">
          {o.lines.map((l, i) => (
            <li key={i} className="flex flex-col gap-0.5">
              <span className="text-base font-bold">
                {l.quantity} × {l.name}
                {l.option && <span className="font-medium text-bo-muted"> · {l.option}</span>}
              </span>
              {l.deal.map((d, j) => <span key={`d${j}`} className="ps-5 text-sm">↳ {d.step}: <strong>{d.item}</strong></span>)}
              {l.addons.map((a, j) => <span key={`a${j}`} className="ps-5 text-sm">+ {a}</span>)}
              {l.removals.map((r, j) => <span key={`r${j}`} className="ps-5 text-sm font-bold uppercase text-red-700">{fill(k.no, { name: r })}</span>)}
              {l.note && <span className="ms-5 rounded-md bg-bo-attention-bg px-2 py-1 text-sm italic text-bo-attention-text">“{l.note}”</span>}
            </li>
          ))}
        </ul>
      )}
      {!isReady && o.notes && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{fill(k.notes, { text: o.notes })}</p>}

      {isReady ? (
        <button type="button" disabled={busy} onClick={onClear} className="min-h-11 rounded-xl border border-bo-border px-4 font-semibold disabled:opacity-60">
          {L.kitchen.clear}
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={busy} onClick={onReady} className="min-h-12 flex-1 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60">
            {L.kitchen.ready}
          </button>
          <a href={`/dashboard/kitchen/ticket/${o.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
            {k.print}
          </a>
        </div>
      )}
    </article>
  );
}
