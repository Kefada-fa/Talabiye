"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";

/**
 * An item ROW (never a grid): swipe on phones, arrows on computers, and a
 * slow auto-scroll that loops. It pauses on hover / touch / keyboard focus,
 * has a visible Pause / Play button while it moves (WCAG 2.2.2), and never
 * runs for reduced-motion users or when the owner turned it off.
 */
export function RowCarousel({ autoplay, children, label, every = 3500, wide = false }: { autoplay: boolean; children: React.ReactNode; label: string; every?: number; wide?: boolean }) {
  const box = useRef<HTMLUListElement>(null);
  const paused = useRef(false);
  const [edges, setEdges] = useState({ start: true, end: false });
  // Moves by itself (autoplay on, no reduced motion, more than fits) → show Pause / Play.
  const [moving, setMoving] = useState(false);
  const [stopped, setStopped] = useState(false);
  const stoppedRef = useRef(false);
  const toggle = () => { stoppedRef.current = !stoppedRef.current; setStopped(stoppedRef.current); };

  const measure = () => {
    const el = box.current;
    if (!el) return;
    const left = Math.abs(el.scrollLeft);
    setEdges({ start: left < 4, end: left + el.clientWidth >= el.scrollWidth - 4 });
  };

  function step(dir: 1 | -1) {
    const el = box.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === "rtl";
    const card = (el.firstElementChild as HTMLElement | null)?.offsetWidth ?? el.clientWidth / 2;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * (rtl ? -1 : 1) * (card + 12), behavior: reduced ? "auto" : "smooth" });
  }

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    measure();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!autoplay || reduced || el.scrollWidth <= el.clientWidth + 8) return;
    setMoving(true);
    const id = window.setInterval(() => {
      if (paused.current || stoppedRef.current || document.hidden) return;
      const atEnd = Math.abs(el.scrollLeft) + el.clientWidth >= el.scrollWidth - 4;
      if (atEnd) el.scrollTo({ left: 0, behavior: "smooth" }); // loop back to the start
      else step(1);
    }, every);
    return () => window.clearInterval(id);
  }, [autoplay, every]);

  const pause = () => (paused.current = true);
  const resume = () => (paused.current = false);
  // After a swipe, wait a moment, then move on by itself again.
  const later = useRef(0);
  const resumeLater = () => {
    window.clearTimeout(later.current);
    later.current = window.setTimeout(resume, every * 2);
  };
  const arrow =
    "absolute top-[38%] z-10 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-sf-border bg-sf-surface/90 text-xl text-sf-text shadow-md backdrop-blur transition-opacity hover:border-sf-text disabled:pointer-events-none disabled:opacity-0 md:flex";
  return (
    <div className="relative" onMouseEnter={pause} onMouseLeave={resume} onFocusCapture={pause} onBlurCapture={resume} onTouchStart={() => { window.clearTimeout(later.current); pause(); }} onTouchEnd={resumeLater}>
      <ul ref={box} onScroll={measure} aria-label={label} className={`sf-scroller -mx-4 flex gap-3 overflow-x-auto scroll-px-4 px-4 pb-2 ${wide ? "snap-x snap-mandatory" : ""}`}>
        {children}
      </ul>
      <button type="button" aria-label={t.shop.scrollBack} disabled={edges.start} onClick={() => step(-1)} className={`${arrow} start-0 -ms-2 rtl:rotate-180`}>‹</button>
      {moving && (
        <button
          type="button"
          onClick={toggle}
          aria-pressed={stopped}
          className="mt-1 ms-auto flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-sf-muted hover:text-sf-text"
        >
          <span aria-hidden>{stopped ? "▶" : "❚❚"}</span>
          {stopped ? t.shop.slidePlay : t.shop.slidePause}
        </button>
      )}
      <button type="button" aria-label={t.shop.scrollForward} disabled={edges.end} onClick={() => step(1)} className={`${arrow} end-0 -me-2 rtl:rotate-180`}>›</button>
    </div>
  );
}
