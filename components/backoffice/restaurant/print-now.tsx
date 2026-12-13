"use client";

import { useEffect } from "react";

/** Opens the print dialog once the ticket is on screen (unless auto = false), plus a Print button. */
export function PrintNow({ label, auto = true }: { label: string; auto?: boolean }) {
  useEffect(() => {
    // The print popup's preview (?preview=1) prints from its own Print button.
    if (!auto || new URLSearchParams(window.location.search).get("preview") === "1") return;
    const id = window.setTimeout(() => window.print(), 300);
    return () => window.clearTimeout(id);
  }, [auto]);
  return (
    <button type="button" onClick={() => window.print()} className="min-h-11 rounded-xl bg-bo-accent px-4 font-semibold text-white hover:bg-bo-accent-hover">
      {label}
    </button>
  );
}
