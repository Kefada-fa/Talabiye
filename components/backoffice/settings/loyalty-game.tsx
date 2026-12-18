"use client";

import { useId } from "react";
import { saveGameAction } from "@/app/dashboard/settings/loyalty-actions";
import { fill, t } from "@/lib/i18n";
import type { GameData, LoyaltyData } from "@/lib/loyalty/data";
import {
  chanceText, chanceTotal, MAX_PRIZES, PRIZE_KINDS, starterPrizes, validateGame,
  type GameForm, type GameKind, type PrizeRow,
} from "@/lib/loyalty/game";
import { anyOptionWarning, cheapestVariant, shopOrderTypes, type OrderType } from "@/lib/loyalty/rules";
import { Choice, inputClass, moneyText, Note, primaryButton, secondaryButton, SectionCard, TextField, useSection } from "./kit";

const s = t.backoffice.settings;
const L = t.backoffice.loyalty;
const G = L.game;

let seq = 0;
const newKey = () => `g${++seq}`;
const num = (x: number | null) => (x === null ? "" : String(x));

function formOf(g: GameData): GameForm {
  return {
    kind: g.kind, types: g.types, min: moneyText(g.min), days: String(g.days), budget: g.budget === null ? "" : moneyText(g.budget),
    prizeDays: num(g.prizeDays), prizeMin: moneyText(g.prizeMin),
    prizes: g.prizes.map((p) => ({
      key: p.id, id: p.id, label: p.label, kind: p.kind, value: p.kind === "amount" ? moneyText(p.value) : num(p.value),
      productId: p.productId ?? "", variantId: p.variantId ?? "", chance: String(p.chance), monthMax: num(p.monthMax), active: p.active,
    })),
  };
}

/** Settings → Loyalty → Game (owners): wheel / scratch card, who gets a play, prizes with chances, budget. */
export function LoyaltyGameForm({ data }: { data: LoyaltyData }) {
  const sec = useSection(formOf(data.game!));
  const v = sec.value;
  const e = sec.errors;
  const types = shopOrderTypes(data.dineIn);
  const ctx = { productIds: new Set(data.products.map((p) => p.id)), types, loyaltyOn: (data.settings?.kind ?? "off") !== "off" };
  const set = <K extends keyof GameForm>(k: K, x: GameForm[K]) => {
    sec.update(k, x);
    sec.setError(null);
  };
  const setKind = (k: GameKind) => {
    set("kind", k);
    if (k !== "off" && v.prizes.length === 0) set("prizes", starterPrizes(newKey));
  };
  const total = chanceTotal(v.prizes);
  const chances = chanceText(total);

  return (
    <div className="flex flex-col gap-4 pb-2">
      <SectionCard id="loyalty-game" title={G.title} intro={G.intro} dirty={sec.dirty}>
        <Choice find="game.kind" label={G.kindLabel} value={v.kind} options={(["off", "wheel", "scratch"] as const).map((k) => ({ value: k, label: G.kinds[k] }))} onChange={setKind} />
        {v.kind === "off" ? (
          <p className="text-sm text-bo-muted">{G.offHint}</p>
        ) : (
          <>
            <TypeChecks legend={G.types} types={types} value={v.types} onChange={(x) => set("types", x)} error={e.types} />
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <TextField find="game.min" label={G.min} hint={G.minHint} value={v.min} onChange={(x) => set("min", x)} inputMode="decimal" prefix="$" error={e.min} />
              <TextField find="game.days" label={G.days} value={v.days} onChange={(x) => set("days", x)} inputMode="numeric" error={e.days} />
              <TextField find="game.budget" label={G.budget} hint={G.budgetHint} value={v.budget} onChange={(x) => set("budget", x)} inputMode="decimal" prefix="$" error={e.budget} />
              <TextField find="game.prize-days" label={G.prizeDays} hint={G.prizeDaysHint} value={v.prizeDays} onChange={(x) => set("prizeDays", x)} inputMode="numeric" error={e.prizeDays} />
              <TextField find="game.prize-min" label={G.prizeMin} value={v.prizeMin} onChange={(x) => set("prizeMin", x)} inputMode="decimal" prefix="$" error={e.prizeMin} />
            </div>
            <Prizes rows={v.prizes} data={data} errors={e} chances={chances} onChange={(rows) => set("prizes", rows)} />
          </>
        )}
      </SectionCard>

      {(sec.dirty || sec.savedAt > 0 || sec.error) && (
        <div className="sticky bottom-16 z-10 -mx-4 flex flex-col gap-2 border-t border-bo-border bg-bo-page/95 px-4 py-3 backdrop-blur md:bottom-0 md:mx-0 md:rounded-bo-card md:border">
          {sec.error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{sec.error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={sec.pending || !sec.dirty}
              className={primaryButton}
              onClick={() => sec.save(saveGameAction, (x) => validateGame(x, ctx).errors)}
            >
              {sec.pending ? s.saving : s.delivery.page.saveChanges}
            </button>
            <span role="status" aria-live="polite" className={`text-sm font-semibold ${sec.dirty ? "text-bo-attention-text" : "text-status-paid-fg"}`}>
              {sec.dirty ? s.delivery.page.notSaved : sec.savedAt > 0 ? s.saved : ""}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function TypeChecks({ legend, types, value, onChange, error }: {
  legend: string; types: OrderType[]; value: OrderType[]; onChange: (x: OrderType[]) => void; error?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-semibold text-bo-ink">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {types.map((x) => (
          <label key={x} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-4 py-2 ${value.includes(x) ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white"}`}>
            <input
              type="checkbox"
              className="h-5 w-5 accent-bo-accent"
              checked={value.includes(x)}
              onChange={(ev) => onChange(ev.target.checked ? [...value.filter((y) => y !== x), x] : value.filter((y) => y !== x))}
            />
            {L.earn.types[x]}
          </label>
        ))}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p>}
    </fieldset>
  );
}

function Prizes({ rows, data, errors, chances, onChange }: {
  rows: PrizeRow[]; data: LoyaltyData; errors: Record<string, string>; chances: { ok: boolean; text: string };
  onChange: (rows: PrizeRow[]) => void;
}) {
  const id = useId();
  const patch = (i: number, p: Partial<PrizeRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <section aria-labelledby={`${id}-h`} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`${id}-h`} className="font-semibold">{G.prizes}</h3>
          <p className="text-sm text-bo-muted">{G.prizesIntro}</p>
        </div>
        <span
          role="status"
          aria-live="polite"
          className={`rounded-full px-3 py-1 text-sm font-bold ${chances.ok ? "bg-status-paid-bg text-status-paid-fg" : "bg-bo-attention-bg text-bo-attention-text"}`}
        >
          {chances.text}
        </span>
      </div>
      {rows.length === 0 && <Note tone="warning">{G.none}</Note>}
      <ol className="flex flex-col gap-3">
        {rows.map((r, i) => {
          const item = data.products.find((p) => p.id === r.productId);
          return (
            <li key={r.key} className="flex min-w-0 flex-col gap-3 rounded-xl border border-bo-border bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-bo-muted">{fill(G.prize, { n: i + 1 })}</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={secondaryButton} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${G.up}: ${r.label || i + 1}`}>↑</button>
                  <button type="button" className={secondaryButton} disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`${G.down}: ${r.label || i + 1}`}>↓</button>
                  <button type="button" className={`${secondaryButton} text-status-refused-fg`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>{G.remove}</button>
                </div>
              </div>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <TextField find={null} label={G.label} placeholder={G.labelPlaceholder} value={r.label} onChange={(x) => patch(i, { label: x })} max={40} />
                <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold" htmlFor={`${id}-k${i}`}>
                  {G.type}
                  <select
                    id={`${id}-k${i}`}
                    className={`${inputClass} font-normal`}
                    value={r.kind}
                    onChange={(ev) => patch(i, { kind: ev.target.value as PrizeRow["kind"], value: "", productId: "", variantId: "" })}
                  >
                    {PRIZE_KINDS.map((k) => <option key={k} value={k}>{G.prizeKinds[k]}</option>)}
                  </select>
                </label>
              </div>
              <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                {r.kind === "amount" && <TextField find={null} label={G.amount} value={r.value} onChange={(x) => patch(i, { value: x })} inputMode="decimal" prefix="$" />}
                {r.kind === "percent" && <TextField find={null} label={G.percent} value={r.value} onChange={(x) => patch(i, { value: x })} inputMode="decimal" prefix="%" />}
                {r.kind === "bonus" && <TextField find={null} label={G.bonus} value={r.value} onChange={(x) => patch(i, { value: x })} inputMode="numeric" />}
                {r.kind === "free_item" && (
                  <>
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold" htmlFor={`${id}-i${i}`}>
                      {L.item}
                      <select id={`${id}-i${i}`} className={`${inputClass} font-normal`} value={r.productId} onChange={(ev) => patch(i, { productId: ev.target.value, variantId: cheapestVariant(data.products.find((p) => p.id === ev.target.value)) })}>
                        <option value="">{L.itemPick}</option>
                        {data.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                    {item && item.variants.length > 0 && (
                      <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold" htmlFor={`${id}-o${i}`}>
                        {L.option}
                        <select id={`${id}-o${i}`} className={`${inputClass} font-normal`} value={r.variantId} onChange={(ev) => patch(i, { variantId: ev.target.value })}>
                          <option value="">{L.anyOption}</option>
                          {item.variants.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                        </select>
                      </label>
                    )}
                    {anyOptionWarning(item, r.variantId) && <div className="sm:col-span-3"><Note tone="warning">{anyOptionWarning(item, r.variantId)}</Note></div>}
                  </>
                )}
                <TextField find={null} label={G.chance} value={r.chance} onChange={(x) => patch(i, { chance: x })} inputMode="decimal" prefix="%" />
                {r.kind !== "nothing" && (
                  <TextField find={null} label={G.monthMax} hint={G.monthMaxHint} value={r.monthMax} onChange={(x) => patch(i, { monthMax: x })} inputMode="numeric" />
                )}
              </div>
              <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">
                <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={r.active} onChange={(ev) => patch(i, { active: ev.target.checked })} />
                {G.on}
              </label>
              {errors[`prizes.${i}`] && <p role="alert" className="text-sm font-medium text-status-refused-fg">{errors[`prizes.${i}`]}</p>}
            </li>
          );
        })}
      </ol>
      {rows.length < MAX_PRIZES && (
        <button
          type="button"
          className={`${secondaryButton} w-fit border-dashed`}
          onClick={() => onChange([...rows, { key: newKey(), id: null, label: "", kind: "amount", value: "", productId: "", variantId: "", chance: "", monthMax: "", active: true }])}
        >
          + {G.add}
        </button>
      )}
      {errors.prizes && <p role="alert" className="text-sm font-medium text-status-refused-fg">{errors.prizes}</p>}
    </section>
  );
}
