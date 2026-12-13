"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n";

/*
 * Printing in the back office WITHOUT a new tab: every sheet page (pickup / run sheet, receipt, kitchen
 * ticket(s), table check, QR sheet, collection) opened with ?sheet=1 shows ONLY the sheet (AppShell).
 *   - PrintButton → an in-page popup with the sheet (frame) + Print / Close; Print prints that frame.
 *   - printSilently(url) → automatic prints (kitchen ticket on confirm): a hidden frame that prints
 *     itself (PrintNow), so the print dialog opens on the same page.
 * A browser that can't print from a frame (some in-app browsers) opens the sheet page instead.
 */
const P = t.backoffice.print;

/** The sheet-only address of a back-office page (+ preview = don't print by itself). */
export function sheetUrl(href: string, preview = false): string {
  const u = new URL(href, "http://x");
  u.searchParams.set("sheet", "1");
  if (preview) u.searchParams.set("preview", "1");
  return u.pathname + u.search;
}

/** In-app browsers (Instagram, Facebook, TikTok, Android web views) usually can't print from a frame. */
function framePrintBlocked(): boolean {
  if (typeof navigator === "undefined") return false;
  return /FBAN|FBAV|Instagram|Line\/|TikTok|Snapchat|; wv\)/i.test(navigator.userAgent);
}

function openSheetPage(href: string) {
  window.open(sheetUrl(href), "_blank", "noopener");
}

/** Automatic print (no popup): a hidden frame loads the sheet, which opens the print dialog itself. */
export function printSilently(href: string) {
  if (framePrintBlocked()) return openSheetPage(href);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;inset-inline-end:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
  frame.src = sheetUrl(href);
  document.body.appendChild(frame);
  // Gone after a while (the print dialog keeps its own copy).
  window.setTimeout(() => frame.remove(), 60_000);
}

/** "Print …": opens the in-page print popup for this sheet. Looks like the link / button it replaces. */
export function PrintButton({ href, label, className }: { href: string; label: React.ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => (framePrintBlocked() ? openSheetPage(href) : setOpen(true))}>
        {label}
      </button>
      {open && <PrintPopup href={href} onClose={() => setOpen(false)} />}
    </>
  );
}

function PrintPopup({ href, onClose }: { href: string; onClose: () => void }) {
  const titleId = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      html.style.overflow = before;
    };
  }, [onClose]);

  function print() {
    const win = frame.current?.contentWindow;
    try {
      if (!win) throw new Error("no frame");
      win.focus();
      win.print();
    } catch {
      setFailed(true);
      openSheetPage(href);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-black/50 p-2 sm:p-6" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="mx-auto flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-bo-card shadow-xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-bo-border p-3">
          <h2 id={titleId} className="me-auto font-bo-heading text-lg font-semibold">{P.title}</h2>
          <button type="button" onClick={print} disabled={!ready}
            className="min-h-11 rounded-xl bg-bo-accent px-5 font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-60">
            {ready ? P.print : P.loading}
          </button>
          <button ref={closeBtn} type="button" onClick={onClose} className="min-h-11 rounded-xl border border-bo-border bg-white px-4 font-semibold hover:bg-bo-page">
            {P.close}
          </button>
        </div>
        {failed && <p role="alert" className="bg-bo-attention-bg p-2 text-sm">{P.failed}</p>}
        <iframe
          ref={frame}
          src={sheetUrl(href, true)}
          title={P.title}
          onLoad={() => setReady(true)}
          className="min-h-0 w-full flex-1 bg-white"
        />
      </div>
    </div>,
    document.body,
  );
}
