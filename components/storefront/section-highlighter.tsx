"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";

/**
 * "See it on my shop" (Settings → Page sections): /<shop>?see=<section id>
 * scrolls to that section and outlines it for a moment (a still outline
 * for reduced-motion users).
 */
export function SectionHighlighter() {
  const params = useSearchParams();
  const id = params.get("see");
  useEffect(() => {
    if (!id || !/^[a-z0-9-]{1,40}$/.test(id)) return;
    const el = document.getElementById(`sec-${id}`);
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    el.classList.add("sf-highlight");
    const done = window.setTimeout(() => el.classList.remove("sf-highlight"), reduced ? 4000 : 2600);
    return () => window.clearTimeout(done);
  }, [id]);
  return null;
}
