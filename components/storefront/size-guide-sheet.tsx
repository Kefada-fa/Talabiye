"use client";

import { useEffect, useId, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { guideTitle, type SizeGuide } from "@/lib/storefront/size-guide";

/**
 * "Size guide" link (named after the option: "Ring size guide") that opens
 * a sheet with the seller's table or photo. Bottom sheet on phones, a
 * centred box on computers. Esc / the ✕ / tapping outside closes it.
 * Texts are shown as text, never HTML.
 */
export function SizeGuideLink({ guide, option, photoUrl }: { guide: SizeGuide; option: string | null; photoUrl: string | null }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const title = guideTitle(option);

  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    const back = opener.current;
    return () => {
      window.removeEventListener("keydown", onKey);
      back?.focus();
    };
  }, [open]);

  return (
    <>
      <button ref={opener} type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center text-sm font-semibold text-sf-accent-text underline underline-offset-4">
        {title}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center" role="dialog" aria-modal="true" aria-labelledby={titleId}>
          <button type="button" aria-label={t.product.sizeGuideClose} onClick={() => setOpen(false)} className="absolute inset-0 bg-black/50" />
          <div className="relative flex max-h-[85vh] w-full flex-col gap-4 overflow-y-auto rounded-t-3xl bg-sf-surface p-5 pb-[calc(env(safe-area-inset-bottom)+20px)] text-sf-text shadow-xl md:max-w-xl md:rounded-3xl">
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="font-sf-heading text-xl font-semibold">{title}</h2>
              <button ref={close} type="button" onClick={() => setOpen(false)} aria-label={t.product.sizeGuideClose} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl hover:bg-sf-border/40">
                ✕
              </button>
            </div>
            {guide.kind === "table" ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr>
                      {guide.rows[0].map((c, i) => (
                        <th key={i} scope="col" className="border-b-2 border-sf-border px-3 py-2 text-start font-semibold">{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {guide.rows.slice(1).map((r, i) => (
                      <tr key={i} className="border-b border-sf-border last:border-0">
                        {r.map((c, j) =>
                          j === 0 ? (
                            <th key={j} scope="row" className="px-3 py-2 text-start font-semibold">{c}</th>
                          ) : (
                            <td key={j} className="px-3 py-2 tabular-nums">{c}</td>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : photoUrl ? (
              // The whole photo (never cropped): the seller's own chart.
              // eslint-disable-next-line @next/next/no-img-element -- the shop's own uploaded guide
              <img src={photoUrl} alt={title} className="max-h-[60vh] w-full rounded-xl object-contain" />
            ) : null}
            {guide.note && <p className="text-sm text-sf-muted">{guide.note}</p>}
          </div>
        </div>
      )}
    </>
  );
}
