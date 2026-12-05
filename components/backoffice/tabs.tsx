"use client";

import { useRef, useState } from "react";

/**
 * Back-office tabs. Every panel stays MOUNTED (only hidden), so switching
 * tabs never loses unsaved changes. A tab with an error shows a red dot, and
 * when errors appear only on other tabs the first one opens by itself.
 *
 * Two ways to use it:
 * - `<Tabs>`: bar + panels together (pages). `urlKey` keeps the open tab in
 *   the address (?tab=…) without reloading the page.
 * - `useTabState` + `<TabBar>` + `<TabPanel>`: when the bar must sit outside
 *   a `<fieldset disabled>` (read-only settings) so staff can still switch.
 */
export type TabDef = { id: string; label: string; count?: number; error?: boolean };

export function useTabState(tabs: TabDef[], initial?: string) {
  const first = tabs[0]?.id ?? "";
  const [active, setActive] = useState(initial && tabs.some((t) => t.id === initial) ? initial : first);
  const current = tabs.some((t) => t.id === active) ? active : first;

  // Errors only on other tabs → open the first tab with an error.
  const errorKey = tabs.filter((t) => t.error).map((t) => t.id).join(",");
  // (adjusted while rendering, the React way, not in an effect)
  const [lastKey, setLastKey] = useState("");
  if (errorKey !== lastKey) {
    setLastKey(errorKey);
    const ids = errorKey.split(",");
    if (errorKey && !ids.includes(current)) setActive(ids[0]);
  }

  return [current, setActive] as const;
}

export function TabBar({
  idBase,
  tabs,
  active,
  onChange,
  label,
}: {
  idBase: string;
  tabs: TabDef[];
  active: string;
  onChange: (id: string) => void;
  label: string;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    let next = -1;
    if (step) next = (i + step + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-2">
      {tabs.map((t, i) => {
        const on = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${idBase}-tab-${t.id}`}
            aria-controls={`${idBase}-panel-${t.id}`}
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
            className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-sm font-semibold ${
              on ? "border-bo-ink bg-bo-ink text-white" : "border-bo-border bg-white text-bo-ink hover:bg-bo-page"
            }`}
          >
            {t.label}
            {t.count !== undefined && t.count > 0 && (
              <span className={`rounded-full px-1.5 text-xs tabular-nums ${on ? "bg-white/20 text-white" : "bg-bo-page text-bo-muted"}`}>{t.count}</span>
            )}
            {t.error && <span aria-hidden className={`h-2 w-2 rounded-full ${on ? "bg-white" : "bg-status-refused-fg"}`} />}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({ idBase, id, active, children }: { idBase: string; id: string; active: string; children: React.ReactNode }) {
  return (
    <div
      role="tabpanel"
      id={`${idBase}-panel-${id}`}
      aria-labelledby={`${idBase}-tab-${id}`}
      hidden={id !== active}
      className="flex min-w-0 flex-col gap-5"
    >
      {children}
    </div>
  );
}

/** Bar + panels in one (pages). */
export function Tabs({
  idBase,
  label,
  tabs,
  initial,
  urlKey,
}: {
  idBase: string;
  label: string;
  tabs: (TabDef & { content: React.ReactNode })[];
  initial?: string;
  /** Keep the open tab in the address bar (?<urlKey>=id). */
  urlKey?: string;
}) {
  const [active, setActive] = useTabState(tabs, initial);
  const change = (id: string) => {
    setActive(id);
    if (!urlKey) return;
    try {
      const url = new URL(window.location.href);
      if (id === tabs[0]?.id) url.searchParams.delete(urlKey);
      else url.searchParams.set(urlKey, id);
      window.history.replaceState(window.history.state, "", url);
    } catch {
      // the address bar simply keeps the old tab
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <TabBar idBase={idBase} label={label} tabs={tabs} active={active} onChange={change} />
      {tabs.map((t) => (
        <TabPanel key={t.id} idBase={idBase} id={t.id} active={active}>
          {t.content}
        </TabPanel>
      ))}
    </div>
  );
}
