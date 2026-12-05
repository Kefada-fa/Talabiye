"use client";

import { useEffect, useRef, useState } from "react";
import type { PhotoFocus } from "@/components/photo/focused-photo";
import { videoFit, type VideoFit } from "@/lib/storefront/hero";
import { ShopImage } from "./shop-image";

/**
 * The hero's short video, over its photo (the photo always shows first,
 * and the hero looks complete without the video). Plays silently on a
 * loop — NEVER for customers who turned off motion or save data.
 *
 * Shape: when the video's shape is far from the banner's (a tall reel in
 * a wide banner…), the WHOLE video shows in the middle over a blurred,
 * darkened copy of the cover photo (a tiny version: no extra data worth
 * counting). Close shapes fill the banner. Checked again on resize.
 */
export function HeroVideo({ src, poster, posterFocus, stopped = false }: { src: string; poster: string | null; posterFocus?: PhotoFocus; stopped?: boolean }) {
  const [play, setPlay] = useState(false);
  const player = useRef<HTMLVideoElement>(null);

  // The slideshow's pause button stops the video too (and play restarts it).
  useEffect(() => {
    const v = player.current;
    if (!v) return;
    if (stopped) v.pause();
    else v.play().catch(() => {}); // a browser may refuse; the photo still shows
  }, [stopped, play]);
  const [video, setVideo] = useState<{ w: number; h: number } | null>(null);
  const [frame, setFrame] = useState<{ w: number; h: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (reduced || saveData) return;
    const id = window.requestAnimationFrame(() => setPlay(true)); // after the photo has painted
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!play || !el) return;
    const ro = new ResizeObserver(([e]) => setFrame({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [play]);

  if (!play) return null;
  // Until the video's size is known it stays invisible (the photo shows).
  const fit: VideoFit | null = video && frame ? videoFit(video.w, video.h, frame.w, frame.h) : null;
  return (
    <div ref={box} aria-hidden className="absolute inset-0 overflow-hidden">
      {fit === "whole" && poster && (
        // Solid underneath: a blur lets the sharp photo below show through.
        <div className="absolute inset-0 bg-black">
          <div className="absolute inset-0 scale-110 blur-2xl brightness-[0.55]">
            <ShopImage src={poster} focus={posterFocus} alt="" sizes="64px" className="h-full w-full" />
          </div>
        </div>
      )}
      {fit === "whole" && !poster && <div className="absolute inset-0 bg-black/70" />}
      <video
        ref={player}
        src={src}
        poster={poster ?? undefined}
        autoPlay={!stopped}
        muted
        loop
        playsInline
        preload="none"
        onLoadedMetadata={(e) => setVideo({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
        data-fit={fit ?? undefined}
        className={`absolute inset-0 h-full w-full ${fit === "whole" ? "object-contain" : "object-cover"} ${fit ? "" : "opacity-0"}`}
      />
    </div>
  );
}
