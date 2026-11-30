"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The sticky shop header: SOLID theme-surface background (nothing shows
 * through) and a subtle shadow once the page is scrolled.
 */
export function StickyHeader({ className = "", children }: { className?: string; children: React.ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 4);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header
      data-scrolled={scrolled || undefined}
      className={`sticky top-0 z-20 bg-sf-surface transition-shadow duration-200 ${scrolled ? "shadow-[0_2px_14px_rgba(0,0,0,0.10)]" : ""} ${className}`}
    >
      {children}
    </header>
  );
}

/**
 * The shop name in the header. On item pages on narrow phones (≤ 360 px)
 * there isn't room next to language · share · cart:
 *   - shops WITH a logo show the logo only (the name stays for screen readers);
 *   - shops WITHOUT a logo show the name on one line, cut with "…".
 */
export function HeaderName({ name, hasLogo, className }: { name: string; hasLogo: boolean; className: string }) {
  const path = usePathname();
  const itemPage = /\/p\/[^/]+\/?$/.test(path);
  const narrow = itemPage ? (hasLogo ? "max-[361px]:sr-only" : "max-[361px]:line-clamp-1 max-[361px]:break-all") : "";
  return <span className={`${className} ${narrow}`}>{name}</span>;
}
