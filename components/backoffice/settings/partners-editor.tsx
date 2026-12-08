"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { t } from "@/lib/i18n";
import { formatLebanesePhone } from "@/lib/phone";
import { savePartnersAction } from "@/app/dashboard/settings/actions";
import type { Partner, Partners } from "@/lib/orders/delivery";
import type { PartnerKind } from "@/lib/orders/partners";
import { dangerButton, inputClass, primaryButton, secondaryButton } from "./kit";

const P = t.backoffice.live.partners;

type Row = { key: string; id: string | null; name: string; phone: string; note: string; active: boolean; feeDelivery: string; feeReturn: string };
let n = 0;
const newKey = () => `new-${++n}`;
const toRow = (p: Partner, kind: PartnerKind): Row => ({
  key: p.id, id: p.id, name: p.name, note: p.note ?? "", active: p.active,
  feeDelivery: p.feeDelivery == null ? "" : String(p.feeDelivery), feeReturn: p.feeReturn == null ? "" : String(p.feeReturn),
  phone: p.phone ? (kind === "driver" ? formatLebanesePhone(p.phone) : p.phone) : "",
});

/** Settings → Delivery: the shop's delivery companies and drivers (owners edit, staff view). */
export function PartnersEditor({ initial, isOwner }: { initial: Partners; isOwner: boolean }) {
  return (
    <section aria-labelledby="partners-title" className="flex flex-col gap-4 rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
      <div>
        <h2 id="partners-title" className="font-bo-heading text-xl font-semibold">{P.title}</h2>
        <p className="mt-1 text-sm text-bo-muted">{P.intro}</p>
      </div>
      <PartnerList kind="company" title={P.companies} initial={initial.companies} isOwner={isOwner} />
      <PartnerList kind="driver" title={P.drivers} initial={initial.drivers} isOwner={isOwner} />
    </section>
  );
}

function PartnerList({ kind, title, initial, isOwner }: { kind: PartnerKind; title: string; initial: Partner[]; isOwner: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>(() => initial.map((p) => toRow(p, kind)));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string, patch: Partial<Row>) => {
    setMsg(null);
    setRows((r) => r.map((x) => (x.key === k ? { ...x, ...patch } : x)));
  };
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length) return r;
      const c = [...r];
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });

  function save() {
    setMsg(null);
    start(async () => {
      const r = await savePartnersAction(kind, rows.map(({ key: _k, ...x }) => (void _k, x)));
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? t.backoffice.settings.errors.generic });
      setMsg({ ok: true, text: P.saved });
      router.refresh();
    });
  }

  return (
    <fieldset disabled={!isOwner || pending} className="flex min-w-0 flex-col gap-2 border-t border-bo-border pt-4">
      <legend className="font-semibold">{title}</legend>
      {rows.length === 0 && <p className="text-sm text-bo-muted">{P.none}</p>}
      <ul className="flex flex-col gap-2">
        {rows.map((x, i) => (
          <li key={x.key} className="grid grid-cols-2 gap-2 rounded-xl border border-bo-border p-2 md:grid-cols-[1fr_10rem_1fr_5rem_auto] md:items-end">
            <label className="col-span-2 flex flex-col gap-1 text-xs font-semibold md:col-span-1">
              {P.name}
              <input className={inputClass} value={x.name} maxLength={60} required onChange={(e) => set(x.key, { name: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold">
              {P.phone}
              <input className={inputClass} value={x.phone} maxLength={20} inputMode="tel" dir="ltr" onChange={(e) => set(x.key, { phone: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold">
              {P.note}
              <input className={inputClass} value={x.note} maxLength={200} onChange={(e) => set(x.key, { note: e.target.value })} />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="h-5 w-5" checked={x.active} onChange={(e) => set(x.key, { active: e.target.checked })} />
              {P.shown}
            </label>
            <div className="flex gap-1">
              <button type="button" className={secondaryButton} aria-label={`${P.up}: ${x.name}`} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className={secondaryButton} aria-label={`${P.down}: ${x.name}`} onClick={() => move(i, 1)}>↓</button>
              <button type="button" className={dangerButton} aria-label={`${P.remove}: ${x.name}`} onClick={() => setRows((r) => r.filter((y) => y.key !== x.key))}>×</button>
            </div>
            {kind === "company" && (
              <div className="col-span-2 grid grid-cols-2 gap-2 md:col-span-5">
                <label className="flex flex-col gap-1 text-xs font-semibold">
                  {P.feeDelivery}
                  <input className={inputClass} value={x.feeDelivery} inputMode="decimal" dir="ltr" maxLength={7} placeholder={P.feeDeliveryHint} onChange={(e) => set(x.key, { feeDelivery: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1 text-xs font-semibold">
                  {P.feeReturn}
                  <input className={inputClass} value={x.feeReturn} inputMode="decimal" dir="ltr" maxLength={7} placeholder={P.feeReturnHint} onChange={(e) => set(x.key, { feeReturn: e.target.value })} />
                </label>
              </div>
            )}
          </li>
        ))}
      </ul>
      {kind === "driver" && <p className="text-sm text-bo-muted">{P.phoneHint}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondaryButton} onClick={() => setRows((r) => [...r, { key: newKey(), id: null, name: "", phone: "", note: "", active: true, feeDelivery: "", feeReturn: "" }])}>
          {P.add[kind]}
        </button>
        {isOwner && <button type="button" className={primaryButton} onClick={save}>{P.save}</button>}
        {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-status-paid-fg" : "text-status-refused-fg"}`}>{msg.text}</p>}
      </div>
    </fieldset>
  );
}
