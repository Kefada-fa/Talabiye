"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { gameDate, resultText, wheelAngle, type GameSlice, type GameState } from "@/lib/loyalty/game";
import type { PlayResult } from "@/lib/loyalty/game-data";

const T = t.game;
const btn = "inline-flex min-h-11 items-center justify-center rounded-full px-6 py-2 font-semibold";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The game after an order (Loyalty Part 4): "Spin the wheel" / "Scratch your card". The SERVER picks
 * the prize when the button is pressed (play); this only animates it. Reduced motion = the result at once.
 */
export function GamePlay({ initial, play, rewardsHref }: {
  initial: GameState; play: () => Promise<PlayResult>; rewardsHref: string | null;
}) {
  const [state, setState] = useState(initial);
  const [shown, setShown] = useState(initial.played); // the result is visible (after the animation)
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // A play already made shows the wheel where it stopped.
  const [angle, setAngle] = useState(() => (initial.result ? wheelAngle(initial.result.slice, initial.slices.length, 0) : 0));
  const showResult = useCallback(() => setShown(true), []);

  if (!state.played && state.expired) return null;
  const isWheel = state.kind === "wheel";

  function press() {
    setError(null);
    start(async () => {
      const r = await play();
      if (!r.ok) {
        setError(T.errors[r.error]);
        return;
      }
      setState(r.state);
      if (reduced() || !r.state.result) {
        setShown(true);
      } else if (isWheel) {
        setAngle(wheelAngle(r.state.result.slice, r.state.slices.length));
      }
    });
  }

  const res = state.result;
  return (
    <section aria-labelledby="game-title" className="flex flex-col items-center gap-4 rounded-2xl border border-sf-border bg-sf-surface p-5 text-center">
      <h2 id="game-title" className="font-sf-heading text-xl font-semibold">{T.title[isWheel ? "wheel" : "scratch"]}</h2>
      {!state.played && <p className="text-sm text-sf-muted">{fill(T.intro, { date: gameDate(state.playUntil) })}</p>}

      {isWheel ? (
        <Wheel slices={state.slices} angle={angle} onDone={showResult} still={initial.played} win={shown && res ? res.slice : null} />
      ) : (
        state.played && !shown && res ? <ScratchCard text={resultText(res)} onDone={showResult} /> : (
          <div aria-hidden className="grid h-36 w-full max-w-xs place-items-center rounded-2xl bg-sf-accent font-sf-heading text-2xl font-semibold text-sf-on-accent">
            {shown && res ? resultText(res) : "?"}
          </div>
        )
      )}

      {!state.played && (
        <button type="button" onClick={press} disabled={pending} className={`${btn} bg-sf-accent text-sf-on-accent disabled:opacity-60`}>
          {isWheel ? T.spin : T.scratch}
        </button>
      )}
      {error && <p role="alert" className="text-sm font-medium text-sf-accent-text">{error}</p>}

      <div role="status" aria-live="polite" className="flex flex-col items-center gap-1">
        {shown && res && (
          <>
            <p className="font-sf-heading text-lg font-semibold">{resultText(res)}</p>
            {res.kind !== "nothing" && (
              <p className="text-sm text-sf-muted">
                {T.saved}
                {res.expiresAt ? ` · ${fill(T.until, { date: gameDate(res.expiresAt) })}` : ""}
              </p>
            )}
            {res.kind !== "nothing" && rewardsHref && (
              <Link href={rewardsHref} className="mt-1 text-sm font-medium text-sf-accent-text underline underline-offset-4">{T.seeRewards}</Link>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** The wheel: owner's prizes as slices (labels only), pointer on top, turns to the server's slice. */
function Wheel({ slices, angle, onDone, still, win }: {
  slices: GameSlice[]; angle: number; onDone: () => void; still: boolean; win: number | null;
}) {
  const n = Math.max(slices.length, 1);
  const each = 360 / n;
  const fills = ["var(--sf-accent)", "var(--sf-accent-2)", "var(--sf-surface)"];
  const inks = ["var(--sf-on-accent)", "var(--sf-on-accent-2)", "var(--sf-text)"];
  // Never two neighbours the same colour (the last slice touches the first).
  const colour = (i: number) => (n % 3 === 1 && i === n - 1 ? 1 : i % 3);
  const pt = (deg: number, r: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [100 + r * Math.cos(a), 100 + r * Math.sin(a)];
  };
  const ref = useRef<SVGGElement>(null);
  const from = useRef(angle); // where the wheel stands now
  // The spin (Web Animations: no stylesheet needed): ~5 turns that slow down and stop with the pointer on the
  // middle of the server's slice. Started before the browser paints, so the end position never flashes.
  useLayoutEffect(() => {
    const start = from.current;
    from.current = angle;
    if (angle === start || still) return;
    const el = ref.current;
    if (!el || reduced() || typeof el.animate !== "function") { onDone(); return; }
    const anim = el.animate(
      [{ transform: `rotate(${start}deg)` }, { transform: `rotate(${angle}deg)` }],
      { duration: 4800, easing: "cubic-bezier(0.12, 0.6, 0.1, 1)", fill: "forwards" },
    );
    anim.onfinish = () => onDone();
    return () => { anim.onfinish = null; };
  }, [angle, still, onDone]);

  return (
    <div className="relative w-full max-w-72" aria-hidden>
      <svg viewBox="0 0 200 200" className="block w-full drop-shadow">
        <g ref={ref} style={{ transform: `rotate(${angle}deg)`, transformOrigin: "100px 100px" }}>
          {slices.map((s, i) => {
            const [x1, y1] = pt(i * each, 96);
            const [x2, y2] = pt((i + 1) * each, 96);
            const mid = i * each + each / 2;
            const [tx, ty] = pt(mid, 60);
            const label = s.label.length > 12 ? `${s.label.slice(0, 11)}…` : s.label;
            return (
              <g key={s.id}>
                <path
                  d={n === 1 ? "M100 4 A96 96 0 1 1 99.99 4 Z" : `M100 100 L${x1} ${y1} A96 96 0 ${each > 180 ? 1 : 0} 1 ${x2} ${y2} Z`}
                  fill={fills[colour(i)]}
                  stroke={win === i ? "var(--sf-text)" : "var(--sf-border)"}
                  strokeWidth={win === i ? 3 : 0.75}
                />
                <text
                  x={tx} y={ty} fill={inks[colour(i)]} fontSize={n > 8 ? 8 : 10} fontWeight={600} textAnchor="middle" dominantBaseline="middle"
                  transform={`rotate(${mid > 180 ? mid + 90 : mid - 90} ${tx} ${ty})`}
                >
                  {label}
                </text>
              </g>
            );
          })}
          <circle cx="100" cy="100" r="11" fill="var(--sf-surface)" stroke="var(--sf-border)" />
        </g>
        <path d="M92 0 L108 0 L100 16 Z" fill="var(--sf-text)" />
      </svg>
    </div>
  );
}

/** The scratch card: the server's result under a cover the customer rubs off (or "Show my prize"). */
function ScratchCard({ text, onDone }: { text: string; onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const moves = useRef(0);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) { onDone(); return; }
    const box = c.getBoundingClientRect();
    c.width = Math.round(box.width);
    c.height = Math.round(box.height);
    ctx.fillStyle = getComputedStyle(c).getPropertyValue("--sf-muted").trim() || "#888";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = getComputedStyle(c).getPropertyValue("--sf-surface").trim() || "#fff";
    ctx.font = "600 16px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(T.scratchHint, c.width / 2, c.height / 2);
  }, [onDone]);

  function rub(ev: React.PointerEvent<HTMLCanvasElement>) {
    if (ev.pointerType === "mouse" && ev.buttons !== 1) return;
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const r = c.getBoundingClientRect();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(ev.clientX - r.left, ev.clientY - r.top, 22, 0, Math.PI * 2);
    ctx.fill();
    if (++moves.current % 8 === 0) {
      const px = ctx.getImageData(0, 0, c.width, c.height).data;
      let clear = 0;
      for (let i = 3; i < px.length; i += 4 * 16) if (px[i] === 0) clear++;
      if (clear / (px.length / (4 * 16)) > 0.45) onDone();
    }
  }

  return (
    <div className="flex w-full flex-col items-center gap-2">
      <div className="relative h-36 w-full max-w-xs overflow-hidden rounded-2xl bg-sf-accent">
        <div className="grid h-full place-items-center px-3 font-sf-heading text-2xl font-semibold text-sf-on-accent">{text}</div>
        <canvas
          ref={canvas}
          aria-hidden
          className="absolute inset-0 h-full w-full cursor-pointer touch-none"
          onPointerDown={rub}
          onPointerMove={rub}
        />
      </div>
      <button type="button" onClick={onDone} className="min-h-11 text-sm font-medium text-sf-accent-text underline underline-offset-4">
        {T.showPrize}
      </button>
    </div>
  );
}
