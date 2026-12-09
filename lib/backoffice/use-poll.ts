"use client";

import { useEffect, useRef } from "react";

/**
 * Runs `fn` now and then every `ms` while `enabled` — ONE timer per screen:
 *   - never starts a new request while the last one is still running (skip),
 *   - pauses while the browser tab is hidden and refreshes once when it's shown again,
 *   - re-renders never restart it (the latest `fn` is kept in a ref).
 * Used by every Live poll (orders, kitchen, tables, "needs you").
 */
export function usePoll(fn: () => Promise<void>, ms: number, enabled = true): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  }, [fn]);

  useEffect(() => {
    if (!enabled) return;
    let busy = false;
    let stopped = false;
    const run = async () => {
      if (busy || stopped || document.hidden) return;
      busy = true;
      try {
        await latest.current();
      } finally {
        busy = false;
      }
    };
    const first = window.setTimeout(run, 0);
    const id = window.setInterval(run, ms);
    const onShow = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [ms, enabled]);
}
