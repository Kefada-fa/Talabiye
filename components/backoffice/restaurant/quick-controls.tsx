"use client";

import { useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { setBusyAction, setPausedAction, setPrepAction } from "@/app/dashboard/restaurant-actions";
import { BUSY_MINUTES, busyNow, PREP_MAX } from "@/lib/restaurant/settings";
import { inputClass, primaryButton, secondaryButton } from "@/components/backoffice/settings/kit";

const q = t.backoffice.restaurant.quick;
const timeFmt = new Intl.DateTimeFormat(t.locale, { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

export type QuickState = {
  prepMin: number | null;
  prepMax: number | null;
  busyMinutes: number;
  busyUntil: string | null;
  acceptingOrders: boolean;
  pausedAt: string | null;
};

/**
 * "Right now": Prep time · Busy (+15 / +30, off at closing) · Pause orders.
 * On Settings → Restaurant and the dashboard Home. Busy + Pause: every
 * member; changing the prep time: owners (it's a setting).
 */
export function QuickControls({ initial, isOwner, now }: { initial: QuickState; isOwner: boolean; now: number }) {
  const [state, setState] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [editPrep, setEditPrep] = useState(false);
  const [prepMin, setPrepMin] = useState(initial.prepMin === null ? "" : String(initial.prepMin));
  const [prepMax, setPrepMax] = useState(initial.prepMax === null ? "" : String(initial.prepMax));

  const busy = busyNow(state, now);
  const paused = !state.acceptingOrders && state.pausedAt !== null;
  const closedByOwner = !state.acceptingOrders && state.pausedAt === null;

  const run = (fn: () => Promise<void>) => {
    setError(null);
    start(async () => {
      try {
        await fn();
      } catch {
        setError(q.failed);
      }
    });
  };

  const setBusy = (n: number) =>
    run(async () => {
      const r = await setBusyAction(n);
      if (r.ok) setState((s) => ({ ...s, busyMinutes: n, busyUntil: r.until }));
      else setError(r.error);
    });
  const setPaused = (on: boolean) =>
    run(async () => {
      const r = await setPausedAction(on);
      if (r.ok) setState((s) => ({ ...s, acceptingOrders: !r.paused, pausedAt: r.paused ? new Date().toISOString() : null }));
      else setError(r.error);
    });
  const savePrep = () =>
    run(async () => {
      const a = prepMin.trim() === "" ? null : Number(prepMin);
      const b = prepMax.trim() === "" ? null : Number(prepMax);
      const r = await setPrepAction(a, b);
      if (r.ok) {
        setState((s) => ({ ...s, prepMin: a, prepMax: b }));
        setEditPrep(false);
      } else setError(r.error);
    });

  return (
    <section aria-labelledby="quick-title" className="rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
      <h2 id="quick-title" className="font-bo-heading text-xl font-semibold">{q.title}</h2>
      <p className="mt-1 text-sm text-bo-muted">{q.intro}</p>

      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {/* Prep time */}
        <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-4">
          <h3 className="text-sm font-semibold">{q.prep}</h3>
          {!editPrep ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-lg font-semibold tabular-nums">
                {state.prepMin !== null && state.prepMax !== null ? fill(q.prepValue, { min: state.prepMin, max: state.prepMax }) : <span className="text-bo-muted">{q.prepNone}</span>}
              </p>
              {isOwner && (
                <button type="button" className={secondaryButton} onClick={() => setEditPrep(true)}>{q.prepEdit}</button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col text-xs font-semibold">
                {t.backoffice.restaurant.sw.prepMin}
                <input type="number" inputMode="numeric" min={1} max={PREP_MAX} value={prepMin} onChange={(e) => setPrepMin(e.target.value)} className={`${inputClass} w-24`} />
              </label>
              <label className="flex flex-col text-xs font-semibold">
                {t.backoffice.restaurant.sw.prepMax}
                <input type="number" inputMode="numeric" min={1} max={PREP_MAX} value={prepMax} onChange={(e) => setPrepMax(e.target.value)} className={`${inputClass} w-24`} />
              </label>
              <button type="button" className={primaryButton} disabled={pending} onClick={savePrep}>{t.backoffice.settings.save}</button>
            </div>
          )}
        </div>

        {/* Busy */}
        <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-4">
          <h3 className="text-sm font-semibold">{q.busy}</h3>
          <div role="group" aria-label={q.busy} className="flex gap-1 rounded-full bg-bo-page p-1">
            {BUSY_MINUTES.map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={busy === n}
                disabled={pending}
                onClick={() => setBusy(n)}
                className={`min-h-11 flex-1 whitespace-nowrap rounded-full px-2 text-sm font-semibold ${busy === n ? (n ? "bg-bo-attention text-bo-ink shadow" : "bg-bo-card text-bo-ink shadow") : "text-bo-muted hover:text-bo-ink"}`}
              >
                {n === 0 ? q.busyOff : fill(q.busyPlus, { n })}
              </button>
            ))}
          </div>
          <p className="text-xs text-bo-muted" aria-live="polite">
            {busy && state.busyUntil ? fill(q.busyUntil, { n: busy, time: timeFmt.format(new Date(state.busyUntil)) }) : q.busyHint}
          </p>
        </div>

        {/* Pause */}
        <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-4">
          <h3 className="text-sm font-semibold">{q.pause}</h3>
          {closedByOwner ? (
            <p className="text-sm text-bo-muted">{q.closedByOwner}</p>
          ) : (
            <>
              <button
                type="button"
                aria-pressed={paused}
                disabled={pending}
                onClick={() => setPaused(!paused)}
                className={`min-h-11 rounded-full px-4 text-sm font-semibold ${paused ? "bg-status-refused-fg text-white" : "border border-bo-border bg-white text-bo-ink hover:bg-bo-page"}`}
              >
                {paused ? q.pauseOff : q.pauseOn}
              </button>
              <p className="text-xs text-bo-muted" aria-live="polite">{paused ? q.paused : q.pauseHint}</p>
            </>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
    </section>
  );
}
