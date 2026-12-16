"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Shows an A4 / 80 mm sheet at its real size on a computer and shrunk to the screen's width on a phone (CSS zoom keeps
 * the layout and the text crisp). Nothing is cut and there is no sideways scrolling.
 */
export function FitSheet({ children }: { children: React.ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(1);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const fit = () => {
      // On-screen width ÷ the zoom in use = the sheet's own width.
      const natural = i.getBoundingClientRect().width / zoomRef.current;
      if (!(natural > 0)) return;
      const next = Math.min(1, o.clientWidth / natural);
      if (Math.abs(next - zoomRef.current) > 0.005) {
        zoomRef.current = next;
        setZoom(next);
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(o);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} className="w-full overflow-hidden">
      <div ref={inner} className="mx-auto w-fit shadow-sm" style={{ zoom }}>
        {children}
      </div>
    </div>
  );
}
