"use client";

import { useRef } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import type { Localized } from "@/lib/i18n/owner-text";
import {
  choiceProblems,
  groupMin,
  missingDealSteps,
  pickDeal,
  toggleAddon,
  type LineChoices,
  type StoreAddonGroup,
  type StoreDealStep,
} from "@/lib/restaurant/choices";
import { choiceRule, KITCHEN_NOTE_MAX, soldOutNow } from "@/lib/restaurant/menu";
import { txt, type Reader } from "@/lib/storefront/view";
import type { PhotoFocus } from "@/components/photo/focused-photo";
import { ShopImage } from "./shop-image";

const d = t.dish;

export type DealItemInfo = { name: string; photo: string | null; focus?: PhotoFocus; canPick: boolean };

/** What the dish needs before it can be added (the first missing thing), or null. */
export function missingChoice(
  groups: StoreAddonGroup[],
  steps: StoreDealStep[],
  value: LineChoices,
  dealItems: Record<string, DealItemInfo>,
  reader: Reader,
  now: number,
): string | null {
  const step = missingDealSteps(steps, value.deal, (id) => !!dealItems[id]?.canPick)[0];
  if (step) return fill(d.needStep, { name: txt(step.name, reader) });
  const p = choiceProblems(groups, value, now).find((x) => x.kind === "required" || x.kind === "min");
  if (p && "groupId" in p) return fill(d.needGroup, { name: txt(groups.find((g) => g.id === p.groupId)?.name, reader) });
  return null;
}

/** How the picks read in the cart ("Bread: Saj", "No onions", "Burger: Classic", "Note: …"). */
export function choiceLines(
  groups: StoreAddonGroup[],
  steps: StoreDealStep[],
  leaveOut: Localized[],
  value: LineChoices,
  dealItems: Record<string, DealItemInfo>,
  reader: Reader,
): string[] {
  const out: string[] = [];
  for (const s of steps) {
    const p = value.deal.find((x) => x.stepId === s.id);
    if (p && dealItems[p.productId]) out.push(fill(d.stepPick, { step: txt(s.name, reader), item: dealItems[p.productId].name }));
  }
  for (const g of groups) {
    const names = g.options.filter((o) => value.addons.some((a) => a.groupId === g.id && a.optionId === o.id)).map((o) => txt(o.name, reader));
    if (names.length) out.push(fill(d.groupLine, { group: txt(g.name, reader), options: names.join(", ") }));
  }
  for (const r of value.removals) {
    const entry = leaveOut.find((x) => (x.en ?? "") === r);
    out.push(fill(d.without, { name: entry ? txt(entry, reader) : r }));
  }
  if (value.note.trim()) out.push(fill(d.noteLine, { note: value.note.trim() }));
  return out;
}

/** The English text of a leave-out entry = its identity in the cart (owners edit English). */
export const removalKey = (x: Localized) => x.en ?? "";

/**
 * The picks panel: meal deal steps (one item each, the next step comes into
 * view by itself), add-on groups (required first with a REQUIRED chip,
 * "Choose up to N · N chosen", other options off at the max, sold-out
 * options off), Leave out chips, and the kitchen note.
 */
export function DishChoices({
  groups,
  steps,
  dealItems,
  leaveOut,
  kitchenNoteOn,
  reader,
  value,
  onChange,
  now,
  idBase,
}: {
  groups: StoreAddonGroup[];
  steps: StoreDealStep[];
  dealItems: Record<string, DealItemInfo>;
  leaveOut: Localized[];
  kitchenNoteOn: boolean;
  reader: Reader;
  value: LineChoices;
  onChange: (v: LineChoices) => void;
  now: number;
  idBase: string;
}) {
  const stepRefs = useRef<(HTMLFieldSetElement | null)[]>([]);
  // Required groups first, then the optional ones (each in the owner's order).
  const ordered = [...groups.filter((g) => g.required), ...groups.filter((g) => !g.required)];

  const chooseStep = (i: number, productId: string) => {
    const next = { ...value, deal: pickDeal(value.deal, steps[i].id, productId) };
    onChange(next);
    // Auto-advance: the next step without a pick comes into view.
    const nextIndex = steps.findIndex((s, j) => j > i && !next.deal.some((p) => p.stepId === s.id));
    const el = nextIndex >= 0 ? stepRefs.current[nextIndex] : null;
    if (el) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(() => el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" }), 120);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* ---------- meal deal steps ---------- */}
      {steps.map((s, i) => {
        const picked = value.deal.find((p) => p.stepId === s.id)?.productId;
        const nextMissing = steps.find((x, j) => j > i && !value.deal.some((p) => p.stepId === x.id));
        return (
          <fieldset key={s.id} ref={(el) => { stepRefs.current[i] = el; }} className="flex scroll-mt-4 flex-col gap-3">
            <legend className="mb-2 flex w-full flex-wrap items-baseline justify-between gap-2">
              <span className="text-base font-semibold">{txt(s.name, reader)}</span>
              <span className="text-xs text-sf-muted">{fill(d.step, { n: i + 1, total: steps.length })}</span>
            </legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {s.items.map((it) => {
                const info = dealItems[it.productId];
                if (!info) return null;
                const on = picked === it.productId;
                return (
                  <label
                    key={it.productId}
                    className={`relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border-2 bg-sf-surface ${on ? "border-sf-accent" : "border-sf-border"} ${info.canPick ? "" : "cursor-not-allowed opacity-50"} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-sf-accent`}
                  >
                    <input
                      type="radio"
                      name={`${idBase}-step-${s.id}`}
                      className="sr-only"
                      checked={on}
                      disabled={!info.canPick}
                      onChange={() => chooseStep(i, it.productId)}
                    />
                    <ShopImage src={info.photo} focus={info.focus} alt="" sizes="160px" className="aspect-square w-full" />
                    <span className="flex flex-col gap-0.5 p-2 text-sm">
                      <span className="font-semibold leading-snug [overflow-wrap:anywhere]">{info.name}</span>
                      <span className="text-xs text-sf-muted">
                        {!info.canPick ? d.optionSoldOut : it.upgrade > 0 ? fill(d.plus, { price: formatPrice(it.upgrade) }) : ""}
                      </span>
                    </span>
                    {on && (
                      <span aria-hidden className="absolute end-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-sf-accent text-sm font-bold text-sf-on-accent">✓</span>
                    )}
                  </label>
                );
              })}
            </div>
            {picked && nextMissing && <p className="text-sm font-semibold text-sf-accent-text">{fill(d.next, { name: txt(nextMissing.name, reader) })}</p>}
          </fieldset>
        );
      })}

      {/* ---------- add-on groups ---------- */}
      {ordered.map((g) => {
        const rule = choiceRule(g);
        const count = value.addons.filter((a) => a.groupId === g.id).length;
        const full = count >= g.max;
        const ruleText =
          rule.kind === "exactly" ? fill(d.chooseExactly, { n: rule.min }) : rule.kind === "range" ? fill(d.chooseRange, { min: rule.min, max: rule.max }) : fill(d.chooseUpTo, { n: rule.max });
        const hintId = `${idBase}-g-${g.id}-hint`;
        return (
          <fieldset key={g.id} className="flex flex-col gap-2" aria-describedby={hintId}>
            <legend className="mb-1 flex w-full flex-wrap items-center gap-2">
              <span className="text-base font-semibold">{txt(g.name, reader)}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${g.required ? (count >= groupMin(g) ? "bg-sf-surface text-sf-muted" : "bg-sf-accent text-sf-on-accent") : "bg-sf-surface text-sf-muted"}`}
              >
                {g.required ? d.required : d.optional}
              </span>
            </legend>
            <p id={hintId} className="text-sm text-sf-muted">
              {ruleText} · {fill(d.chosen, { n: count })}
            </p>
            <ul className="flex flex-col divide-y divide-sf-border rounded-2xl border border-sf-border bg-sf-surface">
              {g.options.map((o) => {
                const on = value.addons.some((a) => a.groupId === g.id && a.optionId === o.id);
                const out = soldOutNow(o.soldOutUntil, now);
                // At the max, the other options are off (a one-choice group swaps instead).
                const off = out || (!on && full && g.max > 1);
                return (
                  <li key={o.id}>
                    <label className={`flex min-h-12 cursor-pointer items-center gap-3 px-3 ${off ? "cursor-not-allowed opacity-50" : ""}`}>
                      <input
                        type={g.max === 1 ? "radio" : "checkbox"}
                        name={`${idBase}-g-${g.id}`}
                        checked={on}
                        disabled={off}
                        onClick={(e) => {
                          // A radio can be tapped again to clear an optional pick.
                          if (g.max === 1 && on && !g.required) {
                            e.preventDefault();
                            onChange({ ...value, addons: toggleAddon(g, value.addons, o.id, now) });
                          }
                        }}
                        onChange={() => onChange({ ...value, addons: toggleAddon(g, value.addons, o.id, now) })}
                        className="h-5 w-5 shrink-0 accent-sf-accent"
                      />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{txt(o.name, reader)}</span>
                      <span className="shrink-0 text-sm text-sf-muted tabular-nums">
                        {out ? d.optionSoldOut : o.price > 0 ? fill(d.plus, { price: formatPrice(o.price) }) : ""}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        );
      })}

      {/* ---------- leave out ---------- */}
      {leaveOut.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-base font-semibold">{d.leaveOut}</legend>
          <p className="text-sm text-sf-muted">{d.leaveOutHint}</p>
          <div className="flex flex-wrap gap-2">
            {leaveOut.map((x) => {
              const key = removalKey(x);
              const on = value.removals.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ ...value, removals: on ? value.removals.filter((r) => r !== key) : [...value.removals, key] })}
                  className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${on ? "border-sf-text bg-sf-text text-sf-bg" : "border-sf-border bg-sf-surface text-sf-text"}`}
                >
                  {on ? fill(d.without, { name: txt(x, reader) }) : txt(x, reader)}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {/* ---------- kitchen note ---------- */}
      {kitchenNoteOn && (
        <label className="flex flex-col gap-1.5">
          <span className="flex items-baseline justify-between gap-2 text-base font-semibold">
            {d.note}
            <span className="text-xs font-normal text-sf-muted tabular-nums">{value.note.length}/{KITCHEN_NOTE_MAX}</span>
          </span>
          <textarea
            value={value.note}
            maxLength={KITCHEN_NOTE_MAX}
            rows={2}
            placeholder={d.notePlaceholder}
            onChange={(e) => onChange({ ...value, note: e.target.value.slice(0, KITCHEN_NOTE_MAX) })}
            className="rounded-2xl border border-sf-border bg-sf-surface px-4 py-3 text-base text-sf-text placeholder:text-sf-muted focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30"
          />
        </label>
      )}
    </div>
  );
}
