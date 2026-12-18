"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, plural, t } from "@/lib/i18n";
import { emailWaitersAction, markNotifiedAction } from "@/app/dashboard/back-in-stock/actions";
import { backInStockMessage } from "@/lib/stock/waits";
import { waLink } from "@/lib/whatsapp";
import type { WaitGroup } from "@/lib/stock/waits-data";

const B = t.backoffice.backInStock;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:opacity-50";
const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", day: "numeric", month: "short" });

/** One item (+ option) that is back: WhatsApp each customer, tick "Notified", or email the ones with an account. */
export function BackGroup({ g, shop, link }: { g: WaitGroup; shop: string; link: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const withEmail = g.waiting.filter((w) => w.email).length;
  const run = (fn: () => Promise<{ ok: true; n: number } | { ok: false; error: string }>, okText?: (n: number) => string) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? (okText ? { ok: true, text: okText(r.n) } : null) : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {g.waiting.map((w) => (
          <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bo-page px-3 py-2 text-sm">
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold" dir="auto">{w.person ? <a href={`/dashboard/customers/${w.person}`} className="underline underline-offset-4">{w.name ?? B.noName}</a> : w.name ?? B.noName}</span>
              <span className="text-bo-muted"><span dir="ltr">{w.phone ?? B.noPhone}</span>{w.email ? ` · ${w.email}` : ""} · {fill(B.asked, { date: day.format(Date.parse(w.at)) })}</span>
            </span>
            <span className="flex flex-wrap gap-2">
              {w.wa && (
                <a className={`${btn} bg-[#1f7a43] text-white`} target="_blank" rel="noopener noreferrer"
                  href={waLink(w.wa, backInStockMessage({ lang: w.lang, shop, item: g.name, option: g.option, link, name: w.name }))}>{B.whatsapp}</a>
              )}
              <button type="button" disabled={busy} onClick={() => run(() => markNotifiedAction([w.id]))} className={`${btn} border border-bo-border bg-bo-card hover:border-bo-accent`}>✓ {B.notified}</button>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {withEmail > 0 && (
          <button type="button" disabled={busy} onClick={() => run(() => emailWaitersAction(g.productId, g.variantId), (n) => plural(n, B.emailed))}
            className={`${btn} bg-bo-accent text-white hover:bg-bo-accent-hover`}>{plural(withEmail, B.email)}</button>
        )}
        {g.waiting.length > 1 && (
          <button type="button" disabled={busy} onClick={() => run(() => markNotifiedAction(g.waiting.map((w) => w.id)))}
            className={`${btn} border border-bo-border bg-bo-card hover:border-bo-accent`}>{B.allNotified}</button>
        )}
      </div>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "" : "text-status-refused-fg"}`}>{msg.text}</p>}
    </div>
  );
}
