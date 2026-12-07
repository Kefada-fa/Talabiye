"use client";

import { waShareLink } from "@/lib/whatsapp";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";

/**
 * Share icon (item pages only): the phone's own share sheet (Web Share
 * API); on computers a small menu with "Copy link" and WhatsApp.
 */
export function ShareButton({ shopName }: { shopName: string }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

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

  if (!/\/p\/[^/]+\/?$/.test(path)) return null;

  // The clean item address (no #section or ?see=…): its link preview shows photo, name, price.
  const url = () => window.location.origin + window.location.pathname;
  const title = () => document.title || shopName;

  async function share() {
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void>; canShare?: (d: ShareData) => boolean };
    const data = { title: title(), url: url() };
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (touch && nav.share) {
      try {
        await nav.share(data);
        return;
      } catch {
        /* cancelled: nothing to do */
        return;
      }
    }
    setOpen(!open);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  }

  const item = "flex min-h-11 w-full items-center gap-2 px-4 text-start text-sm font-semibold hover:bg-sf-bg";
  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        onClick={share}
        aria-label={t.shop.shareTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-11 w-11 items-center justify-center rounded-full border border-sf-border bg-sf-surface text-sf-text hover:border-sf-text"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
        </svg>
      </button>
      {open && (
        <div role="menu" className="absolute end-0 top-full z-30 mt-2 w-52 overflow-hidden rounded-xl border border-sf-border bg-sf-surface py-1 text-sf-text shadow-lg">
          <button type="button" role="menuitem" className={item} onClick={copy}>
            {copied ? t.shop.copied : t.shop.copyLink}
          </button>
          <a role="menuitem" className={item} href={waShareLink(`${title()} ${url()}`)} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
            {t.shop.shareWhatsapp}
          </a>
        </div>
      )}
      <span aria-live="polite" className="sr-only">{copied ? t.shop.copied : ""}</span>
    </div>
  );
}
