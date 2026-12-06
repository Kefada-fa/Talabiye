"use client";

import { useId, useMemo, useState } from "react";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { matchesSearch } from "@/lib/i18n/search";
import type { BoardLine, Picker, PickerProduct } from "@/lib/backoffice/tables-types";

const tt = t.backoffice.tables;

export type Picks = {
  variantId: string | null;
  quantity: number;
  addons: { group_id: string; option_id: string }[];
  removals: string[]; // English keys
  note: string;
  deal: { step_id: string; product_id: string }[];
};

export const btn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-bo-border bg-bo-card px-4 text-sm font-semibold hover:bg-bo-page disabled:opacity-50";
export const btnMain = "inline-flex min-h-11 items-center justify-center rounded-xl bg-bo-accent px-4 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-50";
export const input = "min-h-11 w-full rounded-xl border border-bo-border bg-bo-card px-3 text-base";

/** A line's current picks → the form's starting values (saved names matched back to the menu). */
export function picksFromLine(line: BoardLine, p: PickerProduct | undefined, picker: Picker): Picks {
  const addons: Picks["addons"] = [];
  for (const a of line.addons) {
    if (a.groupId && a.optionId) addons.push({ group_id: a.groupId, option_id: a.optionId });
    else if (p) {
      // Older orders kept only names: find the option by any of its names.
      for (const gid of p.groups) {
        const o = picker.groups[gid]?.options.find((x) => x.all.includes(a.name.trim()));
        if (o) {
          addons.push({ group_id: gid, option_id: o.id });
          break;
        }
      }
    }
  }
  const removals = (p?.leaveOut ?? []).filter((l) => line.removals.some((r) => l.all.includes(r.trim()))).map((l) => l.key);
  const deal: Picks["deal"] = [];
  for (const d of line.deal) {
    if (d.stepId && d.productId) deal.push({ step_id: d.stepId, product_id: d.productId });
    else {
      const s = p?.steps.find((x) => x.name === d.step);
      const i = s?.items.find((x) => x.name === d.item);
      if (s && i) deal.push({ step_id: s.id, product_id: i.productId });
    }
  }
  return { variantId: line.variantId, quantity: line.quantity, addons, removals, note: line.note ?? "", deal };
}

const emptyPicks = (p: PickerProduct): Picks => ({
  variantId: p.variants.length === 1 ? p.variants[0].id : null,
  quantity: 1,
  addons: [],
  removals: [],
  note: "",
  deal: p.steps.map((s) => (s.items.length === 1 ? { step_id: s.id, product_id: s.items[0].productId } : null)).filter((x): x is { step_id: string; product_id: string } => !!x),
});

/** Quantity, option, add-ons, leave out, kitchen note, meal-deal picks for one item. */
export function PicksForm({
  product,
  picker,
  start,
  submitLabel,
  busy,
  lockOption = false,
  onSubmit,
  onCancel,
}: {
  product: PickerProduct;
  picker: Picker;
  start?: Picks;
  submitLabel: string;
  busy: boolean;
  lockOption?: boolean; // editing a line: the option stays (cancel + add to change it)
  onSubmit: (p: Picks) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const [p, setP] = useState<Picks>(start ?? emptyPicks(product));
  const [error, setError] = useState<string | null>(null);
  const groups = product.groups.map((g) => picker.groups[g]).filter(Boolean);
  const toggle = (gid: string, oid: string, max: number) =>
    setP((x) => {
      const has = x.addons.some((a) => a.option_id === oid);
      if (has) return { ...x, addons: x.addons.filter((a) => a.option_id !== oid) };
      const inGroup = x.addons.filter((a) => a.group_id === gid);
      // One choice groups: tapping another option swaps it.
      const rest = max === 1 ? x.addons.filter((a) => a.group_id !== gid) : x.addons;
      if (max > 1 && inGroup.length >= max) return x;
      return { ...x, addons: [...rest, { group_id: gid, option_id: oid }] };
    });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (product.variants.length > 0 && !p.variantId) return setError(tt.pick.chooseOption);
    for (const g of groups) {
      const n = p.addons.filter((a) => a.group_id === g.id).length;
      if (g.required && n < Math.max(1, g.min)) return setError(fill(tt.pick.choose, { group: g.name }));
    }
    for (const s of product.steps) if (!p.deal.some((d) => d.step_id === s.id)) return setError(fill(tt.pick.choose, { group: s.name }));
    setError(null);
    onSubmit({ ...p, note: p.note.trim() });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-xl border border-bo-border bg-bo-page p-3">
      <p className="font-semibold">{product.name}</p>
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{tt.pick.quantity}</span>
        <button type="button" className={btn} aria-label={tt.pick.less} onClick={() => setP((x) => ({ ...x, quantity: Math.max(1, x.quantity - 1) }))}>−</button>
        <span className="w-8 text-center text-lg font-bold tabular-nums" aria-live="polite">{p.quantity}</span>
        <button type="button" className={btn} aria-label={tt.pick.more} onClick={() => setP((x) => ({ ...x, quantity: Math.min(99, x.quantity + 1) }))}>+</button>
      </div>
      {product.variants.length > 0 && (
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {tt.pick.option}
          <select className={input} value={p.variantId ?? ""} disabled={lockOption} onChange={(e) => setP((x) => ({ ...x, variantId: e.target.value || null }))}>
            <option value="">—</option>
            {product.variants.map((v) => (
              <option key={v.id} value={v.id}>{v.label}{v.price !== null ? ` · ${formatPrice(v.price)}` : ""}</option>
            ))}
          </select>
        </label>
      )}
      {product.steps.map((s) => (
        <label key={s.id} className="flex flex-col gap-1 text-sm font-semibold">
          {s.name}
          <select className={input} value={p.deal.find((d) => d.step_id === s.id)?.product_id ?? ""}
            onChange={(e) => setP((x) => ({ ...x, deal: [...x.deal.filter((d) => d.step_id !== s.id), ...(e.target.value ? [{ step_id: s.id, product_id: e.target.value }] : [])] }))}>
            <option value="">—</option>
            {s.items.map((i) => <option key={i.productId} value={i.productId}>{i.name}{i.upgrade > 0 ? ` +${formatPrice(i.upgrade)}` : ""}</option>)}
          </select>
        </label>
      ))}
      {groups.map((g) => (
        <fieldset key={g.id} className="flex flex-col gap-1">
          <legend className="text-sm font-semibold">{g.name}{g.required ? ` · ${tt.pick.required}` : ""}{g.max > 1 ? ` · ${fill(tt.pick.upTo, { n: g.max })}` : ""}</legend>
          <div className="flex flex-wrap gap-2">
            {g.options.map((o) => {
              const on = p.addons.some((a) => a.option_id === o.id);
              return (
                <button key={o.id} type="button" aria-pressed={on} onClick={() => toggle(g.id, o.id, g.max)}
                  className={`min-h-11 rounded-full border px-3 text-sm ${on ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-bo-card"}`}>
                  {o.name}{o.price > 0 ? ` +${formatPrice(o.price)}` : ""}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      {product.leaveOut.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-semibold">{tt.pick.leaveOut}</legend>
          <div className="flex flex-wrap gap-2">
            {product.leaveOut.map((l) => {
              const on = p.removals.includes(l.key);
              return (
                <button key={l.key} type="button" aria-pressed={on}
                  onClick={() => setP((x) => ({ ...x, removals: on ? x.removals.filter((r) => r !== l.key) : [...x.removals, l.key] }))}
                  className={`min-h-11 rounded-full border px-3 text-sm ${on ? "border-bo-ink bg-bo-ink text-white" : "border-bo-border bg-bo-card"}`}>
                  {fill(t.dish.without, { name: l.label })}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {product.noteOn && (
        <label className="flex flex-col gap-1 text-sm font-semibold" htmlFor={`${uid}-note`}>
          {tt.pick.note}
          <input id={`${uid}-note`} className={input} maxLength={140} value={p.note} onChange={(e) => setP((x) => ({ ...x, note: e.target.value }))} />
        </label>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-status-refused-fg">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnMain} disabled={busy}>{submitLabel}</button>
        <button type="button" className={btn} onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </form>
  );
}

/** "+ Add item": search the menu, then the picks form. */
export function ItemPicker({ picker, busy, onAdd, onCancel }: { picker: Picker; busy: boolean; onAdd: (product: PickerProduct, p: Picks) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<PickerProduct | null>(null);
  const list = useMemo(() => picker.products.filter((p) => p.dineIn && (!q.trim() || matchesSearch(q, p.name))).slice(0, 40), [picker.products, q]);
  if (chosen) return <PicksForm product={chosen} picker={picker} submitLabel={tt.pick.add} busy={busy} onSubmit={(p) => onAdd(chosen, p)} onCancel={() => setChosen(null)} />;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-bo-border bg-bo-page p-3">
      <label className="flex flex-col gap-1 text-sm font-semibold">
        {tt.pick.search}
        <input className={input} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </label>
      <ul className="flex max-h-72 flex-col overflow-y-auto">
        {list.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => setChosen(p)} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-start hover:bg-bo-card">
              <span>{p.name}</span>
              <span className="text-sm tabular-nums text-bo-muted">{formatPrice(p.price)}</span>
            </button>
          </li>
        ))}
        {list.length === 0 && <li className="p-2 text-sm text-bo-muted">{tt.pick.none}</li>}
      </ul>
      <button type="button" className={btn} onClick={onCancel}>{t.common.cancel}</button>
    </div>
  );
}

/** The picks → place_order's item ({product_id, variant_id, quantity, choices}). */
export const itemOf = (productId: string, p: Picks) => ({
  product_id: productId,
  variant_id: p.variantId,
  quantity: p.quantity,
  choices: { addons: p.addons, removals: p.removals, note: p.note, deal: p.deal },
});
