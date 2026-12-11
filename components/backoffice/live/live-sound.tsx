"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/lib/i18n";

/*
 * ONE "Start (sound + alerts)" for the whole Live area, remembered on this
 * device. Browsers only allow sound after a tap: when it was turned on
 * before, the first tap anywhere brings the sound back. Three sounds:
 *   order = a new website order        (two high beeps)
 *   round = a first table round to OK  (three rising notes)
 *   bill  = bill asked / waiter called (two low long tones)
 */
export type SoundKind = "order" | "round" | "bill";

const KEY = "bo:live-sound";
const L = t.backoffice.live;

type WakeLock = { release: () => Promise<void> };
type Ctx = { on: boolean; ready: boolean; start: () => Promise<void>; stop: () => void; play: (k: SoundKind) => void };

const SoundContext = createContext<Ctx>({ on: false, ready: false, start: async () => {}, stop: () => {}, play: () => {} });
export const useLiveSound = () => useContext(SoundContext);

const NOTES: Record<SoundKind, { f: number; at: number; len: number }[]> = {
  order: [{ f: 880, at: 0, len: 0.22 }, { f: 880, at: 0.3, len: 0.22 }],
  round: [{ f: 660, at: 0, len: 0.16 }, { f: 880, at: 0.18, len: 0.16 }, { f: 1100, at: 0.36, len: 0.24 }],
  bill: [{ f: 440, at: 0, len: 0.45 }, { f: 440, at: 0.6, len: 0.45 }],
};

function tones(ctx: AudioContext, kind: SoundKind) {
  for (const n of NOTES[kind]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = n.f;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + n.at);
    g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + n.at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + n.at + n.len);
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + n.at);
    o.stop(ctx.currentTime + n.at + n.len + 0.03);
  }
}

const remembered = (): boolean => {
  try {
    return window.localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
};
const remember = (on: boolean) => {
  try {
    if (on) window.localStorage.setItem(KEY, "on");
    else window.localStorage.removeItem(KEY);
  } catch {
    // private window: not remembered
  }
};

async function wake(): Promise<WakeLock | null> {
  try {
    return (await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<WakeLock> } }).wakeLock?.request("screen")) ?? null;
  } catch {
    return null; // not allowed: the screen may sleep
  }
}

export function LiveSoundProvider({ children }: { children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const lock = useRef<WakeLock | null>(null);

  // After the first paint (the server can't know this device's choice).
  useEffect(() => {
    const id = window.setTimeout(() => setOn(remembered()), 0);
    return () => window.clearTimeout(id);
  }, []);

  const unlock = useCallback(async (test: boolean) => {
    try {
      if (!audio.current) {
        const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audio.current = new C();
      }
      await audio.current.resume();
      setReady(audio.current.state === "running");
      // The phone may stop the sound later (screen off, a call…): show "tap for sound" then.
      audio.current.onstatechange = () => setReady(audio.current?.state === "running");
      if (test) tones(audio.current, "order"); // the sound works
    } catch {
      // no sound on this device
    }
    lock.current = await wake();
  }, []);

  // Turned on before: the first tap anywhere brings the sound back.
  useEffect(() => {
    if (!on || ready) return;
    const tap = () => void unlock(false);
    window.addEventListener("pointerdown", tap, { once: true });
    return () => window.removeEventListener("pointerdown", tap);
  }, [on, ready, unlock]);

  // Back on screen (phone unlocked, tab shown): keep the screen awake again and wake the
  // sound up — phones put it to sleep with the screen. If the phone refuses without a tap,
  // "Tap anywhere to turn the sound back on" shows (ready = false) and the next tap fixes it.
  useEffect(() => {
    const again = async () => {
      if (!on || document.visibilityState !== "visible") return;
      lock.current = await wake();
      const a = audio.current;
      if (a && a.state !== "running") {
        try {
          await a.resume();
        } catch {
          // needs a tap
        }
        setReady((a.state as AudioContextState) === "running");
      }
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [on]);

  const value = useMemo<Ctx>(
    () => ({
      on,
      ready,
      start: async () => {
        remember(true);
        setOn(true);
        await unlock(true);
      },
      stop: () => {
        remember(false);
        setOn(false);
        setReady(false);
        void lock.current?.release().catch(() => {});
        lock.current = null;
        void audio.current?.suspend().catch(() => {});
      },
      play: (k) => {
        const a = audio.current;
        if (!on || !a) return;
        if (a.state === "running") tones(a, k);
        // Asleep: try to wake it, then ring (works where the phone allows it without a tap).
        else void a.resume().then(() => { if (a.state === "running") tones(a, k); }).catch(() => {});
      },
    }),
    [on, ready, unlock],
  );

  return <SoundContext.Provider value={value}>{children}</SoundContext.Provider>;
}

/** The Start / on banner at the top of Live. */
export function SoundBar() {
  const s = useLiveSound();
  if (!s.on) {
    return (
      // The text uses the whole box; the button sits under it (phones and computers alike).
      <div className="flex flex-col items-start gap-3 rounded-bo-card border border-bo-attention/60 bg-bo-attention-bg p-3 text-bo-attention-text">
        <p className="text-sm">{L.startHint}</p>
        <button type="button" onClick={() => void s.start()} className="min-h-11 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover">
          {L.start}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {s.ready ? (
        <p className="font-semibold text-bo-muted">● {L.started}</p>
      ) : (
        <p role="status" className="rounded-xl bg-bo-attention-bg px-3 py-2 font-semibold text-bo-attention-text">{L.tapForSound}</p>
      )}
      <button type="button" onClick={s.stop} className="min-h-11 rounded-xl px-2 font-semibold text-bo-accent underline underline-offset-4">
        {L.stop}
      </button>
    </div>
  );
}
