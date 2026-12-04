"use client";

import { useId, useMemo, useState } from "react";
import { fill, t } from "@/lib/i18n";
import { matchesSearch } from "@/lib/i18n/search";
import { SHOP_PAGES, type LinkTarget } from "@/lib/storefront/section-types";
import { pickerValue, targetFromPicker, customLinkProblem } from "@/lib/storefront/link-picker";
import type { CatalogLabel } from "@/lib/settings/types";
import { Field, inputClass, TextField } from "./kit";

const lp = () => t.backoffice.shopPage.linkPicker;

/**
 * "Choose a page": every link field (section buttons, tiles, circles,
 * footer links, Link in bio). Saves the CHOICE (a page, a collection, an
 * item…), not an address — see LinkTarget. "Custom link" = https only.
 */
export function LinkPicker({
  label,
  value,
  onChange,
  labels,
  products,
  allowNone = true,
}: {
  label: string;
  value: LinkTarget;
  onChange: (v: LinkTarget) => void;
  labels: CatalogLabel[];
  products: { id: string; name: string }[];
  allowNone?: boolean;
}) {
  const id = useId();
  const collections = labels.filter((l) => l.kind === "collection").map((l) => l.name);
  const categories = labels.filter((l) => l.kind === "category").map((l) => l.name);
  // A saved collection / category that isn't in the lists any more still shows.
  if (value.to === "collection" && value.collection && !collections.includes(value.collection)) collections.push(value.collection);
  if (value.to === "category" && value.category && !categories.includes(value.category)) categories.push(value.category);
  const current = pickerValue(value);

  return (
    <div className="flex flex-col gap-3">
      <Field label={label} htmlFor={id}>
        <select id={id} value={current} onChange={(e) => onChange(targetFromPicker(e.target.value, value))} className={inputClass}>
          {allowNone && <option value="none">{lp().none}</option>}
          <optgroup label={lp().pages}>
            {SHOP_PAGES.map((p) => (
              <option key={p} value={`page:${p}`}>{lp().page[p]}</option>
            ))}
          </optgroup>
          {collections.length > 0 && (
            <optgroup label={lp().collections}>
              {collections.map((c) => (
                <option key={c} value={`collection:${c}`}>{c}</option>
              ))}
            </optgroup>
          )}
          {categories.length > 0 && (
            <optgroup label={lp().categories}>
              {categories.map((c) => (
                <option key={c} value={`category:${c}`}>{c}</option>
              ))}
            </optgroup>
          )}
          <optgroup label={lp().other}>
            <option value="product">{lp().product}</option>
            <option value="link">{lp().custom}</option>
          </optgroup>
        </select>
      </Field>
      {value.to === "product" && <ProductSearch value={value.product_id ?? ""} products={products} onChange={(product_id) => onChange({ to: "product", product_id })} />}
      {value.to === "link" && (
        <TextField
          label={lp().customLabel}
          hint={lp().customHint}
          value={value.link ?? ""}
          type="url"
          inputMode="url"
          placeholder="https://…"
          error={customLinkProblem(value.link ?? "") ?? undefined}
          onChange={(x) => onChange({ to: "link", link: x.trim() })}
        />
      )}
    </div>
  );
}

/** Search the shop's items by name and pick one. */
function ProductSearch({ value, products, onChange }: { value: string; products: { id: string; name: string }[]; onChange: (id: string) => void }) {
  const id = useId();
  const [q, setQ] = useState("");
  const chosen = products.find((p) => p.id === value);
  const found = useMemo(() => (q.trim() ? products.filter((p) => matchesSearch(p.name, q)) : products).slice(0, 8), [q, products]);
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-bo-border p-3">
      <p className="text-sm">
        {chosen ? fill(lp().chosen, { name: chosen.name }) : <span className="text-bo-muted">{lp().noneChosen}</span>}
      </p>
      <label htmlFor={id} className="text-sm font-semibold">{lp().search}</label>
      <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} className={inputClass} placeholder={lp().searchPlaceholder} />
      <ul className="flex flex-col">
        {found.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              aria-pressed={p.id === value}
              onClick={() => onChange(p.id)}
              className={`flex min-h-11 w-full items-center rounded-lg px-3 text-start text-sm ${p.id === value ? "bg-bo-accent/10 font-semibold" : "hover:bg-bo-page"}`}
            >
              {p.name}
            </button>
          </li>
        ))}
        {found.length === 0 && <li className="px-3 py-2 text-sm text-bo-muted">{lp().noMatch}</li>}
      </ul>
    </div>
  );
}
