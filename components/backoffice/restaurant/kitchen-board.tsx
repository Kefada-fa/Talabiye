"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import type { KitchenOrder, KitchenState } from "@/lib/restaurant/kitchen";
import { googleMapsLink } from "@/lib/maps/config";
import { getKitchenOrdersAction, kitchenAcceptAction, kitchenStateAction, type KitchenResult } from "@/app/dashboard/kitchen/actions";

const k = t.backoffice.restaurant.kitchen;
const PREP_CHOICES = [10, 15, 20, 30, 45, 60];
const POLL_MS = 8000;
const COLS: KitchenState[] = ["new", "preparing", "ready"];
const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" });

/** Two short beeps (Web Audio, only after the "Start kitchen screen" tap). */
export function beep(ctx: AudioContext) {
  for (const at of [0, 0.3]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
    g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + at);
    o.stop(ctx.currentTime + at + 0.25);
  }
}

/**
 * The kitchen screen: New → Preparing → Ready columns, refreshed every few
 * seconds. Browsers only allow sound after a tap, so the screen starts with
 * "Start kitchen screen" (sound + keep awake); until then — or when the
 * owner turned the sound off — a "Sound off" banner shows.
 */
export function KitchenBoard({ initial, soundOn, defaultPrep }: { initial: KitchenOrder[]; soundOn: boolean; defaultPrep: number }) {
  const [orders, setOrders] = useState(initial);
  const [started, setStarted] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [pending, startTransition] = useTransition();
  const audio = useRef<AudioContext | null>(null);
  const seen = useRef(new Set(initial.map((o) => o.id)));
  const lock = useRef<{ release: () => Promise<void> } | null>(null);

  const take = useCallback((r: KitchenResult) => {
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    const fresh = r.orders.filter((o) => o.state === "new" && !seen.current.has(o.id));
    r.orders.forEach((o) => seen.current.add(o.id));
    if (fresh.length > 0) {
      if (audio.current && soundOn) beep(audio.current);
      setAnnounce(fresh.map((o) => fill(k.newOrder, { number: o.number })).join(". "));
    }
    setOrders(r.orders);
  }, [soundOn]);

  // Ask for new orders every few seconds (and the clock for "x min ago").
  useEffect(() => {
    const id = window.setInterval(async () => {
      setNow(Date.now());
      try {
        const r = await getKitchenOrdersAction();
        setOffline(false);
        if (r.ok) take(r);
      } catch {
        setOffline(true);
      }
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [take]);

  // Keep the screen awake again when the tab comes back.
  useEffect(() => {
    const again = async () => {
      if (started && document.visibilityState === "visible") {
        try {
          lock.current = await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen") ?? null;
        } catch {
          // not allowed: the screen may sleep
        }
      }
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [started]);

  async function start() {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audio.current = new Ctx();
      await audio.current.resume();
      if (soundOn) beep(audio.current); // a test beep: the sound works
    } catch {
      // no sound on this device
    }
    try {
      lock.current = await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen") ?? null;
    } catch {
      // not allowed
    }
    setStarted(true);
  }

  const act = (fn: () => Promise<KitchenResult>) =>
    startTransition(async () => {
      try {
        take(await fn());
      } catch {
        setError(k.errors.generic);
      }
    });

  const byCol = (c: KitchenState) => orders.filter((o) => o.state === c);

  return (
    <div className="flex flex-col gap-4">
      <p aria-live="polite" className="sr-only">{announce}</p>

      {!started ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-bo-card border border-bo-attention/60 bg-bo-attention-bg p-4 text-bo-attention-text">
          <div>
            <p className="font-semibold">{soundOn ? k.soundOff : k.soundOffSettings}</p>
            <p className="text-sm">{k.startHint}</p>
          </div>
          <button type="button" onClick={start} className="min-h-12 rounded-xl bg-bo-accent px-5 font-semibold text-white hover:bg-bo-accent-hover">
            {k.start}
          </button>
        </div>
      ) : !soundOn ? (
        <p role="status" className="rounded-bo-card border border-bo-attention/60 bg-bo-attention-bg p-3 font-semibold text-bo-attention-text">{k.soundOffSettings}</p>
      ) : (
        <p className="text-sm font-semibold text-bo-muted">● {k.started}</p>
      )}

      {offline && <p role="status" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{k.offline}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}

      {orders.length === 0 && <p className="rounded-bo-card bg-bo-card p-6 text-center text-bo-muted">{k.none}</p>}

      <div className="grid gap-4 lg:grid-cols-3">
        {COLS.map((c) => (
          <section key={c} aria-labelledby={`k-col-${c}`} className="flex min-w-0 flex-col gap-3">
            <h2 id={`k-col-${c}`} className="flex items-center gap-2 font-bo-heading text-lg font-semibold">
              {k.cols[c]}
              <span className="rounded-full bg-bo-card px-2 text-sm text-bo-muted">{byCol(c).length}</span>
            </h2>
            {byCol(c).length === 0 ? (
              <p className="rounded-bo-card border border-dashed border-bo-border p-4 text-center text-sm text-bo-muted">{k.empty}</p>
            ) : (
              byCol(c).map((o) => (
                <OrderCard
                  key={o.id}
                  o={o}
                  now={now}
                  busy={pending}
                  defaultPrep={defaultPrep}
                  onAccept={(n) => act(() => kitchenAcceptAction(o.id, n))}
                  onState={(s) => act(() => kitchenStateAction(o.id, s))}
                />
              ))
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function OrderCard({
  o, now, busy, defaultPrep, onAccept, onState,
}: {
  o: KitchenOrder;
  now: number;
  busy: boolean;
  defaultPrep: number;
  onAccept: (prep: number) => void;
  onState: (s: "ready" | "done" | "preparing") => void;
}) {
  const [prep, setPrep] = useState(PREP_CHOICES.includes(defaultPrep) ? defaultPrep : 20);
  const ago = Math.max(0, Math.floor((now - Date.parse(o.createdAt)) / 60_000));
  const left = o.readyAt ? Math.round((Date.parse(o.readyAt) - now) / 60_000) : null;
  const today = dayKey.format(now);
  const type = o.method === "dine_in" && o.table ? (o.round ? fill(k.tableRound, { table: o.table, n: o.round }) : fill(k.table, { table: o.table })) : k.types[o.method];
  return (
    <article className={`flex flex-col gap-3 rounded-bo-card border-2 bg-bo-card p-4 shadow-sm ${o.state === "new" ? "border-bo-accent" : "border-bo-border"}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bo-heading text-xl font-bold">{o.number}</h3>
          <p className="text-sm text-bo-muted">{ago === 0 ? k.justNow : fill(k.ago, { n: ago })}{o.customer ? ` · ${o.customer}` : ""}</p>
        </div>
        <span className="rounded-full bg-bo-ink px-3 py-1 text-sm font-bold text-white">{type}</span>
      </header>

      {o.changed !== null && (
        <p role="status" className="rounded-xl bg-bo-attention-bg p-2 text-sm font-semibold text-bo-attention-text">
          {k.changed}{o.changed ? ` — ${o.changed}` : ""}{" "}
          <a href={`/dashboard/kitchen/ticket/${o.id}`} target="_blank" rel="noopener" className="underline">{k.reprint}</a>
        </p>
      )}

      {o.address && (
        <p className="text-sm">
          {o.address}
          {o.extraMinutes !== null && <span className="text-bo-muted"> · +{o.extraMinutes} min</span>}
        </p>
      )}
      {o.pin && (
        <a href={googleMapsLink(o.pin)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
          {k.openMap}
        </a>
      )}
      {o.time && o.day && (
        <p className="rounded-lg bg-bo-attention-bg px-3 py-1.5 text-sm font-bold text-bo-attention-text">
          {fill(k.forTime, { day: o.day === today ? t.checkout.today : o.day, time: o.time })}
        </p>
      )}
      {o.state !== "new" && left !== null && (
        <p className={`text-sm font-semibold ${left < 0 ? "text-red-700" : "text-bo-muted"}`}>
          {left < 0 ? fill(k.late, { n: -left }) : fill(k.readyIn, { n: left })} · {fill(k.readyAt, { time: clock.format(Date.parse(o.readyAt!)) })}
        </p>
      )}

      <ul className="flex flex-col gap-2">
        {o.lines.map((l, i) => (
          <li key={i} className="flex flex-col gap-0.5">
            <span className="text-base font-bold">
              {l.quantity} × {l.name}
              {l.option && <span className="font-medium text-bo-muted"> · {l.option}</span>}
            </span>
            {l.deal.map((d, j) => (
              <span key={`d${j}`} className="ps-5 text-sm">↳ {d.step}: <strong>{d.item}</strong></span>
            ))}
            {l.addons.map((a, j) => (
              <span key={`a${j}`} className="ps-5 text-sm">+ {a}</span>
            ))}
            {l.removals.map((r, j) => (
              <span key={`r${j}`} className="ps-5 text-sm font-bold uppercase text-red-700">{fill(k.no, { name: r })}</span>
            ))}
            {l.note && <span className="ms-5 rounded-md bg-bo-attention-bg px-2 py-1 text-sm italic text-bo-attention-text">“{l.note}”</span>}
          </li>
        ))}
      </ul>
      {o.notes && <p className="rounded-md bg-bo-page px-2 py-1 text-sm">{fill(k.notes, { text: o.notes })}</p>}

      {o.state === "new" && (
        <div className="flex flex-col gap-2">
          <div role="radiogroup" aria-label={fill(k.prepLabel, { number: o.number })} className="flex flex-wrap gap-1.5">
            {PREP_CHOICES.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={prep === n} onClick={() => setPrep(n)}
                className={`min-h-11 min-w-11 rounded-lg border px-2 text-sm font-semibold ${prep === n ? "border-bo-ink bg-bo-ink text-white" : "border-bo-border"}`}>
                {n}
              </button>
            ))}
          </div>
          <button type="button" disabled={busy} onClick={() => onAccept(prep)}
            className="min-h-12 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60">
            {fill(k.accept, { n: prep })}
          </button>
        </div>
      )}
      {o.state === "preparing" && (
        <button type="button" disabled={busy} onClick={() => onState("ready")}
          className="min-h-12 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60">
          {k.ready}
        </button>
      )}
      {o.state === "ready" && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => onState("done")}
            className="min-h-12 flex-1 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60">
            {k.done}
          </button>
          <button type="button" disabled={busy} onClick={() => onState("preparing")}
            className="min-h-12 rounded-xl border border-bo-border px-4 font-semibold disabled:opacity-60">
            {k.back}
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4">
        <a href={`/dashboard/kitchen/ticket/${o.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
          {k.print}
        </a>
        {/* The customer's copy with prices (goes with the delivery / to the table). */}
        <a href={`/dashboard/kitchen/receipt/${o.id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">
          {k.printReceipt}
        </a>
      </div>
    </article>
  );
}
