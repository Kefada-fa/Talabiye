"use client";

import { waLink } from "@/lib/whatsapp";
import { usePathname } from "next/navigation";
import { t } from "@/lib/i18n";

/**
 * Round WhatsApp button: fixed at the bottom-END corner (bottom-left in
 * Arabic), always ABOVE the product page's sticky add-to-cart bar (that
 * bar sets --sf-bar to its height), hidden on checkout. Shown only when
 * the shop turned it on and has a WhatsApp number.
 */
export function FloatingWhatsApp({ number }: { number: string }) {
  const path = usePathname();
  // Hidden on checkout, the review page (it would cover the form and its counter) and the private invoice
  // (it would cover the Amount column on phones).
  if (/\/checkout\/?$/.test(path) || /\/review\/[^/]+\/?$/.test(path) || /\/invoice\/[^/]+\/?$/.test(path)) return null;
  return (
    <a
      href={waLink(number)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t.shop.floatingWhatsapp}
      className="sf-wa-float fixed end-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-sf-accent text-sf-on-accent shadow-lg ring-2 ring-sf-bg transition-transform hover:scale-105 md:end-6"
      style={{ bottom: "calc(1rem + var(--sf-bar, 0px) + env(safe-area-inset-bottom, 0px))" }}
    >
      <WhatsAppIcon className="h-7 w-7" />
    </a>
  );
}

/**
 * Menu theme: the small header button. It shows only while the menu says
 * so (html[data-wa="header"]: the "View order" bar is up or the dish list
 * is on screen) — the floating button hides then, so it never covers "+".
 */
export function HeaderWhatsApp({ number }: { number: string }) {
  return (
    <a
      href={waLink(number)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t.shop.floatingWhatsapp}
      className="sf-wa-head h-11 w-11 shrink-0 items-center justify-center rounded-full border border-sf-border bg-sf-surface text-sf-text"
    >
      <WhatsAppIcon className="h-5 w-5" />
    </a>
  );
}

function WhatsAppIcon({ className }: { className: string }) {
  return (
      <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
        <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.4.8 3.2.6a2.8 2.8 0 0 0 1.8-1.3 2.3 2.3 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />
      </svg>
  );
}
