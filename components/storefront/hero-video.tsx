"use client";

import { useEffect, useState } from "react";

/**
 * The hero's short video, over its photo (the photo always shows first,
 * and the hero looks complete without the video). Plays silently on a
 * loop — NEVER for customers who turned off motion or save data.
 */
export function HeroVideo({ src, poster }: { src: string; poster: string | null }) {
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (reduced || saveData) return;
    const id = window.requestAnimationFrame(() => setPlay(true)); // after the photo has painted
    return () => window.cancelAnimationFrame(id);
  }, []);
  if (!play) return null;
  return (
    <video
      src={src}
      poster={poster ?? undefined}
      autoPlay
      muted
      loop
      playsInline
      preload="none"
      aria-hidden
      className="absolute inset-0 h-full w-full object-cover"
    />
  );
}
