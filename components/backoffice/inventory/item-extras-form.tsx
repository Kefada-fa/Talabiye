"use client";

import { useState } from "react";
import { newUntil } from "@/lib/storefront/new-badge";
import { fill, t } from "@/lib/i18n";
import { withText, type Localized } from "@/lib/i18n/owner-text";
import { matchesSearch } from "@/lib/i18n/search";
import type { ItemForm } from "@/lib/inventory/form";
import { beirutInputToIso, isoToBeirutInput } from "@/lib/inventory/time";
import type { InvItem } from "@/lib/inventory/types";
import { Choice, dangerButton, inputClass, Note, secondaryButton, TextField } from "@/components/backoffice/settings/kit";

const x = t.backoffice.inventory.extras;

/** English value of a per-language text (other languages are kept). */
const en = (l: Localized | null | undefined) => l?.en ?? "";

/**
 * "Shop page extras" on the item form: sale end date, badge, details rows,
 * "In the box", related items. All optional; empty = not shown.
 * Forms edit ENGLISH for now — Arabic/French values already stored are kept.
 */
export function ItemExtrasForm({
  form,
  setForm,
  errors,
  items,
}: {
  form: ItemForm;
  setForm: (f: ItemForm) => void;
  errors: Record<string, string>;
  items: InvItem[]; // the shop's items (for "related")
}) {
  const set = <K extends keyof ItemForm>(k: K, v: ItemForm[K]) => setForm({ ...form, [k]: v });
  const [now] = useState(() => Date.now()); // the time the form opened
  const [query, setQuery] = useState("");
  const hasSale = form.salePrice.trim() !== "";
  const others = items.filter((it) => it.id !== form.id);
  const picked = new Set(form.relatedIds);
  const shown = others.filter((it) => picked.has(it.id) || matchesSearch(query, it.name, it.code)).slice(0, 30);
  const err = (k: string) => errors[k] && <p className="text-sm font-medium text-status-refused-fg">{errors[k]}</p>;

  return (
    <div className="flex flex-col gap-6">
      {/* ---- Sale end date ---- */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="sale-ends" className="text-sm font-semibold">{x.saleEnds}</label>
        <div className="flex flex-wrap gap-2">
          <input
            id="sale-ends"
            type="datetime-local"
            disabled={!hasSale}
            value={isoToBeirutInput(form.saleEndsAt)}
            onChange={(e) => set("saleEndsAt", beirutInputToIso(e.target.value))}
            className={`${inputClass} max-w-64`}
          />
          {form.saleEndsAt && (
            <button type="button" className={secondaryButton} onClick={() => set("saleEndsAt", null)}>{x.saleEndsClear}</button>
          )}
        </div>
        <p className="text-sm text-bo-muted">{hasSale ? x.saleEndsHint : x.saleEndsNeedsSale}</p>
      </div>

      {/* ---- "New" badge: automatic for 20 days, or the owner's choice ---- */}
      <div className="flex flex-col gap-2">
        <Choice
          label={x.newMode}
          value={form.newMode}
          onChange={(v) => set("newMode", v as ItemForm["newMode"])}
          options={[
            { value: "auto", label: x.newAuto },
            { value: "on", label: x.newOn },
            { value: "off", label: x.newOff },
          ]}
        />
        <p className="text-sm text-bo-muted">
          {form.newMode === "auto" && (
            (() => {
              const until = newUntil(form.createdAt ?? new Date(now).toISOString());
              const date = until.toLocaleDateString(t.locale, { timeZone: "Asia/Beirut", day: "numeric", month: "short", year: "numeric" });
              return until.getTime() > now ? fill(x.newUntil, { date }) : fill(x.newEnded, { date });
            })()
          )}{" "}
          {x.newHint}
        </p>
      </div>

      {/* ---- Badge ---- */}
      <div className="flex flex-col gap-3">
        <Choice
          label={x.badge}
          value={form.badgeType || "none"}
          onChange={(v) => set("badgeType", v === "none" ? "" : (v as ItemForm["badgeType"]))}
          options={[
            { value: "none", label: x.badgeNone },
            { value: "bestseller", label: x.badgeBestseller },
            { value: "custom", label: x.badgeCustom },
          ]}
        />
        {form.badgeType === "custom" && (
          <TextField
            label={x.badgeText}
            value={en(form.badgeText)}
            onChange={(v) => set("badgeText", withText(form.badgeText, "en", v))}
            error={errors.badgeText}
            className="max-w-64"
          />
        )}
      </div>

      {/* ---- Details rows ---- */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold">{x.details}</span>
        <p className="text-sm text-bo-muted">{x.detailsHint}</p>
        {form.details.map((row, i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-start gap-2">
              <input
                aria-label={`${x.detailLabel} ${i + 1}`}
                placeholder={x.detailLabel}
                maxLength={40}
                value={en(row.label)}
                onChange={(e) => set("details", form.details.map((r, j) => (j === i ? { ...r, label: withText(r.label, "en", e.target.value) ?? {} } : r)))}
                className={`${inputClass} min-w-0 flex-1 basis-36`}
                aria-invalid={!!errors[`detail:${i}:label`]}
              />
              <input
                aria-label={`${x.detailValue} ${i + 1}`}
                placeholder={x.detailValue}
                maxLength={300}
                value={en(row.value)}
                onChange={(e) => set("details", form.details.map((r, j) => (j === i ? { ...r, value: withText(r.value, "en", e.target.value) ?? {} } : r)))}
                className={`${inputClass} min-w-0 flex-[2] basis-52`}
                aria-invalid={!!errors[`detail:${i}:value`]}
              />
              <button type="button" className={dangerButton} aria-label={x.removeRow} onClick={() => set("details", form.details.filter((_, j) => j !== i))}>✕</button>
            </div>
            {err(`detail:${i}:label`)}
            {err(`detail:${i}:value`)}
          </div>
        ))}
        {err("details")}
        {form.details.length < 20 && (
          <button type="button" className={`${secondaryButton} w-fit`} onClick={() => set("details", [...form.details, { label: {}, value: {} }])}>
            + {x.addDetail}
          </button>
        )}
      </div>

      {/* ---- In the box ---- */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold">{x.inTheBox}</span>
        <p className="text-sm text-bo-muted">{x.inTheBoxHint}</p>
        {form.inTheBox.map((line, i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex gap-2">
              <input
                aria-label={`${x.boxItem} ${i + 1}`}
                placeholder={x.boxItem}
                maxLength={80}
                value={en(line)}
                onChange={(e) => set("inTheBox", form.inTheBox.map((l, j) => (j === i ? (withText(l, "en", e.target.value) ?? {}) : l)))}
                className={`${inputClass} min-w-0 flex-1`}
                aria-invalid={!!errors[`box:${i}`]}
              />
              <button type="button" className={dangerButton} aria-label={x.removeRow} onClick={() => set("inTheBox", form.inTheBox.filter((_, j) => j !== i))}>✕</button>
            </div>
            {err(`box:${i}`)}
          </div>
        ))}
        {err("inTheBox")}
        {form.inTheBox.length < 20 && (
          <button type="button" className={`${secondaryButton} w-fit`} onClick={() => set("inTheBox", [...form.inTheBox, {}])}>
            + {x.addBox}
          </button>
        )}
      </div>

      {/* ---- Related items ---- */}
      <div className="flex flex-col gap-3">
        <Choice
          label={x.related}
          value={form.relatedMode}
          onChange={(v) => set("relatedMode", v)}
          options={[
            { value: "collection", label: x.relatedCollection },
            { value: "picked", label: x.relatedPicked },
            { value: "none", label: x.relatedNone },
          ]}
        />
        {form.relatedMode === "picked" && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="search"
                aria-label={x.relatedSearch}
                placeholder={x.relatedSearch}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={`${inputClass} min-w-0 flex-1`}
              />
              <span className="text-sm text-bo-muted">{fill(x.relatedCount, { count: form.relatedIds.length })}</span>
            </div>
            <ul className="flex max-h-72 flex-col divide-y divide-bo-border overflow-y-auto rounded-xl border border-bo-border">
              {shown.map((it) => {
                const on = picked.has(it.id);
                return (
                  <li key={it.id}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && form.relatedIds.length >= 8}
                        onChange={() => set("relatedIds", on ? form.relatedIds.filter((id) => id !== it.id) : [...form.relatedIds, it.id])}
                        className="h-5 w-5 accent-bo-accent"
                      />
                      <span className="min-w-0 flex-1 truncate">{it.name}</span>
                      {it.code && <span className="text-xs text-bo-muted">{it.code}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
            {err("related")}
          </div>
        )}
      </div>

      <Note>{x.intro}</Note>
    </div>
  );
}
