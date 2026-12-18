"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  addPartnerAction,
  saveDeliveryPageAction,
  savePriceListAction,
  setMainCompanyAction,
} from "@/app/dashboard/settings/actions";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import type { Partner, Partners } from "@/lib/orders/delivery";
import { validatePartners, type PartnerKind } from "@/lib/orders/partners";
import { formatLebanesePhone } from "@/lib/phone";
import type { PriceListRow, ShopSettings } from "@/lib/settings/types";
import { validateDelivery, validatePriceList } from "@/lib/settings/validate";
import { Choice, inputClass, moneyText, Note, primaryButton, secondaryButton, SectionCard, TextField, Toggle, useReadOnly, useSection } from "./kit";
import { ListFields, listForm, type ListForm } from "./shop-sections";

const s = t.backoffice.settings;
const d = s.delivery;
const L = d.lists;
const G = d.page;
const P = t.backoffice.live.partners;

type Row = { id: string; name: string; phone: string; note: string; active: boolean; removed?: boolean };
const toRow = (p: Partner, kind: PartnerKind): Row => ({
  id: p.id, name: p.name, note: p.note ?? "", active: p.active,
  phone: p.phone ? (kind === "driver" ? formatLebanesePhone(p.phone) : p.phone) : "",
});
/** What the database keeps (removed rows leave the list: hidden or deleted by save_delivery_partners). */
const kept = (rows: Row[]) => rows.filter((r) => !r.removed).map(({ removed: _r, ...x }) => (void _r, x));

/**
 * Settings → Delivery as ONE flow (DL-1): delivery on → who delivers → companies (each card = details,
 * Main, price list, in use) and/or own fees + drivers → delivery note → pickup. One sticky "Save
 * changes"; price lists, Make main, Add a company / driver save on their own.
 */
export function DeliveryPage({ settings, partners }: { settings: ShopSettings; partners: Partners }) {
  const readOnly = useReadOnly();
  const ownListRow = settings.priceLists.find((l) => l.companyId === null) ?? null;
  const mainList = settings.priceLists.find((l) => l.companyId !== null && l.companyId === settings.mainCompanyId) ?? null;
  const sec = useSection({
    deliveryOn: settings.deliveryOn,
    ...listForm({
      mode: settings.deliveryMode, areas: settings.areas, fixedFee: settings.deliveryFixed, fees: settings.fees,
      freeOn: settings.freeOn, freeAbove: settings.freeAbove,
    }, settings.governorates),
    areasWhatsappOn: settings.areasWhatsappOn,
    deliveryNote: settings.deliveryNote ?? "",
    pickupOn: settings.pickupOn,
    deliveryBy: settings.deliveryBy,
    pickupNote: settings.pickupNote ?? "",
    companies: partners.companies.map((p) => toRow(p, "company")),
    drivers: partners.drivers.map((p) => toRow(p, "driver")),
  });
  const v = sec.value;
  const e = sec.errors;
  const ownShown = v.deliveryBy === "own" || !mainList;
  const companiesOn = v.deliveryBy !== "own";
  const driversOn = v.deliveryBy !== "company";

  // Company → own drivers: the own list starts as a copy of the Main company's (unless the owner already
  // saved it). Switching back loses nothing: each company keeps its own list.
  function pickBy(x: "company" | "own" | "both") {
    sec.update("deliveryBy", x);
    if (x === "own" && settings.deliveryBy !== "own" && ownListRow && !ownListRow.customized && mainList) {
      const f = listForm(mainList, settings.governorates);
      for (const k of Object.keys(f) as (keyof ListForm)[]) sec.update(k, f[k] as never);
    }
  }

  const changed = (k: "companies" | "drivers") => JSON.stringify(v[k]) !== JSON.stringify(sec.saved[k]);
  function check(x: typeof v) {
    const errors = validateDelivery({ ...x, ownList: x.deliveryBy === "own" || !mainList }, settings.governorates).errors;
    for (const k of ["companies", "drivers"] as const) {
      if (!changed(k)) continue;
      const r = validatePartners(k === "companies" ? "company" : "driver", kept(x[k]));
      if ("error" in r) errors.form = r.error;
    }
    return errors;
  }
  function save() {
    sec.save(
      (x) => saveDeliveryPageAction({
        ...x,
        companies: changed("companies") ? kept(x.companies) : null,
        drivers: changed("drivers") ? kept(x.drivers) : null,
      }),
      check,
    );
  }
  // A company / driver added on its own form: it is saved, so it joins both the saved and current lists.
  function added(k: "companies" | "drivers", row: Row) {
    sec.setSaved((o) => ({ ...o, [k]: [...o[k], row] }));
    sec.setValue((o) => ({ ...o, [k]: [...o[k], row] }));
  }
  const setRow = (k: "companies" | "drivers", id: string, patch: Partial<Row>) =>
    sec.update(k, v[k].map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const lists = new Map(settings.priceLists.filter((l) => l.companyId).map((l) => [l.companyId as string, l]));
  const shownCompanies = v.companies.filter((c) => lists.has(c.id) || c.removed);

  return (
    <div className="flex flex-col gap-4 pb-2">
      <SectionCard id="delivery" title={d.title} intro={d.intro} dirty={sec.dirty}>
        {/* 1. Delivery on / off */}
        <Toggle find="delivery.on" label={d.deliveryOn} hint={d.deliveryOnHint} checked={v.deliveryOn} onChange={(x) => sec.update("deliveryOn", x)} />

        {v.deliveryOn && (
          <div className="flex min-w-0 flex-col gap-6 border-s-4 border-bo-border ps-4">
            {/* 2. Who delivers */}
            <div className="flex flex-col gap-2">
              <Choice find="delivery.by"
                label={d.deliveryBy}
                value={v.deliveryBy}
                options={[
                  { value: "company", label: d.deliveryByOptions.company },
                  { value: "own", label: d.deliveryByOptions.own },
                  { value: "both", label: d.deliveryByOptions.both },
                ]}
                onChange={pickBy}
              />
              <p className="text-sm text-bo-muted">{d.deliveryByHint}</p>
            </div>

            {/* 3. Delivery companies (company / both) */}
            {companiesOn && (
              <section aria-labelledby="dl-companies" className="flex min-w-0 flex-col gap-3">
                <div>
                  <h3 id="dl-companies" className="font-bo-heading text-lg font-semibold">{G.companiesTitle}</h3>
                  <p className="text-sm text-bo-muted">{G.companiesIntro}</p>
                </div>
                {ownShown && (
                  <OwnFees title={d.ownListTitle} intro={d.noCompanyYet} v={v} e={e} governorates={settings.governorates}
                    set={(k, x) => sec.update(k, x as never)} whatsapp={{ on: v.areasWhatsappOn, set: (x) => sec.update("areasWhatsappOn", x) }} />
                )}
                <ul className="flex flex-col gap-3">
                  {shownCompanies.map((c) => (
                    <CompanyCard
                      key={c.id}
                      row={c}
                      list={lists.get(c.id) ?? null}
                      main={settings.mainCompanyId === c.id}
                      governorates={settings.governorates}
                      readOnly={readOnly}
                      onChange={(patch) => setRow("companies", c.id, patch)}
                    />
                  ))}
                </ul>
                {!readOnly && (
                  <AddPartner
                    kind="company"
                    label={shownCompanies.length === 0 ? G.addCompanyFirst : G.addCompany}
                    title={G.addCompanyTitle}
                    hint={mainList ? G.copyFromMain : G.copyFromOwn}
                    onAdded={(row) => added("companies", row)}
                  />
                )}
              </section>
            )}

            {/* 4. Own drivers: own fees, then drivers. Both: drivers only (Main company's prices). */}
            {v.deliveryBy === "own" && (
              <OwnFees title={d.ownListTitle} intro={d.ownListIntro} v={v} e={e} governorates={settings.governorates}
                set={(k, x) => sec.update(k, x as never)} whatsapp={{ on: v.areasWhatsappOn, set: (x) => sec.update("areasWhatsappOn", x) }} />
            )}
            {driversOn && (
              <section aria-labelledby="dl-drivers" className="flex min-w-0 flex-col gap-3">
                <div>
                  <h3 id="dl-drivers" className="font-bo-heading text-lg font-semibold">{G.driversTitle}</h3>
                  {v.deliveryBy === "both" && mainList && <p className="text-sm text-bo-muted">{G.driversBoth}</p>}
                </div>
                {v.drivers.filter((r) => r.active).length === 0 && <p className="text-sm text-bo-muted">{P.none}</p>}
                <ul className="flex flex-col gap-2">
                  {v.drivers.filter((r) => r.active).map((r) => (
                    <DriverRow key={r.id} row={r} onChange={(patch) => setRow("drivers", r.id, patch)} />
                  ))}
                </ul>
                {!readOnly && (
                  <AddPartner kind="driver" label={G.addDriver} title={G.addDriverTitle} hint={P.phoneHint} onAdded={(row) => added("drivers", row)} />
                )}
              </section>
            )}

            {/* 5. Delivery note */}
            <TextField find="delivery.note" label={d.deliveryNote} hint={d.deliveryNoteHint} value={v.deliveryNote} onChange={(x) => sec.update("deliveryNote", x)} error={e.deliveryNote} max={160} />
          </div>
        )}

        {/* 6. Pickup — last */}
        <Toggle find="pickup.on" label={d.pickupOn} hint={d.pickupOnHint} checked={v.pickupOn} onChange={(x) => sec.update("pickupOn", x)} />
        {v.pickupOn && (
          <div className="border-s-4 border-bo-border ps-4">
            <TextField find="pickup.note" label={d.pickupNote} hint={d.pickupNoteHint} value={v.pickupNote} onChange={(x) => sec.update("pickupNote", x)} error={e.pickupNote} max={160} />
          </div>
        )}
        {!v.deliveryOn && !v.pickupOn && <Note tone="warning">{d.errors.bothOff}</Note>}
      </SectionCard>

      {/* One Save for the page (phone: above the bottom tabs). */}
      {!readOnly && (
        <div className="sticky bottom-16 z-10 -mx-4 flex flex-col gap-2 border-t border-bo-border bg-bo-page/95 px-4 py-3 backdrop-blur md:bottom-0 md:mx-0 md:rounded-bo-card md:border">
          {sec.error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{sec.error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={save} disabled={sec.pending || !sec.dirty} className={primaryButton}>
              {sec.pending ? s.saving : G.saveChanges}
            </button>
            <span role="status" aria-live="polite" className={`text-sm font-semibold ${sec.dirty ? "text-bo-attention-text" : "text-status-paid-fg"}`}>
              {sec.dirty ? G.notSaved : sec.savedAt > 0 ? s.saved : ""}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** "Your delivery areas and fees" (the own list): own drivers, or no Main company yet. */
function OwnFees({ title, intro, v, e, governorates, set, whatsapp }: {
  title: string; intro: string; v: ListForm; e: Record<string, string>; governorates: string[];
  set: <K extends keyof ListForm>(k: K, x: ListForm[K]) => void; whatsapp: { on: boolean; set: (x: boolean) => void };
}) {
  return (
    <section className="flex min-w-0 flex-col gap-5 rounded-xl border border-bo-border p-4">
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-sm text-bo-muted">{intro}</p>
      </div>
      <ListFields v={v} e={e} governorates={governorates} set={set} whatsapp={whatsapp} />
    </section>
  );
}

function summary(l: PriceListRow): string {
  const what = l.mode === "areas"
    ? plural(l.areas.length, L.summaryAreas)
    : l.mode === "governorate" ? L.summaryGov : fill(L.summaryFixed, { fee: formatPrice(l.fixedFee) });
  const parts = [what];
  if (l.freeOn && l.freeAbove) parts.push(fill(L.free, { amount: formatPrice(l.freeAbove) }));
  if (l.returnFee) parts.push(fill(G.returned, { fee: formatPrice(l.returnFee) }));
  return parts.join(" · ");
}

const chip = "rounded-full px-2.5 py-0.5 text-xs font-bold";

/** One delivery company: details, Main, price list, in use / remove. */
function CompanyCard({ row, list, main, governorates, readOnly, onChange }: {
  row: Row; list: PriceListRow | null; main: boolean; governorates: string[]; readOnly: boolean; onChange: (p: Partial<Row>) => void;
}) {
  const router = useRouter();
  const [details, setDetails] = useState(false);
  const [editList, setEditList] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function makeMain() {
    setMsg(null);
    start(async () => {
      const r = await setMainCompanyAction(row.id);
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? s.errors.generic });
      router.refresh();
    });
  }

  if (row.removed) {
    return (
      <li className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-bo-border p-4 text-sm">
        <span className="me-auto"><s className="font-semibold">{row.name}</s> — {G.removed}</span>
        <button type="button" className={secondaryButton} onClick={() => onChange({ removed: false })}>{G.undo}</button>
      </li>
    );
  }

  return (
    <li className={`flex min-w-0 flex-col gap-3 rounded-xl border p-4 ${main ? "border-2 border-bo-accent" : "border-bo-border"} ${row.active ? "" : "opacity-80"}`}>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          <span className="min-w-0 break-words">{row.name || "—"}</span>
          {main && <span className={`${chip} bg-bo-accent text-white`}>{L.main}</span>}
          {!row.active && <span className={`${chip} bg-status-cancelled-bg text-status-cancelled-fg`}>{L.inactive}</span>}
        </p>
        {(row.phone || row.note) && (
          <p className="text-sm text-bo-muted">
            {row.phone && <span dir="ltr" className="tabular-nums">{row.phone}</span>}
            {row.phone && row.note ? " · " : ""}
            {row.note}
          </p>
        )}
        {list && <p className="text-sm">{summary(list)}</p>}
        {main && <p className="text-sm font-semibold text-bo-accent">{L.mainHint}</p>}
      </div>

      {details && (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <TextField find={null} label={P.name} value={row.name} onChange={(x) => onChange({ name: x })} max={60} />
          <TextField find={null} label={P.phone} value={row.phone} onChange={(x) => onChange({ phone: x })} inputMode="tel" />
          <TextField find={null} label={P.note} value={row.note} onChange={(x) => onChange({ note: x })} max={200} className="sm:col-span-2" />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!readOnly && !main && row.active && (
          <button type="button" className={secondaryButton} disabled={pending} onClick={makeMain}>{L.makeMain}</button>
        )}
        {list && (
          <button type="button" className={secondaryButton} aria-expanded={editList} onClick={() => setEditList((o) => !o)}>
            {editList ? L.close : L.edit}
          </button>
        )}
        {!readOnly && (
          <button type="button" className={secondaryButton} aria-expanded={details} onClick={() => setDetails((o) => !o)}>
            {details ? G.doneDetails : G.editDetails}
          </button>
        )}
        {!readOnly && !main && (
          <button type="button" className={secondaryButton} onClick={() => onChange({ active: !row.active })}>
            {row.active ? G.setInactive : G.setActive}
          </button>
        )}
        {!readOnly && !main && (
          <button type="button" className={`${secondaryButton} text-status-refused-fg`} onClick={() => onChange({ removed: true })}>
            {G.remove}
          </button>
        )}
      </div>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-status-paid-fg" : "text-status-refused-fg"}`}>{msg.text}</p>}
      {editList && list && <PriceListEditor list={list} name={row.name} governorates={governorates} readOnly={readOnly} />}
    </li>
  );
}

/** A company's price list — saves on its own ("Save price list"). */
function PriceListEditor({ list, name, governorates, readOnly }: { list: PriceListRow; name: string; governorates: string[]; readOnly: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<ListForm & { returnFee: string }>(() => ({ ...listForm(list, governorates), returnFee: moneyText(list.returnFee) }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function save() {
    const local = validatePriceList(v, governorates, true).errors;
    setErrors(local);
    if (Object.keys(local).length > 0) return setMsg({ ok: false, text: s.errors.fixFields });
    start(async () => {
      const r = await savePriceListAction(list.id, v);
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        return setMsg({ ok: false, text: r.error ?? s.errors.generic });
      }
      setMsg({ ok: true, text: L.saved });
      router.refresh();
    });
  }

  return (
    <fieldset disabled={readOnly || pending} className="flex min-w-0 flex-col gap-5 rounded-xl bg-bo-page p-4">
      <legend className="sr-only">{`${L.edit}: ${name}`}</legend>
      <ListFields v={v} e={errors} governorates={governorates} set={(k, x) => { setMsg(null); setV((o) => ({ ...o, [k]: x })); }} />
      <TextField find={null} label={L.returnFee} hint={L.returnFeeHint} value={v.returnFee} onChange={(x) => { setMsg(null); setV((o) => ({ ...o, returnFee: x })); }}
        error={errors.returnFee} inputMode="decimal" prefix="$" className="max-w-40" />
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primaryButton} onClick={save}>{pending ? s.saving : L.save}</button>
          {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-status-paid-fg" : "text-status-refused-fg"}`}>{msg.text}</p>}
        </div>
      )}
    </fieldset>
  );
}

/** One driver: name + phone (saved with "Save changes"). */
function DriverRow({ row, onChange }: { row: Row; onChange: (p: Partial<Row>) => void }) {
  return (
    <li className="flex min-w-0 flex-wrap items-end gap-2 rounded-xl border border-bo-border p-3">
      <label className="flex min-w-36 flex-1 flex-col gap-1 text-sm font-semibold">
        {P.name}
        <input className={`${inputClass} font-normal`} value={row.name} maxLength={60} onChange={(e) => onChange({ name: e.target.value })} />
      </label>
      <label className="flex min-w-36 flex-1 flex-col gap-1 text-sm font-semibold">
        {P.phone}
        <input className={`${inputClass} font-normal`} value={row.phone} maxLength={20} inputMode="tel" dir="ltr" onChange={(e) => onChange({ phone: e.target.value })} />
      </label>
      <button type="button" className={`${secondaryButton} text-status-refused-fg`} aria-label={`${P.remove}: ${row.name}`} onClick={() => onChange({ active: false })}>
        {G.remove}
      </button>
    </li>
  );
}

/** "Add a company" / "Add a driver": a small form that saves at once. */
function AddPartner({ kind, label, title, hint, onAdded }: {
  kind: PartnerKind; label: string; title: string; hint: string; onAdded: (row: Row) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState({ name: "", phone: "", note: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function add() {
    setMsg(null);
    const r = validatePartners(kind, [{ id: null, ...row, active: true }]);
    if ("error" in r) return setMsg({ ok: false, text: r.error });
    start(async () => {
      const res = await addPartnerAction(kind, row);
      if (!res.ok) return setMsg({ ok: false, text: res.error ?? s.errors.generic });
      if (!res.id) return setMsg({ ok: false, text: s.errors.generic });
      onAdded({ id: res.id, name: row.name.trim(), phone: row.phone.trim(), note: row.note.trim(), active: true });
      setRow({ name: "", phone: "", note: "" });
      setOpen(false);
      setMsg({ ok: true, text: G.added });
      router.refresh();
    });
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={`${secondaryButton} border-dashed`} onClick={() => { setOpen(true); setMsg(null); }}>+ {label}</button>
        {msg?.ok && <span role="status" className="text-sm font-semibold text-status-paid-fg">{msg.text}</span>}
      </div>
    );
  }
  return (
    <fieldset disabled={pending} className="flex min-w-0 flex-col gap-3 rounded-xl border border-bo-accent p-4">
      <legend className="px-1 font-semibold">{title}</legend>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <TextField find={null} label={P.name} value={row.name} onChange={(x) => setRow((o) => ({ ...o, name: x }))} max={60} />
        <TextField find={null} label={P.phone} value={row.phone} onChange={(x) => setRow((o) => ({ ...o, phone: x }))} inputMode="tel" />
        {kind === "company" && (
          <TextField find={null} label={P.note} value={row.note} onChange={(x) => setRow((o) => ({ ...o, note: x }))} max={200} className="sm:col-span-2" />
        )}
      </div>
      <p className="text-sm text-bo-muted">{hint}</p>
      {msg && !msg.ok && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{msg.text}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryButton} onClick={add}>{pending ? G.adding : G.add}</button>
        <button type="button" className={secondaryButton} onClick={() => { setOpen(false); setMsg(null); }}>{G.cancel}</button>
      </div>
    </fieldset>
  );
}
