"use client";

import { useState } from "react";
import { fill, t } from "@/lib/i18n";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreProduct } from "@/lib/storefront/types";
import { ProductCard, type CardData } from "./kit";

export type Shade = { name: string; swatch: string; productIds: string[] };

/** Colour dots from one option type; tap a shade → the items that have it. */
export function ShadeFinder({
  shades,
  products,
  cards,
  theme,
}: {
  shades: Shade[];
  products: StoreProduct[];
  cards: Record<string, CardData>;
  theme: ThemeId;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const shade = shades.find((s) => s.name === chosen) ?? null;
  const shown = shade ? products.filter((p) => shade.productIds.includes(p.id)) : products;
  const skin = SKINS[theme];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t.shop.defaults.shadeFinder}>
        <button type="button" aria-pressed={!shade} onClick={() => setChosen(null)} className={!shade ? skin.chipOn : skin.chip}>
          {t.shop.shadeAll}
        </button>
        {shades.map((s) => (
          <button
            key={s.name}
            type="button"
            aria-pressed={chosen === s.name}
            aria-label={s.name}
            title={s.name}
            onClick={() => setChosen(chosen === s.name ? null : s.name)}
            className={`flex h-11 w-11 items-center justify-center rounded-full border-2 transition-transform ${chosen === s.name ? "scale-110 border-sf-text" : "border-transparent"}`}
          >
            <span className="h-8 w-8 rounded-full border border-sf-border" style={{ backgroundColor: s.swatch }} />
          </button>
        ))}
      </div>
      {shade && <p className="text-sm font-semibold">{fill(t.shop.shadeItems, { shade: shade.name })}</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {shown.slice(0, 8).map((p) => (
          <li key={p.id}>
            <ProductCard product={p} data={cards[p.id]} />
          </li>
        ))}
      </ul>
    </div>
  );
}
