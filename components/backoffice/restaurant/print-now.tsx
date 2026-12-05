"use client";

import { useEffect } from "react";

/** Opens the print dialog once the ticket is on screen, plus a Print button. */
export function PrintNow({ label }: { label: string }) {
  useEffect(() => {
    const id = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <button type="button" onClick={() => window.print()} className="min-h-11 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover">
      {label}
    </button>
  );
}
