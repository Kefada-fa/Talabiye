"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";

/**
 * "See it on my shop" (Settings → Page sections): /<shop>?see=<section id>
 * scrolls to that section and outlines it for a moment (a still outline
 * for reduced-motion users).
 *
 * Why the retries: the page streams in, and photos above the section load
 * after it — each one pushes the section down. So we keep re-centring it
 * for a few seconds (until the user scrolls themselves), instead of
 * scrolling once and ending up near the top. The footer's links live in
 * the shop footer, which has its own id ("shop-footer").
 */
export function SectionHighlighter() {
  const params = useSearchParams();
  const id = params.get("see");
  useEffect(() => {
    if (!id || !/^[a-z0-9-]{1,40}$/.test(id)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let userMoved = false;
    let highlighted: HTMLElement | null = null;
    const stopOnUser = () => (userMoved = true);
    window.addEventListener("wheel", stopOnUser, { passive: true });
    window.addEventListener("touchstart", stopOnUser, { passive: true });
    window.addEventListener("keydown", stopOnUser);

    const find = () => document.getElementById(`sec-${id}`) ?? (document.querySelector(`[data-section-id="${id}"]`) as HTMLElement | null);
    const centre = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      const target = window.scrollY + r.top - Math.max(80, (window.innerHeight - r.height) / 2);
      if (Math.abs(window.scrollY - target) > 24) window.scrollTo({ top: Math.max(0, target), behavior: "auto" });
    };

    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      const el = find();
      if (el && !userMoved) {
        centre(el);
        if (!highlighted) {
          highlighted = el;
          el.classList.add("sf-highlight");
          window.setTimeout(() => el.classList.remove("sf-highlight"), reduced ? 4000 : 2600);
        }
      }
      if (tries > 25 || userMoved) window.clearInterval(timer); // ~5 seconds
    }, 200);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("wheel", stopOnUser);
      window.removeEventListener("touchstart", stopOnUser);
      window.removeEventListener("keydown", stopOnUser);
    };
  }, [id]);
  return null;
}
