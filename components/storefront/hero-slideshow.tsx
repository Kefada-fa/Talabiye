"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fill, t } from "@/lib/i18n";
import type { PhotoFocus } from "@/components/photo/focused-photo";
import { HERO_SLIDE_MS, HERO_VIDEO_SLIDE_MS, nextSlide, wholeRatio } from "@/lib/storefront/hero";
import { ShopImage } from "./shop-image";
import { HeroVideo } from "./hero-video";

export type HeroSlideView = { src: string | null; focus: PhotoFocus; video?: string | null };

/**
 * The hero's photos (and video) as a slideshow. One shared label /
 * headline / button sits over every slide (children).
 *   - autoplay every ~5 s (the video slide a bit longer), loops;
 *   - pauses while touched, hovered or focused, and with the pause button;
 *   - swipe on phones, arrows on computers, dots at the bottom (count +
 *     current);
 *   - reduced motion: no autoplay, no animation;
 *   - only the first slide loads right away (speed).
 * One slide = a still hero (no controls).
 */
export function HeroSlideshow({
  slides,
  alt,
  frameClass,
  frameStyle,
  measure = false,
  children,
}: {
  /** "Whole photo" with an older photo (size not saved): measure photo 1 and use its shape. */
  measure?: boolean;
  slides: HeroSlideView[];
  alt: string;
  frameClass: string;
  frameStyle?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [touchedAt, setTouchedAt] = useState(0);
  const [stopped, setStopped] = useState(false); // the pause button
  const [reduced, setReduced] = useState(false);
  const [measured, setMeasured] = useState<string | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const many = slides.length > 1;
  const h = t.shop.hero;

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const src = slides[0]?.src;
    if (!measure || !src) return;
    const img = new Image();
    img.onload = () => img.naturalWidth && img.naturalHeight && setMeasured(wholeRatio(img.naturalWidth, img.naturalHeight));
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [measure, slides]);

  const go = useCallback((to: number) => setIndex(nextSlide(to, slides.length)), [slides.length]);

  // Autoplay (never with reduced motion, while paused, or with one slide).
  const paused = stopped || hovered || focused || reduced || !many;
  useEffect(() => {
    if (paused) return;
    const wait = slides[index]?.video ? HERO_VIDEO_SLIDE_MS : HERO_SLIDE_MS;
    // After a touch, wait a full slide before moving on.
    const extra = Math.max(0, touchedAt + HERO_SLIDE_MS - Date.now());
    const id = window.setTimeout(() => setIndex((i) => nextSlide(i + 1, slides.length)), wait + extra);
    return () => window.clearTimeout(id);
  }, [paused, index, slides, touchedAt]);

  function onDown(e: React.PointerEvent) {
    start.current = { x: e.clientX, y: e.clientY };
    setTouchedAt(Date.now());
  }
  function onUp(e: React.PointerEvent) {
    const s = start.current;
    start.current = null;
    if (!s || !many) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - s.y)) {
      // Swipe left = next (mirrored for right-to-left pages).
      const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
      go(index + ((dx < 0) !== rtl ? 1 : -1));
    }
  }

  return (
    <div
      role={many ? "region" : undefined}
      aria-roledescription={many ? h.carousel : undefined}
      aria-label={many ? alt || h.carousel : undefined}
      className={`sf-hero relative isolate w-full touch-pan-y overflow-hidden ${frameClass}`}
      style={measured ? ({ ...frameStyle, "--hero-ratio": measured } as React.CSSProperties) : frameStyle}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={onDown}
      onPointerUp={onUp}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocused(false)}
    >
      {slides.map((s, i) => {
        const on = i === index;
        return (
          <div
            key={i}
            aria-hidden={!on}
            aria-roledescription={many ? h.slide : undefined}
            aria-label={many ? fill(h.slideOf, { n: i + 1, total: slides.length }) : undefined}
            className={`absolute inset-0 ${reduced ? "" : "transition-[opacity,transform] duration-700 ease-out"} ${on ? "z-[1] translate-x-0 opacity-100" : "pointer-events-none translate-x-[3%] opacity-0 rtl:-translate-x-[3%]"}`}
          >
            <ShopImage src={s.src} focus={s.focus} alt={i === 0 ? alt : ""} sizes="(min-width: 1200px) 1200px, 100vw" preload={i === 0} className="absolute inset-0 h-full w-full" />
            {s.video && on && <HeroVideo src={s.video} poster={s.src} posterFocus={s.focus} stopped={stopped} />}
          </div>
        );
      })}

      {/* One label / headline / button over every slide. */}
      <div className="absolute inset-0 z-[2]">{children}</div>

      {many && (
        <>
          <button type="button" onClick={() => go(index - 1)} aria-label={h.previous} className="absolute start-3 top-1/2 z-[3] hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-xl text-white backdrop-blur hover:bg-black/60 md:flex">
            <span aria-hidden className="rtl:rotate-180">‹</span>
          </button>
          <button type="button" onClick={() => go(index + 1)} aria-label={h.next} className="absolute end-3 top-1/2 z-[3] hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-xl text-white backdrop-blur hover:bg-black/60 md:flex">
            <span aria-hidden className="rtl:rotate-180">›</span>
          </button>
          <div className="absolute inset-x-0 bottom-2 z-[3] flex items-center justify-center gap-1">
            {slides.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => go(i)}
                aria-label={fill(h.slideOf, { n: i + 1, total: slides.length })}
                aria-current={i === index ? "true" : undefined}
                className="flex h-8 w-8 items-center justify-center"
              >
                <span aria-hidden className={`block h-2 rounded-full bg-white shadow ${i === index ? "w-5" : "w-2 opacity-60"} ${reduced ? "" : "transition-all"}`} />
              </button>
            ))}
            {!reduced && (
              <button type="button" onClick={() => setStopped(!stopped)} aria-label={stopped ? h.play : h.pause} className="ms-1 flex h-8 w-8 items-center justify-center text-xs text-white [text-shadow:0_1px_2px_rgba(0,0,0,.5)]">
                <span aria-hidden>{stopped ? "▶" : "❚❚"}</span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
