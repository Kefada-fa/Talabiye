"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { ownerText, type Localized } from "@/lib/i18n/owner-text";
import { saveDealAction, saveItemMenuAction, setSoldOutAction, type ItemMenuInput } from "@/app/dashboard/restaurant-actions";
import {
  DEAL_STEPS_MAX, DISH_BADGES, GOES_WITH_MAX, ITEM_ADDON_GROUPS_MAX, LEAVE_OUT_MAX, SPICY_MAX, dealProblems, soldOutNow, type DealStepForm,
} from "@/lib/restaurant/menu";
import type { DealStepRow, ItemMenu } from "@/lib/restaurant/data";
import type { RestaurantSettings } from "@/lib/restaurant/settings";
import { Card } from "@/components/backoffice/ui";
import { inputClass, primaryButton, secondaryButton, Toggle } from "@/components/backoffice/settings/kit";
import { ruleText } from "./addon-groups";

const r = t.backoffice.restaurant;
const it = r.item;
const timeFmt = new Intl.DateTimeFormat(t.locale, { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

type GroupInfo = { id: string; name: Localized; required: boolean; min: number; max: number };
type ProductInfo = { id: string; name: string; kind: "item" | "deal" };

/** A small list of chosen things (chips with ✕) + a dropdown to add more. */
function PickList({
  label,
  hint,
  chosen,
  options,
  max,
  onChange,
  addLabel,
  ordered = false,
}: {
  label: string;
  hint: string;
  chosen: string[];
  options: { id: string; label: string }[];
  max: number;
  onChange: (ids: string[]) => void;
  addLabel: string;
  ordered?: boolean;
}) {
  const nameOf = (id: string) => options.find((o) => o.id === id)?.label ?? "—";
  const move = (i: number, d: -1 | 1) => {
    const c = [...chosen];
    const j = i + d;
    if (j < 0 || j >= c.length) return;
    [c[i], c[j]] = [c[j], c[i]];
    onChange(c);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-base font-semibold">{label}</legend>
      <p className="text-sm text-bo-muted">{hint}</p>
      {chosen.length > 0 && (
        <ol className="flex flex-col gap-1">
          {chosen.map((id, i) => (
            <li key={id} className="flex items-center gap-1 rounded-xl bg-bo-page ps-3">
              <span className="min-w-0 flex-1 truncate text-sm">{nameOf(id)}</span>
              {ordered && (
                <>
                  <button type="button" aria-label={`↑ ${nameOf(id)}`} disabled={i === 0} onClick={() => move(i, -1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white disabled:opacity-30">↑</button>
                  <button type="button" aria-label={`↓ ${nameOf(id)}`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white disabled:opacity-30">↓</button>
                </>
              )}
              <button type="button" aria-label={fill(r.sw.remove, { name: nameOf(id) })} onClick={() => onChange(chosen.filter((x) => x !== id))} className="flex h-11 w-11 items-center justify-center rounded-full text-bo-muted hover:bg-white">✕</button>
            </li>
          ))}
        </ol>
      )}
      {chosen.length < max && (
        <select aria-label={addLabel} value="" onChange={(e) => e.target.value && onChange([...chosen, e.target.value])} className={`${inputClass} w-auto max-w-full`}>
          <option value="">{addLabel}</option>
          {options.filter((o) => !chosen.includes(o.id)).map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      )}
    </fieldset>
  );
}

/** Item page "Menu" card: restaurant details, saved on its own. Parts show only when their switch is on. */
export function ItemMenuCard({
  productId,
  initial,
  groups,
  products,
  settings,
  now,
}: {
  productId: string;
  initial: ItemMenu;
  groups: GroupInfo[];
  products: ProductInfo[];
  settings: Pick<RestaurantSettings, "restaurantOn" | "addonsOn" | "badgesOn" | "upsellsOn">;
  now: number;
}) {
  const start0: ItemMenuInput = {
    dishBadges: initial.dishBadges,
    spicy: initial.spicy,
    calories: initial.calories === null ? "" : String(initial.calories),
    serves: initial.serves === null ? "" : String(initial.serves),
    leaveOut: initial.leaveOut.map((x) => ownerText(x, "en")).filter(Boolean),
    kitchenNoteOn: initial.kitchenNoteOn,
    availFrom: initial.availFrom ?? "",
    availTo: initial.availTo ?? "",
    availMode: initial.availMode,
    goesWith: initial.goesWith,
    addonGroups: initial.addonGroups,
  };
  const [v, setV] = useState(start0);
  const [saved, setSaved] = useState(start0);
  const [newLeave, setNewLeave] = useState("");
  const [soldOutUntil, setSoldOutUntil] = useState(initial.soldOutUntil);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  const set = (patch: Partial<ItemMenuInput>) => {
    setV((x) => ({ ...x, ...patch }));
    setDone(false);
  };
  const dirty = JSON.stringify(v) !== JSON.stringify(saved);
  const out = soldOutNow(soldOutUntil, now);

  const save = () =>
    start(async () => {
      setError(null);
      const res = await saveItemMenuAction(productId, v);
      if (res.ok) {
        setSaved(v);
        setDone(true);
      } else setError(res.error);
    });
  const toggleOut = (on: boolean) =>
    start(async () => {
      const res = await setSoldOutAction("item", productId, on);
      if (res.ok) setSoldOutUntil(res.until);
      else setError(res.error);
    });
  const addLeave = () => {
    const x = newLeave.trim();
    if (!x || v.leaveOut.includes(x) || v.leaveOut.length >= LEAVE_OUT_MAX) return;
    set({ leaveOut: [...v.leaveOut, x] });
    setNewLeave("");
  };

  return (
    <Card>
      <h2 className="font-bo-heading text-lg font-semibold">{it.title}</h2>
      <p className="mb-4 text-sm text-bo-muted">{it.intro}</p>
      <div className="flex flex-col gap-5">
        {settings.restaurantOn && (
          <div className="flex flex-col gap-1 rounded-xl bg-bo-page p-3">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
              <input type="checkbox" checked={out} disabled={pending} onChange={(e) => toggleOut(e.target.checked)} className="h-5 w-5 accent-bo-accent" />
              {out && soldOutUntil ? fill(it.soldOutBack, { time: timeFmt.format(new Date(soldOutUntil)) }) : it.soldOut}
            </label>
            <p className="text-sm text-bo-muted">{it.soldOutHint}</p>
          </div>
        )}

        {settings.addonsOn && (
          groups.length === 0 ? (
            <p className="text-sm text-bo-muted">
              {it.addonGroupsNone}{" "}
              <Link href="/dashboard/settings/add-ons" className="font-semibold text-bo-accent underline">{it.addonGroupsManage}</Link>
            </p>
          ) : (
            <PickList
              label={it.addonGroups}
              hint={it.addonGroupsHint}
              chosen={v.addonGroups}
              options={groups.map((g) => ({ id: g.id, label: `${ownerText(g.name, "en")} · ${ruleText(g)}${g.required ? ` · ${r.addon.requiredChip}` : ""}` }))}
              max={ITEM_ADDON_GROUPS_MAX}
              onChange={(ids) => set({ addonGroups: ids })}
              addLabel={r.sw.cartUpsellAdd}
              ordered
            />
          )
        )}

        {settings.restaurantOn && (
          <>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-base font-semibold">{it.leaveOut}</legend>
              <p className="text-sm text-bo-muted">{it.leaveOutHint}</p>
              <ul className="flex flex-wrap gap-2">
                {v.leaveOut.map((x) => (
                  <li key={x} className="flex items-center rounded-full border border-bo-border bg-white ps-3">
                    <span className="text-sm">{x}</span>
                    <button type="button" aria-label={fill(r.sw.remove, { name: x })} onClick={() => set({ leaveOut: v.leaveOut.filter((y) => y !== x) })} className="flex h-11 w-11 items-center justify-center rounded-full text-bo-muted hover:bg-bo-page">✕</button>
                  </li>
                ))}
              </ul>
              {v.leaveOut.length < LEAVE_OUT_MAX && (
                <div className="flex gap-2">
                  <label className="sr-only" htmlFor="leave-new">{it.leaveOut}</label>
                  <input
                    id="leave-new"
                    value={newLeave}
                    maxLength={40}
                    placeholder={it.leaveOutPlaceholder}
                    onChange={(e) => setNewLeave(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addLeave();
                      }
                    }}
                    className={`${inputClass} max-w-64`}
                  />
                  <button type="button" className={secondaryButton} onClick={addLeave}>{it.leaveOutAdd}</button>
                </div>
              )}
            </fieldset>
            <Toggle label={it.kitchenNote} hint={it.kitchenNoteHint} checked={v.kitchenNoteOn} onChange={(x) => set({ kitchenNoteOn: x })} />
          </>
        )}

        {settings.badgesOn && (
          <>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-base font-semibold">{it.badges}</legend>
              <div className="flex flex-wrap gap-2">
                {DISH_BADGES.map((b) => {
                  const on = v.dishBadges.includes(b);
                  return (
                    <label key={b} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm ${on ? "border-bo-accent bg-bo-accent/10 font-semibold" : "border-bo-border bg-white"}`}>
                      <input type="checkbox" className="sr-only" checked={on} onChange={(e) => set({ dishBadges: e.target.checked ? [...v.dishBadges, b] : v.dishBadges.filter((x) => x !== b) })} />
                      {on && <span aria-hidden>✓</span>}
                      {r.badges[b]}
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-base font-semibold">{it.spicy}</legend>
              <div className="flex flex-wrap gap-2">
                {Array.from({ length: SPICY_MAX + 1 }, (_, n) => (
                  <label key={n} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm ${v.spicy === n ? "border-bo-accent bg-bo-accent/10 font-semibold" : "border-bo-border bg-white"}`}>
                    <input type="radio" name="spicy" className="sr-only" checked={v.spicy === n} onChange={() => set({ spicy: n })} />
                    {n === 0 ? it.spicyNone : <><span aria-hidden>{"🌶".repeat(n)}</span><span className="sr-only">{fill(it.spicyLevel, { n })}</span></>}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}

        {settings.restaurantOn && (
          <>
            <div className="flex flex-wrap gap-3">
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {it.calories}
                <input inputMode="numeric" value={v.calories} onChange={(e) => set({ calories: e.target.value })} className={`${inputClass} w-32`} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {it.serves}
                <input inputMode="numeric" value={v.serves} onChange={(e) => set({ serves: e.target.value })} aria-describedby="serves-hint" className={`${inputClass} w-32`} />
                <span id="serves-hint" className="text-xs font-normal text-bo-muted">{it.servesHint}</span>
              </label>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-base font-semibold">{it.hours}</legend>
              <p className="text-sm text-bo-muted">{it.hoursHint}</p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-sm font-semibold">
                  {it.hoursFrom}
                  <input type="time" value={v.availFrom} onChange={(e) => set({ availFrom: e.target.value })} className={`${inputClass} w-auto`} />
                </label>
                <span aria-hidden className="pb-3">–</span>
                <label className="flex flex-col gap-1 text-sm font-semibold">
                  {it.hoursTo}
                  <input type="time" value={v.availTo} onChange={(e) => set({ availTo: e.target.value })} className={`${inputClass} w-auto`} />
                </label>
                {(v.availFrom || v.availTo) && (
                  <button type="button" className="min-h-11 text-sm font-semibold text-bo-accent underline" onClick={() => set({ availFrom: "", availTo: "" })}>{t.backoffice.settings.shopInfo.hoursClear}</button>
                )}
              </div>
              {v.availFrom && v.availTo && (
                <div role="radiogroup" aria-label={it.hoursMode} className="flex flex-wrap gap-2">
                  <span className="w-full text-sm font-semibold">{it.hoursMode}</span>
                  {(["hide", "show"] as const).map((m) => (
                    <label key={m} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-4 text-sm ${v.availMode === m ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
                      <input type="radio" name="avail-mode" checked={v.availMode === m} onChange={() => set({ availMode: m })} className="h-5 w-5 accent-bo-accent" />
                      {m === "hide" ? it.hoursHide : it.hoursShow}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          </>
        )}

        {settings.upsellsOn && (
          <PickList
            label={it.goesWith}
            hint={it.goesWithHint}
            chosen={v.goesWith}
            options={products.filter((p) => p.id !== productId && p.kind === "item").map((p) => ({ id: p.id, label: p.name }))}
            max={GOES_WITH_MAX}
            onChange={(ids) => set({ goesWith: ids })}
            addLabel={r.sw.cartUpsellAdd}
          />
        )}

        {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primaryButton} disabled={pending || !dirty} onClick={save}>{pending ? r.addon.saving : it.save}</button>
          <span role="status" className="text-sm font-semibold text-status-paid-fg">{done && !dirty ? r.addon.saved : ""}</span>
        </div>
      </div>
    </Card>
  );
}

/** Item page "Meal deal" card (when meal deals are on). */
export function DealCard({
  productId,
  initial,
  isDeal,
  hasOptions,
  products,
  isOwner,
}: {
  productId: string;
  initial: DealStepRow[];
  isDeal: boolean;
  hasOptions: boolean;
  products: ProductInfo[];
  isOwner: boolean;
}) {
  const d = r.deal;
  const toForm = (rows: DealStepRow[]): DealStepForm[] =>
    rows.map((s) => ({
      name: ownerText(s.name, "en"),
      items: s.items.map((i) => ({ productId: i.productId, upgrade: String(i.upgrade), ...(isOwner ? { cost: i.cost === null ? "" : String(i.cost) } : {}) })),
    }));
  const empty: DealStepForm[] = [{ name: "", items: [] }, { name: "", items: [] }];
  const [on, setOn] = useState(isDeal);
  const [steps, setSteps] = useState<DealStepForm[]>(initial.length ? toForm(initial) : empty);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  const choices = products.filter((p) => p.kind === "item" && p.id !== productId);
  const nameOf = (id: string) => choices.find((p) => p.id === id)?.name ?? "—";
  const setStep = (i: number, s: DealStepForm) => {
    setSteps((x) => x.map((y, j) => (j === i ? s : y)));
    setDone(false);
  };

  const save = (asDeal: boolean) => {
    if (asDeal) {
      const p = dealProblems(steps)[0];
      if (p) return setError(d.problems[p]);
    }
    setError(null);
    start(async () => {
      const res = await saveDealAction(productId, asDeal ? steps : null);
      if (res.ok) setDone(true);
      else setError(res.error);
    });
  };

  return (
    <Card>
      <h2 className="font-bo-heading text-lg font-semibold">{d.cardTitle}</h2>
      <p className="mb-4 text-sm text-bo-muted">{d.cardIntro}</p>
      {hasOptions ? (
        <p className="text-sm text-bo-muted">{d.noOptions}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <Toggle
            label={d.makeDeal}
            checked={on}
            onChange={(x) => {
              setOn(x);
              setDone(false);
              if (!x && isDeal) save(false);
            }}
          />
          {on && (
            <>
              <ol className="flex flex-col gap-3">
                {steps.map((s, i) => (
                  <li key={i} className="flex flex-col gap-3 rounded-xl border border-bo-border p-3">
                    <div className="flex items-end gap-2">
                      <label className="flex flex-1 flex-col gap-1 text-sm font-semibold">
                        {fill(d.stepName, { n: i + 1 })}
                        <input value={s.name} maxLength={40} placeholder={d.stepPlaceholder} onChange={(e) => setStep(i, { ...s, name: e.target.value })} className={inputClass} />
                      </label>
                      {steps.length > 2 && (
                        <button type="button" aria-label={fill(d.removeStep, { n: i + 1 })} onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} className="flex h-11 w-11 items-center justify-center rounded-full text-status-refused-fg hover:bg-bo-page">✕</button>
                      )}
                    </div>
                    <p className="text-sm font-semibold">{d.stepItems}</p>
                    <ul className="flex flex-col gap-2">
                      {s.items.map((x, k) => (
                        <li key={x.productId} className="flex flex-wrap items-end gap-2 rounded-xl bg-bo-page p-2">
                          <span className="min-w-32 flex-1 self-center text-sm font-medium">{nameOf(x.productId)}</span>
                          <label className="flex w-28 flex-col gap-1 text-xs font-semibold">
                            {d.upgrade}
                            <input inputMode="decimal" value={x.upgrade} onChange={(e) => setStep(i, { ...s, items: s.items.map((y, j) => (j === k ? { ...y, upgrade: e.target.value } : y)) })} className={inputClass} />
                          </label>
                          {isOwner && (
                            <label className="flex w-28 flex-col gap-1 text-xs font-semibold">
                              {d.cost}
                              <input inputMode="decimal" value={x.cost ?? ""} onChange={(e) => setStep(i, { ...s, items: s.items.map((y, j) => (j === k ? { ...y, cost: e.target.value } : y)) })} className={inputClass} />
                            </label>
                          )}
                          <button type="button" aria-label={fill(d.removeItem, { name: nameOf(x.productId) })} onClick={() => setStep(i, { ...s, items: s.items.filter((_, j) => j !== k) })} className="flex h-11 w-11 items-center justify-center rounded-full text-bo-muted hover:bg-white">✕</button>
                        </li>
                      ))}
                    </ul>
                    <select
                      aria-label={`${fill(d.stepName, { n: i + 1 })}: ${d.addItem}`}
                      value=""
                      onChange={(e) => e.target.value && setStep(i, { ...s, items: [...s.items, { productId: e.target.value, upgrade: "0", ...(isOwner ? { cost: "" } : {}) }] })}
                      className={`${inputClass} w-auto max-w-full`}
                    >
                      <option value="">{d.addItem}</option>
                      {choices.filter((p) => !s.items.some((x) => x.productId === p.id)).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <p className="text-xs text-bo-muted">{d.upgradeHint}</p>
                  </li>
                ))}
              </ol>
              {steps.length < DEAL_STEPS_MAX && (
                <button type="button" className={`${secondaryButton} w-fit`} onClick={() => setSteps((x) => [...x, { name: "", items: [] }])}>{d.addStep}</button>
              )}
              {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={primaryButton} disabled={pending} onClick={() => save(true)}>{pending ? r.addon.saving : d.save}</button>
                <span role="status" className="text-sm font-semibold text-status-paid-fg">{done ? r.addon.saved : ""}</span>
              </div>
            </>
          )}
          {!on && error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
        </div>
      )}
    </Card>
  );
}
