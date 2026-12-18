"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, plural, t } from "@/lib/i18n";
import { linkCustomerAction, searchCustomersAction, unlinkCustomerAction } from "@/app/dashboard/customers/actions";
import type { CustomerRecord, CustomerSuggestion } from "@/lib/customers/data";

const T = t.backoffice.customers;
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:opacity-50";
const ghost = `${btn} border border-bo-border bg-bo-card hover:border-bo-accent`;
const recordText = (r: { phone: string | null; email: string | null }) =>
  r.email ? fill(T.recordEmail, { email: r.email }) : fill(T.recordPhone, { phone: r.phone ?? "—" });

type Pick = { id: string; label: string };

/**
 * Step 14.2: the customer's phone / email records (Unlink), "Maybe the same person" (never linked by itself) and
 * "Link with another customer" (search). Asks inside the page before linking / unlinking.
 */
export function CustomerLinks({ personId, records, suggestions, canLink }: {
  personId: string; records: CustomerRecord[]; suggestions: CustomerSuggestion[]; canLink: boolean;
}) {
  const router = useRouter();
  const [ask, setAsk] = useState<{ kind: "link" | "unlink"; pick: Pick } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Awaited<ReturnType<typeof searchCustomersAction>>>([]);
  const mine = new Set(records.map((r) => r.id));

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      void searchCustomersAction(text).then((rows) => { if (live) setFound(rows); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);

  const run = () => {
    if (!ask) return;
    setError(null);
    start(async () => {
      const r = ask.kind === "link" ? await linkCustomerAction(personId, ask.pick.id) : await unlinkCustomerAction(ask.pick.id);
      if (!r.ok) { setError(r.error); return; }
      setAsk(null);
      setQ("");
      // Linking may make the other one the main record; unlinking the opened record keeps you on the group.
      // (The action already refreshed this page: S14-1.)
      const target = ask.kind === "link" ? r.head : ask.pick.id === personId ? r.head : personId;
      if (target !== personId) router.push(`/dashboard/customers/${target}`);
    });
  };

  const results = q.trim().length >= 2 ? found.filter((f) => !mine.has(f.id)) : [];
  return (
    <div className="flex flex-col gap-4">
      <div>
        <ul className="flex flex-col gap-2 text-sm">
          {records.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bo-page px-3 py-1">
              <span className="break-all py-2" dir="auto">{recordText(r)}{r.head && records.length > 1 ? ` · ${T.main}` : ""}</span>
              {canLink && records.length > 1 && (
                <button type="button" className={ghost} disabled={busy} onClick={() => { setError(null); setAsk({ kind: "unlink", pick: { id: r.id, label: recordText(r) } }); }}>{T.unlink}</button>
              )}
            </li>
          ))}
        </ul>
        {records.length > 1 && <p className="mt-2 text-xs text-bo-muted">{T.recordsHint}</p>}
      </div>

      {ask && (
        <div role="alertdialog" aria-label={ask.kind === "link" ? T.link : T.unlink} className="flex flex-col gap-3 rounded-xl border border-bo-accent bg-bo-card p-3">
          <p className="text-sm font-semibold" dir="auto">
            {ask.kind === "link" ? fill(T.linkConfirm, { name: ask.pick.label }) : fill(T.unlinkConfirm, { record: ask.pick.label })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${btn} bg-bo-accent text-white hover:bg-bo-accent-hover`} disabled={busy} onClick={run}>{ask.kind === "link" ? T.link : T.unlink}</button>
            <button type="button" className={ghost} disabled={busy} onClick={() => setAsk(null)}>{T.cancel}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}

      {suggestions.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">{T.maybeSame}</h3>
          <p className="mb-2 text-xs text-bo-muted">{T.maybeHint}</p>
          <ul className="flex flex-col gap-2 text-sm">
            {suggestions.map((s) => {
              const label = s.name ?? s.phone ?? s.email ?? T.noName;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bo-border px-3 py-1">
                  <span className="flex flex-col py-1">
                    <a href={`/dashboard/customers/${s.id}`} className="font-semibold text-bo-accent underline underline-offset-4" dir="auto">{label}</a>
                    <span className="text-bo-muted">{[s.phone, s.email, plural(s.orders, T.orders), T.reasons[s.reason]].filter(Boolean).join(" · ")}</span>
                    {!s.canLink && <span className="text-xs text-bo-muted">{T.bothEmails}</span>}
                  </span>
                  {canLink && s.canLink && (
                    <button type="button" className={ghost} disabled={busy} onClick={() => { setError(null); setAsk({ kind: "link", pick: { id: s.id, label } }); }}>{T.link}</button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {canLink && (
        <div>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {T.linkOther}
            <input type="search" value={q} maxLength={80} placeholder={T.linkSearch} onChange={(e) => setQ(e.target.value)}
              className="min-h-11 rounded-xl border border-bo-border bg-bo-card px-3 text-sm font-normal" />
          </label>
          {q.trim().length >= 2 && (
            results.length === 0 ? <p className="mt-2 text-sm text-bo-muted">{T.linkNone}</p> : (
              <ul className="mt-2 flex flex-col gap-2 text-sm">
                {results.map((f) => {
                  const label = f.name ?? f.phone ?? f.email ?? T.noName;
                  return (
                    <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bo-border px-3 py-1">
                      <span className="py-1" dir="auto"><span className="font-semibold">{label}</span>
                        <span className="text-bo-muted"> · {[f.phone, f.email, plural(f.orders, T.orders)].filter(Boolean).join(" · ")}</span></span>
                      <button type="button" className={ghost} disabled={busy} onClick={() => { setError(null); setAsk({ kind: "link", pick: { id: f.id, label } }); }}>{T.link}</button>
                    </li>
                  );
                })}
              </ul>
            )
          )}
        </div>
      )}
    </div>
  );
}
