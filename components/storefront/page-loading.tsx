import { t } from "@/lib/i18n";

/**
 * The "page is loading" mark for shop pages (Suspense fallbacks): three pulsing dots, no text on the page.
 * Screen readers hear "Loading…" (aria-label). React swaps it out when the page arrives; in a background tab the
 * swap waits until the tab is on screen, and before this the plain "Loading…" text stayed readable there.
 */
export function PageLoading() {
  return (
    <div role="status" aria-label={t.common.loading} className="flex justify-center gap-2 py-12">
      {[0, 1, 2].map((i) => (
        <span key={i} aria-hidden className="sf-pulse-dot h-2.5 w-2.5 rounded-full bg-sf-muted" style={{ animationDelay: `${i * 0.2}s` }} />
      ))}
    </div>
  );
}
