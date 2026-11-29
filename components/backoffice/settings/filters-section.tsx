"use client";

import Link from "next/link";
import { useState } from "react";
import { saveFiltersAction } from "@/app/dashboard/settings/design-actions";
import { fill, t } from "@/lib/i18n";
import type { DesignData } from "@/lib/backoffice/design";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import type { ShopSettings } from "@/lib/settings/types";
import { filterKey, MAX_FILTERS, optionNames, possibleFilters, type FilterDef } from "@/lib/storefront/filters";
import { defaultFilters, SHOP_TYPES } from "@/lib/storefront/shopTypes";
import { Note, SectionCard, secondaryButton, useReadOnly, useSection } from "./kit";

const fl = t.backoffice.settings.filters;
const labels = t.shop.filterLabels;

/** A filter's name as the owner sees it ("Category", "Option: Size"). */
const nameOf = (f: FilterDef) => (f.kind === "option" ? fill(fl.option, { name: f.name }) : labels[f.kind]);

/**
 * Settings → Filters: tick the filters the shop page shows and put them in
 * order (drag on a computer, ↑ ↓ on phones). Only filters with data show
 * on the shop. Owners edit; staff see it read-only.
 */
export function FiltersSection({ settings, design }: { settings: ShopSettings; design?: DesignData }) {
  const readOnly = useReadOnly();
  const products = design?.products ?? [];
  const asOptions = products.map((p) => ({ optionTypes: p.optionTypes.map((o) => ({ ...o, id: "", position: 1 as const, values: [] })) }));
  const own = optionNames(asOptions);
  const sec = useSection<{ on: FilterDef[] }>({ on: settings.filters });
  const on = sec.value.on;
  const onKeys = new Set(on.map(filterKey));
  // Ticked ones first (their order), then the rest.
  const all = [...on, ...possibleFilters(asOptions).filter((f) => !onKeys.has(filterKey(f)))];
  const [dragKey, setDragKey] = useState<string | null>(null);
  const type = SHOP_TYPES[settings.shopType];

  const set = (next: FilterDef[]) => {
    sec.setValue({ on: next.slice(0, MAX_FILTERS) });
    sec.setSavedAt(0);
  };
  const toggle = (f: FilterDef) => set(onKeys.has(filterKey(f)) ? on.filter((x) => filterKey(x) !== filterKey(f)) : [...on, f]);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= on.length || from === to) return;
    const next = [...on];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    set(next);
  };

  /** Is there any item that would give this filter something to show? */
  const hasData = (f: FilterDef) => {
    switch (f.kind) {
      case "category": return products.some((p) => p.categories.length > 0);
      case "collection": return products.some((p) => !!p.collection);
      case "brand": return products.some((p) => !!p.brand?.trim());
      case "option": return own.some((n) => n.toLowerCase() === f.name.toLowerCase());
      default: return products.length > 0;
    }
  };

  function applyDefaults() {
    if (!window.confirm(fill(fl.applyConfirm, { type: type.label }))) return;
    set(defaultFilters(settings.shopType, own));
  }

  return (
    <SectionCard
      id="filters"
      title={fl.title}
      intro={fl.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(({ on: list }) => saveFiltersAction(list))}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm">
          <b>{fill(fl.shopType, { type: type.label })}</b>{" "}
          <Link href={`${SETTINGS_BASE}/shop-info`} className="inline-flex min-h-11 items-center font-semibold text-bo-accent underline">{fl.change}</Link>
        </span>
        {!readOnly && (
          <button type="button" className={secondaryButton} onClick={applyDefaults}>{fill(fl.applyDefaults, { type: type.label })}</button>
        )}
      </div>
      {!readOnly && <p className="hidden text-sm text-bo-muted md:block">{fl.dragHint}</p>}
      {on.length === 0 && <Note>{fl.empty}</Note>}

      <ul className="flex flex-col gap-2">
        {all.map((f) => {
          const key = filterKey(f);
          const checked = onKeys.has(key);
          const i = on.findIndex((x) => filterKey(x) === key);
          const name = nameOf(f);
          return (
            <li
              key={key}
              draggable={!readOnly && checked}
              onDragStart={(e) => {
                setDragKey(key);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (dragKey && checked && dragKey !== key) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = on.findIndex((x) => filterKey(x) === dragKey);
                if (from >= 0 && i >= 0) move(from, i);
                setDragKey(null);
              }}
              onDragEnd={() => setDragKey(null)}
              className={`flex flex-wrap items-center gap-2 rounded-xl border bg-white p-2 ${checked ? "border-bo-accent/50" : "border-bo-border"} ${dragKey === key ? "opacity-50" : ""}`}
            >
              {!readOnly && checked && <span aria-hidden className="hidden cursor-grab select-none px-1 text-xl text-bo-muted md:inline">⠿</span>}
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 px-1">
                <input type="checkbox" checked={checked} onChange={() => toggle(f)} className="h-5 w-5 shrink-0 accent-bo-accent" />
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold [overflow-wrap:anywhere]">{name}</span>
                  {!hasData(f) && <span className="text-xs text-bo-muted">{fl.noData}</span>}
                </span>
              </label>
              {checked && !readOnly && (
                <span className="flex gap-1">
                  <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={fill(fl.moveUp, { name })} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                  <button type="button" className={`${secondaryButton} min-w-11 px-2`} aria-label={fill(fl.moveDown, { name })} disabled={i === on.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
