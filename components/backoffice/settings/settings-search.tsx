"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { findEntry } from "@/lib/settings/search-registry";
import { highlight, recentResults, searchSettings, type SearchContext, type SearchResult } from "@/lib/settings/search";

const S = t.backoffice.settings.search;
const RECENT_KEY = "bo:settings-recent";
const FIND_EVENT = "bo:find";

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}
function saveRecent(ids: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids.slice(0, 5)));
  } catch {
    // private mode: no recent list
  }
}

/**
 * Step 14.5: "Search settings" (Settings home + every section page). Typing lists matching pages, cards and
 * fields (lib/settings/search.ts: typos, Arabic, EN + AR keywords); a result goes to /dashboard/settings/<section>
 * ?find=<id>, where FindHighlighter opens the tab, scrolls and highlights. "/" jumps here, Esc clears / closes.
 * variant "sidebar" = the computer's dark sidebar, above Home (every dashboard page); "page" = Settings pages on a
 * phone (no sidebar there). Only the box that is on screen answers "/".
 * Results are real links, so the "unsaved changes" warning still asks before leaving the page.
 */
export function SettingsSearch({
  variant = "page",
  onDone,
  ...ctx
}: SearchContext & {
  /** sidebar = computer, dark; page = Settings pages on a phone; sheet = the phone top bar's search screen (S14-1). */
  variant?: "page" | "sidebar" | "sheet";
  /** Called after a result is picked or Esc closes it (the phone search screen closes itself). */
  onDone?: () => void;
}) {
  const dark = variant === "sidebar";
  const sheet = variant === "sheet";
  const [q, setQ] = useState("");
  // The phone search screen (mounted only after a tap) opens with the list showing: recent places.
  const [open, setOpen] = useState(variant === "sheet");
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<string[]>(() => (variant === "sheet" ? readRecent() : []));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const { role, restaurantOn } = ctx;

  const results: SearchResult[] = useMemo(
    () => (q.trim() ? searchSettings(q, { role, restaurantOn }) : recentResults(recent, { role, restaurantOn })),
    [q, recent, role, restaurantOn],
  );
  const showingRecent = !q.trim();

  // "/" anywhere (not while typing) → the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      // Only the box that is on screen (the sidebar on a computer, the page box on a phone).
      if (!input.current || input.current.offsetParent === null) return;
      e.preventDefault();
      input.current.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Close when the focus or a tap leaves the box.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const picked = (r: SearchResult, e?: React.MouseEvent) => {
    const ids = [r.entry.id, ...recent.filter((x) => x !== r.entry.id)];
    setRecent(ids);
    saveRecent(ids);
    setOpen(false);
    setQ("");
    onDone?.();
    // Same address again (already on this page with this ?find=) → highlight again without navigating.
    const here = window.location.pathname + window.location.search;
    if (here === r.href) {
      e?.preventDefault();
      window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: r.entry.id }));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (q) setQ("");
      else {
        setOpen(false);
        input.current?.blur();
        onDone?.();
      }
      return;
    }
    if (!results.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      // A real click on the link: the unsaved-changes guard sees it.
      list.current?.querySelectorAll<HTMLAnchorElement>("a")[active]?.click();
    }
  };

  const listId = `${id}-results`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const expanded = open && (results.length > 0 || !!q.trim());

  return (
    <div ref={box} className={dark ? "relative px-3 pb-2" : sheet ? "relative min-w-0 flex-1" : "relative mb-5 max-w-xl md:hidden"}>
      <label htmlFor={`${id}-input`} className="sr-only">{S.label}</label>
      <div
        className={
          dark
            ? "flex items-center gap-2 rounded-xl border border-white/10 bg-bo-sidebar-active px-3 text-white focus-within:border-white/40"
            : "flex items-center gap-2 rounded-xl border border-bo-border bg-white px-3 focus-within:border-bo-accent focus-within:ring-2 focus-within:ring-bo-accent/30"
        }
      >
        <span aria-hidden className={dark ? "text-bo-sidebar-text" : "text-bo-muted"}>⌕</span>
        <input
          ref={input}
          id={`${id}-input`}
          type="search"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && results.length ? optionId(active) : undefined}
          autoComplete="off"
          autoFocus={sheet}
          enterKeyHint="go"
          value={q}
          placeholder={dark ? S.label : S.placeholder}
          maxLength={80}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => {
            setRecent(readRecent());
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
          className={`min-h-11 w-full min-w-0 bg-transparent outline-none ${dark ? "text-[15px] placeholder:text-bo-sidebar-text/80" : "text-base"}`}
        />
        <kbd aria-hidden className={`hidden rounded border px-1.5 text-xs md:inline ${dark ? "border-white/20 text-bo-sidebar-text" : "border-bo-border text-bo-muted"}`}>/</kbd>
      </div>

      {expanded && (
        <div
          className={`absolute top-full z-40 mt-1 overflow-hidden rounded-xl border border-bo-border bg-white text-bo-ink shadow-lg ${
            dark ? "start-3 w-[min(24rem,calc(100vw-2rem))]" : "inset-x-0"
          }`}
        >
          {showingRecent && results.length > 0 && (
            <div className="flex items-center justify-between px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-bo-muted">
              <span>{S.recent}</span>
              <button
                type="button"
                onClick={() => {
                  setRecent([]);
                  saveRecent([]);
                }}
                className="min-h-11 px-2 font-semibold normal-case tracking-normal text-bo-accent"
              >
                {S.clearRecent}
              </button>
            </div>
          )}
          <ul ref={list} id={listId} role="listbox" aria-label={S.label} className={`${sheet ? "max-h-[75vh]" : "max-h-[60vh]"} overflow-y-auto py-1`}>
            {results.map((r, i) => (
              <li key={r.entry.id} id={optionId(i)} role="option" aria-selected={i === active}>
                <Link
                  href={r.href}
                  tabIndex={-1}
                  onClick={(e) => picked(r, e)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex min-h-11 flex-col justify-center px-4 py-2 ${i === active ? "bg-bo-page" : ""}`}
                >
                  <span className="font-semibold text-bo-ink">
                    {highlight(r.title, q).map((p, k) =>
                      p.hit ? <mark key={k} className="rounded bg-bo-attention-bg px-0.5 text-bo-ink">{p.text}</mark> : <span key={k}>{p.text}</span>,
                    )}
                  </span>
                  <span className="text-sm text-bo-muted">
                    {S.kinds[r.kind]} · {r.where}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {!showingRecent && results.length === 0 && <p className="px-4 py-3 text-sm text-bo-muted">{fill(S.none, { q: q.trim() })}</p>}
          {!showingRecent && results.length > 0 && (
            <p className="sr-only" role="status" aria-live="polite">{plural(results.length, S.count)}</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The section page side: ?find=<id> (or the same-page event) → open the tab(s) holding the place, scroll it to the
 * middle of the screen, highlight it ~2.5 s and put the focus on its first input. A field that isn't on screen
 * (e.g. hidden until a switch is on) falls back to its card.
 */
export function FindHighlighter() {
  const params = useSearchParams();
  const pathname = usePathname();
  const find = params.get("find");

  useEffect(() => {
    let timer = 0;
    const go = (id: string) => {
      const entry = findEntry(id);
      if (!entry) return;
      const target = (key: string) => document.querySelector<HTMLElement>(`[data-find="${CSS.escape(key)}"]`);
      let el = target(id);
      // Open every hidden tab panel around it, outermost first.
      const panels: HTMLElement[] = [];
      for (let p = el?.closest<HTMLElement>('[role="tabpanel"][hidden]'); p; p = p.parentElement?.closest<HTMLElement>('[role="tabpanel"][hidden]')) panels.unshift(p);
      if (!el && entry.card) {
        const card = target(entry.card);
        for (let p = card?.closest<HTMLElement>('[role="tabpanel"][hidden]'); p; p = p.parentElement?.closest<HTMLElement>('[role="tabpanel"][hidden]')) panels.unshift(p);
      }
      for (const p of panels) {
        const tab = document.getElementById(p.getAttribute("aria-labelledby") ?? "");
        tab?.click();
      }
      // After React shows the panel(s):
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          el = target(id);
          if (!el || el.offsetParent === null) el = entry.card ? target(entry.card) : el;
          if (!el) return;
          const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
          el.classList.remove("bo-find");
          void el.offsetWidth; // restart the animation
          el.classList.add("bo-find");
          const node = el;
          window.clearTimeout(timer);
          timer = window.setTimeout(() => node.classList.remove("bo-find"), 2600);
          if (node.dataset.find === id && entry.card) {
            node.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select, button[role=switch]")?.focus({ preventScroll: true });
          }
        }),
      );
    };
    if (find) go(find);
    const onEvent = (e: Event) => go(String((e as CustomEvent).detail));
    window.addEventListener(FIND_EVENT, onEvent);
    return () => {
      window.removeEventListener(FIND_EVENT, onEvent);
      window.clearTimeout(timer);
    };
  }, [find, pathname]);

  return null;
}
