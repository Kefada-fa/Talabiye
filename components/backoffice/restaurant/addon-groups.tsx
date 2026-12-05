"use client";

import { useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { ownerText } from "@/lib/i18n/owner-text";
import { deleteAddonGroupAction, saveAddonGroupAction, setSoldOutAction } from "@/app/dashboard/restaurant-actions";
import { addonGroupProblems, ADDON_OPTIONS_MAX, choiceRule, soldOutNow, type AddonGroupForm } from "@/lib/restaurant/menu";
import type { AddonGroupRow } from "@/lib/restaurant/data";
import { Note, dangerButton, inputClass, primaryButton, secondaryButton, Toggle } from "@/components/backoffice/settings/kit";
import { formatPrice } from "@/lib/format";

const a = t.backoffice.restaurant.addon;
const timeFmt = new Intl.DateTimeFormat(t.locale, { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

const toForm = (g: AddonGroupRow): AddonGroupForm => ({
  id: g.id,
  name: ownerText(g.name, "en"),
  required: g.required,
  min: g.min,
  max: g.max,
  options: g.options.map((o) => ({ id: o.id, name: ownerText(o.name, "en"), price: String(o.price), cost: o.cost === null ? "" : String(o.cost) })),
});
const blank = (): AddonGroupForm => ({ id: null, name: "", required: false, min: 0, max: 1, options: [{ id: null, name: "", price: "0", cost: "" }] });

export function ruleText(g: { required: boolean; min: number; max: number }) {
  const c = choiceRule(g);
  return c.kind === "exactly" ? fill(a.rule.exactly, { n: c.max }) : c.kind === "upTo" ? fill(a.rule.upTo, { max: c.max }) : fill(a.rule.range, { min: c.min, max: c.max });
}

/** Settings → Add-on groups. Members add and edit; owners delete and see costs. */
export function AddonGroupsManager({ groups, isOwner, featureOn, now }: { groups: AddonGroupRow[]; isOwner: boolean; featureOn: boolean; now: number }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {!featureOn && <Note tone="warning">{a.off}</Note>}
      <section className="flex flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-bo-heading text-xl font-semibold">{t.backoffice.restaurant.addonsTitle}</h2>
            <p className="mt-1 text-sm text-bo-muted">{t.backoffice.restaurant.addonsIntro}</p>
          </div>
          {editing === null && (
            <button type="button" className={primaryButton} onClick={() => setEditing("new")}>{a.add}</button>
          )}
        </div>
        {editing === "new" && <GroupEditor initial={blank()} isOwner={isOwner} now={now} soldOut={{}} onDone={() => setEditing(null)} />}
        {groups.length === 0 && editing !== "new" && <p className="text-sm text-bo-muted">{a.empty}</p>}
        <ul className="flex flex-col gap-3">
          {groups.map((g) => (
            <li key={g.id} className="rounded-xl border border-bo-border">
              {editing === g.id ? (
                <GroupEditor
                  initial={toForm(g)}
                  isOwner={isOwner}
                  now={now}
                  soldOut={Object.fromEntries(g.options.map((o) => [o.id, o.soldOutUntil]))}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {ownerText(g.name, "en")}{" "}
                      {g.required && <span className="ms-1 rounded-full bg-bo-attention-bg px-2 py-0.5 text-xs font-semibold text-bo-attention-text">{a.requiredChip}</span>}
                    </p>
                    <p className="text-sm text-bo-muted">
                      {ruleText(g)} · {g.options.map((o) => `${ownerText(o.name, "en")}${o.price > 0 ? ` +${formatPrice(o.price)}` : ""}${soldOutNow(o.soldOutUntil, now) ? ` (${a.soldOut})` : ""}`).join(", ")}
                    </p>
                    <p className="text-xs text-bo-muted">{g.usedBy === 0 ? a.usedByNone : g.usedBy === 1 ? a.usedByOne : fill(a.usedBy, { count: g.usedBy })}</p>
                  </div>
                  <button type="button" className={secondaryButton} disabled={editing !== null} onClick={() => setEditing(g.id)}>{a.edit}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function GroupEditor({
  initial,
  isOwner,
  now,
  soldOut,
  onDone,
}: {
  initial: AddonGroupForm;
  isOwner: boolean;
  now: number;
  soldOut: Record<string, string | null>;
  onDone: () => void;
}) {
  const [g, setG] = useState(initial);
  const [out, setOut] = useState(soldOut);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (patch: Partial<AddonGroupForm>) => setG((x) => ({ ...x, ...patch }));
  const setOpt = (i: number, patch: Partial<AddonGroupForm["options"][number]>) =>
    setG((x) => ({ ...x, options: x.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) }));
  const move = (i: number, d: -1 | 1) =>
    setG((x) => {
      const o = [...x.options];
      const j = i + d;
      if (j < 0 || j >= o.length) return x;
      [o[i], o[j]] = [o[j], o[i]];
      return { ...x, options: o };
    });
  const idBase = initial.id ?? "new";

  const save = () => {
    const p = addonGroupProblems(g)[0];
    if (p) return setError(a.problems[p]);
    setError(null);
    start(async () => {
      const r = await saveAddonGroupAction(isOwner ? g : { ...g, options: g.options.map(({ cost: _c, ...o }) => (void _c, o)) });
      if (r.ok) onDone();
      else setError(r.error);
    });
  };
  const remove = () => {
    if (!g.id || !window.confirm(fill(a.deleteConfirm, { name: g.name }))) return;
    start(async () => {
      const r = await deleteAddonGroupAction(g.id!);
      if (r.ok) onDone();
      else setError(r.error);
    });
  };
  const toggleSoldOut = (id: string, on: boolean) =>
    start(async () => {
      const r = await setSoldOutAction("option", id, on);
      if (r.ok) setOut((x) => ({ ...x, [id]: r.until }));
      else setError(r.error);
    });

  return (
    <div className="flex flex-col gap-4 p-4">
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {a.name}
        <input value={g.name} maxLength={40} placeholder={a.namePlaceholder} onChange={(e) => set({ name: e.target.value })} className={inputClass} />
      </label>
      <Toggle
        label={a.required}
        hint={a.requiredHint}
        checked={g.required}
        onChange={(x) => set({ required: x, min: x ? Math.max(1, g.min) : 0, max: Math.max(g.max, 1) })}
      />
      <div className="flex flex-wrap gap-3">
        {g.required && (
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {a.min}
            <input type="number" inputMode="numeric" min={1} max={20} value={g.min} onChange={(e) => set({ min: Number(e.target.value) || 1 })} className={`${inputClass} w-24`} />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {a.max}
          <input type="number" inputMode="numeric" min={1} max={Math.max(1, g.options.length)} value={g.max} onChange={(e) => set({ max: Number(e.target.value) || 1 })} className={`${inputClass} w-24`} />
        </label>
        <p className="self-end pb-3 text-sm text-bo-muted">{ruleText(g)}</p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{a.choices}</legend>
        {isOwner && <p className="text-xs text-bo-muted">{a.costHint}</p>}
        <ol className="flex flex-col gap-2">
          {g.options.map((o, i) => {
            const n = i + 1;
            const until = o.id ? out[o.id] : null;
            const isOut = soldOutNow(until, now);
            return (
              <li key={o.id ?? `n${i}`} className="flex flex-wrap items-end gap-2 rounded-xl bg-bo-page p-3">
                <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs font-semibold">
                  {fill(a.optionName, { n })}
                  <input value={o.name} maxLength={40} onChange={(e) => setOpt(i, { name: e.target.value })} className={inputClass} />
                </label>
                <label className="flex w-28 flex-col gap-1 text-xs font-semibold">
                  {a.optionPrice}
                  <input inputMode="decimal" value={o.price} onChange={(e) => setOpt(i, { price: e.target.value })} className={inputClass} id={`${idBase}-price-${i}`} />
                </label>
                {isOwner && (
                  <label className="flex w-28 flex-col gap-1 text-xs font-semibold">
                    {a.optionCost}
                    <input inputMode="decimal" value={o.cost ?? ""} onChange={(e) => setOpt(i, { cost: e.target.value })} className={inputClass} />
                  </label>
                )}
                <div className="flex items-center">
                  <button type="button" aria-label={fill(a.moveUp, { n })} disabled={i === 0} onClick={() => move(i, -1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white disabled:opacity-30">↑</button>
                  <button type="button" aria-label={fill(a.moveDown, { n })} disabled={i === g.options.length - 1} onClick={() => move(i, 1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white disabled:opacity-30">↓</button>
                  <button
                    type="button"
                    aria-label={fill(a.removeOption, { n })}
                    disabled={g.options.length === 1}
                    onClick={() => setG((x) => ({ ...x, options: x.options.filter((_, j) => j !== i), max: Math.min(x.max, Math.max(1, x.options.length - 1)) }))}
                    className="flex h-11 w-11 items-center justify-center rounded-full text-status-refused-fg hover:bg-white disabled:opacity-30"
                  >
                    ✕
                  </button>
                </div>
                <div className="basis-full">
                  {o.id ? (
                    <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                      <input type="checkbox" checked={isOut} disabled={pending} onChange={(e) => toggleSoldOut(o.id!, e.target.checked)} className="h-5 w-5 accent-bo-accent" />
                      {isOut && until ? fill(a.soldOutBack, { time: timeFmt.format(new Date(until)) }) : a.soldOut}
                    </label>
                  ) : (
                    <p className="text-xs text-bo-muted">{a.soldOut}: {a.soldOutNeedsSave}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        {g.options.length < ADDON_OPTIONS_MAX && (
          <button type="button" className={`${secondaryButton} w-fit`} onClick={() => setG((x) => ({ ...x, options: [...x.options, { id: null, name: "", price: "0", cost: "" }] }))}>
            {a.addOption}
          </button>
        )}
      </fieldset>

      {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={pending} onClick={save}>{pending ? a.saving : a.save}</button>
        <button type="button" className={secondaryButton} disabled={pending} onClick={onDone}>{a.cancel}</button>
        {g.id && isOwner && (
          <button type="button" className={`${dangerButton} ms-auto`} disabled={pending} onClick={remove}>{a.delete}</button>
        )}
      </div>
    </div>
  );
}
