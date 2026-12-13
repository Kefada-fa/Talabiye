"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { loyaltyAdjustAction, loyaltyCustomersAction, loyaltyHistoryAction } from "@/app/dashboard/settings/loyalty-actions";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import { progressText, rewardLabel, rewardsMessage, type LoyaltyCustomer, type LoyaltyCustomers, type LoyaltyHistory } from "@/lib/loyalty/customers";
import { waLink } from "@/lib/whatsapp";
import { inputClass, Note, primaryButton, secondaryButton } from "./kit";

/*
 * Settings → Loyalty → "Customers with rewards" (Part 3). Members see the list (ready rewards first),
 * search + "Only customers with ready rewards", Message on WhatsApp (the customer's language) and
 * History. OWNERS also get Adjust (+ / − with a reason). The database checks everything again.
 */
const L = t.backoffice.loyalty.customers;
const day = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Beirut" });
const when = new Intl.DateTimeFormat(t.locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
const smallButton = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-white px-3 text-sm font-semibold text-bo-ink hover:bg-bo-page";

export function LoyaltyCustomersTab({ isOwner, shopName, accountLink }: { isOwner: boolean; shopName: string; accountLink: string }) {
  const [readyOnly, setReadyOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [data, setData] = useState<LoyaltyCustomers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<LoyaltyCustomer | null>(null);
  const [adjusting, setAdjusting] = useState<LoyaltyCustomer | null>(null);
  const asked = useRef(0);

  const load = useCallback(async (ready: boolean, q: string) => {
    const n = ++asked.current;
    setLoading(true);
    const r = await loyaltyCustomersAction(ready, q);
    if (n !== asked.current) return; // a newer search is on its way
    setLoading(false);
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else setError(r.error);
  }, []);

  // First load + every change (search waits until typing pauses).
  useEffect(() => {
    const id = window.setTimeout(() => void load(readyOnly, search), search ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [load, readyOnly, search]);

  const list = data?.customers ?? [];
  return (
    <section className="flex flex-col gap-4 rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
      <div>
        <h2 className="font-bo-heading text-xl font-semibold">{t.backoffice.loyalty.tabs.customers}</h2>
        <p className="mt-1 text-sm text-bo-muted">{L.intro}</p>
      </div>
      {data?.kind === "off" && <Note tone="warning">{L.off}</Note>}

      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <label className="flex-1">
          <span className="sr-only">{L.search}</span>
          <input type="search" className={inputClass} placeholder={L.search} value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={readyOnly} onChange={(e) => setReadyOnly(e.target.checked)} />
          {L.readyOnly}
        </label>
      </div>

      {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm font-semibold text-status-refused-fg">{error}</p>}
      {!data && loading && <p className="text-sm text-bo-muted">{L.loading}</p>}
      {data && list.length === 0 && <p className="text-sm text-bo-muted">{search || readyOnly ? L.noneFound : L.none}</p>}

      <ul className={`flex flex-col gap-3 ${loading && data ? "opacity-60" : ""}`} aria-busy={loading}>
        {list.map((c) => {
          const name = c.name ?? L.noName;
          const progress = data ? progressText(c, data.kind, data.perCard) : null;
          const message = data ? rewardsMessage(c, { shop: shopName, kind: data.kind, perCard: data.perCard, link: accountLink }) : "";
          return (
            <li key={c.id} className="flex flex-col gap-3 rounded-2xl border border-bo-border p-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{name}</p>
                <p className="break-all text-sm text-bo-muted" dir="ltr">{c.email}</p>
                <p className="text-sm text-bo-muted" dir="ltr">{c.phone ?? L.noPhone}</p>
                <p className="mt-2 flex flex-wrap gap-2 text-sm">
                  {c.ready > 0 && (
                    <span className="rounded-full bg-status-paid-bg px-3 py-1 font-semibold text-status-paid-fg">
                      {plural(c.ready, L.ready)}
                      {c.readyValue > 0 && ` · ${fill(L.worth, { amount: formatPrice(c.readyValue) })}`}
                    </span>
                  )}
                  {progress && <span className="rounded-full bg-bo-page px-3 py-1 font-semibold">{progress}</span>}
                </p>
                {c.rewards.length > 0 && <p className="mt-1 text-sm">{c.rewards.map((r) => rewardLabel(r)).join(", ")}</p>}
                <p className="mt-1 text-xs text-bo-muted">
                  {plural(c.orders, L.orders)}
                  {c.lastOrderAt && ` · ${fill(L.lastOrder, { date: day.format(Date.parse(c.lastOrderAt)) })}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 md:justify-end">
                {c.phone && (
                  <a href={waLink(c.phone, message)} target="_blank" rel="noopener noreferrer" className={`${smallButton} border-bo-accent text-bo-accent`}>
                    {L.whatsapp}
                  </a>
                )}
                <button type="button" className={smallButton} onClick={() => setHistory(c)}>{L.history}</button>
                {isOwner && data && data.kind !== "off" && (
                  <button type="button" className={smallButton} onClick={() => setAdjusting(c)}>{L.adjust}</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {list.length >= 300 && <p className="text-sm text-bo-muted">{L.first300}</p>}

      {history && <HistoryDialog customer={history} onClose={() => setHistory(null)} />}
      {adjusting && data && (
        <AdjustDialog
          customer={adjusting}
          unit={data.kind === "points" ? "point" : "stamp"}
          perCard={data.perCard}
          onClose={() => setAdjusting(null)}
          onSaved={() => {
            setAdjusting(null);
            void load(readyOnly, search);
          }}
        />
      )}
    </section>
  );
}

/** A centred window (bottom sheet on phones): Esc / ✕ / tap outside closes; focus stays inside. */
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("[data-autofocus], input, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key !== "Tab" || !panel.current) return;
      const els = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), textarea")];
      if (!els.length) return;
      if (e.shiftKey && document.activeElement === els[0]) {
        e.preventDefault();
        els[els.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === els[els.length - 1]) {
        e.preventDefault();
        els[0].focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      back?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center" role="presentation">
      <button type="button" tabIndex={-1} aria-label={L.close} onClick={onClose} className="absolute inset-0 h-full w-full cursor-default bg-black/40" />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={id}
        className="relative flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-bo-card shadow-2xl md:max-w-lg md:rounded-3xl">
        <div className="flex items-center justify-between gap-3 border-b border-bo-border px-5 py-3">
          <h3 id={id} className="min-w-0 font-bo-heading text-lg font-semibold [overflow-wrap:anywhere]">{title}</h3>
          <button type="button" onClick={onClose} aria-label={L.close} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl hover:bg-bo-page">×</button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

function HistoryDialog({ customer, onClose }: { customer: LoyaltyCustomer; onClose: () => void }) {
  const [h, setH] = useState<LoyaltyHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loyaltyHistoryAction(customer.id).then((r) => {
      if (!live) return;
      if (r.ok) setH(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [customer.id]);
  return (
    <Dialog title={fill(L.historyTitle, { name: customer.name ?? customer.email })} onClose={onClose}>
      {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}
      {!h && !error && <p className="text-sm text-bo-muted">{L.loading}</p>}
      {h && (
        <div className="flex flex-col gap-5">
          <div>
            <h4 className="mb-2 text-xs font-bold uppercase text-bo-muted">{L.rewardsTitle}</h4>
            {h.rewards.length === 0 ? <p className="text-sm text-bo-muted">{L.noHistory}</p> : (
              <ul className="flex flex-col gap-2 text-sm">
                {h.rewards.map((r, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 rounded-xl bg-bo-page px-3 py-2">
                    <span className="font-semibold">{rewardLabel(r)}</span>
                    <span className="text-bo-muted">
                      {L.states[r.state as keyof typeof L.states] ?? r.state}
                      {r.order && ` · ${fill(L.orderRef, { n: r.order })}`}
                      {r.state === "used" && r.usedAmount ? ` · ${fill(L.usedOn, { amount: formatPrice(r.usedAmount) })}` : ""}
                      {r.state === "ready" && r.expiresAt ? ` · ${fill(L.until, { date: day.format(Date.parse(r.expiresAt)) })}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="mb-2 text-xs font-bold uppercase text-bo-muted">{L.linesTitle}</h4>
            {h.lines.length === 0 ? <p className="text-sm text-bo-muted">{L.noHistory}</p> : (
              <ul className="flex flex-col gap-2 text-sm">
                {h.lines.map((l, i) => {
                  const qty = l.qty === 0 ? "" : `${l.qty > 0 ? "+" : "−"}${plural(Math.abs(l.qty), L.units[l.unit])}`;
                  const reason = l.kind === "skip" && l.reason ? L.skipReasons[l.reason as keyof typeof L.skipReasons] ?? null : l.kind === "adjust" ? l.reason : null;
                  return (
                    <li key={i} className="flex flex-col gap-0.5 border-b border-bo-border pb-2 last:border-0">
                      <span className="flex flex-wrap justify-between gap-2">
                        <span className="font-semibold">{L.kinds[l.kind as keyof typeof L.kinds] ?? l.kind} {qty && <span className="tabular-nums">{qty}</span>}</span>
                        <span className="text-xs text-bo-muted">{when.format(Date.parse(l.at))}</span>
                      </span>
                      <span className="text-bo-muted">
                        {[
                          reason,
                          l.order ? fill(L.orderRef, { n: l.order }) : l.table ? L.tableRef : null,
                          l.by ? fill(L.byWho, { name: l.by }) : null,
                          fill(L.balance, { n: l.balance }),
                        ].filter(Boolean).join(" · ")}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function AdjustDialog({ customer, unit, perCard, onClose, onSaved }: {
  customer: LoyaltyCustomer; unit: "stamp" | "point"; perCard: number; onClose: () => void; onSaved: () => void;
}) {
  const [sign, setSign] = useState<1 | -1>(1);
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const have = unit === "stamp" ? customer.stamps : customer.points;
  const n = Number(qty);
  const ok = Number.isInteger(n) && n > 0 && n <= 10000 && reason.trim().length >= 3 && (sign > 0 || n <= have);
  return (
    <Dialog title={fill(L.adjustTitle, { name: customer.name ?? customer.email })} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          const r = await loyaltyAdjustAction(customer.id, sign * n, reason);
          setBusy(false);
          if (r.ok) onSaved();
          else setError(r.error ?? L.error);
        }}
      >
        <p className="text-sm font-semibold">
          {fill(L.adjustNow, { value: unit === "stamp" ? fill(L.stamps, { n: have, of: perCard }) : plural(have, L.points) })}
        </p>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={L.adjustQty[unit]}>
          {([1, -1] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={sign === v} onClick={() => setSign(v)}
              className={`min-h-11 rounded-xl border px-3 text-sm font-semibold ${sign === v ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-white"}`}>
              {v > 0 ? `+ ${L.adjustAdd}` : `− ${L.adjustRemove}`}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {L.adjustQty[unit]}
          <input className={inputClass} type="number" inputMode="numeric" min={1} max={sign > 0 ? 10000 : have} step={1} value={qty} onChange={(e) => setQty(e.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {L.adjustReason}
          <input className={inputClass} maxLength={200} value={reason} placeholder={L.adjustReasonHint} onChange={(e) => setReason(e.target.value)} required />
        </label>
        {unit === "stamp" && sign > 0 && <p className="text-xs text-bo-muted">{L.adjustFillsCard}</p>}
        {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={onClose}>{L.close}</button>
          <button type="submit" className={primaryButton} disabled={!ok || busy}>{L.adjustSave}</button>
        </div>
      </form>
    </Dialog>
  );
}
