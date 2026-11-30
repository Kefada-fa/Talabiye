"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { t } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n/owner-text";
import { LANG_COOKIE, showLanguageSwitcher } from "@/lib/storefront/shop-language";

const CODE: Record<Lang, string> = { en: "EN", ar: "ع", fr: "FR" };

/** Saves the customer's language for this shop (cookie, 1 year) and reloads the data. */
function useChooseLanguage(cookiePath: string) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const choose = (lang: Lang) => {
    try {
      document.cookie = `${LANG_COOKIE}=${encodeURIComponent(lang)}; path=${cookiePath}; max-age=31536000; samesite=lax`;
    } catch {
      /* cookies blocked: stay in the current language */
    }
    startTransition(() => router.refresh());
  };
  return { choose, pending };
}

/**
 * Header language button: a round 44 px button (globe + "EN" / "ع" / "FR")
 * that opens a small menu. On every shop page; renders NOTHING while the
 * shop offers only one language.
 */
export function LanguageSwitcher({ cookiePath, languages, current }: { cookiePath: string; languages: Lang[]; current: Lang }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const { choose, pending } = useChooseLanguage(cookiePath);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!showLanguageSwitcher({ languages })) return null;
  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t.shop.language}: ${t.shop.languageNames[current]}`}
        disabled={pending}
        onClick={() => setOpen(!open)}
        className="flex h-11 w-11 flex-col items-center justify-center rounded-full border border-sf-border bg-sf-surface text-sf-text hover:border-sf-text"
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
        </svg>
        <span aria-hidden className="text-[10px] font-bold leading-none">{CODE[current]}</span>
      </button>
      {open && (
        <div role="menu" className="absolute end-0 top-full z-30 mt-2 w-44 overflow-hidden rounded-xl border border-sf-border bg-sf-surface py-1 text-sf-text shadow-lg">
          {languages.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={l === current}
              lang={l}
              onClick={() => {
                setOpen(false);
                if (l !== current) choose(l);
              }}
              className={`flex min-h-11 w-full items-center justify-between px-4 text-start text-sm hover:bg-sf-bg ${l === current ? "font-bold" : ""}`}
            >
              {t.shop.languageNames[l]}
              {l === current && <span aria-hidden>✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The small language switch in the footer (a row of language links). */
export function FooterLanguages({ cookiePath, languages, current }: { cookiePath: string; languages: Lang[]; current: Lang }) {
  const { choose, pending } = useChooseLanguage(cookiePath);
  if (!showLanguageSwitcher({ languages })) return null;
  return (
    <div role="group" aria-label={t.shop.language} className="flex flex-wrap gap-1">
      {languages.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          aria-pressed={l === current}
          disabled={pending}
          onClick={() => l !== current && choose(l)}
          className={`inline-flex min-h-11 items-center rounded-full px-3 text-sm ${l === current ? "bg-sf-text font-bold text-sf-bg" : "border border-sf-border"}`}
        >
          {t.shop.languageNames[l]}
        </button>
      ))}
    </div>
  );
}
