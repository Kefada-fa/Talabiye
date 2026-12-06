"use client";

import { useState, useTransition } from "react";
import { saveItemSaleRulesAction } from "@/app/dashboard/restaurant-actions";
import { Card } from "@/components/backoffice/ui";
import { t } from "@/lib/i18n";
import type { OrderType } from "@/lib/restaurant/order-type";

const o = t.orderTypes;

/**
 * Item page card (items + meal deals, every shop type): "Available for"
 * Delivery / Pickup / Dine-in, and "TVA exempt" (owners, when TVA is on).
 */
export function ItemSaleRules({
  productId,
  initialTypes,
  initialExempt,
  offered,
  tvaOn,
  isOwner,
}: {
  productId: string;
  initialTypes: OrderType[];
  initialExempt: boolean;
  offered: OrderType[]; // types this shop uses (Dine-in only for restaurants)
  tvaOn: boolean;
  isOwner: boolean;
}) {
  const [types, setTypes] = useState(initialTypes);
  const [exempt, setExempt] = useState(initialExempt);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const dirty = types.join() !== initialTypes.join() || exempt !== initialExempt;
  const shown = offered.length ? offered : (["delivery", "pickup"] as OrderType[]);

  function toggle(x: OrderType) {
    setMsg(null);
    setTypes((cur) => (cur.includes(x) ? cur.filter((y) => y !== x) : (["delivery", "pickup", "dine_in"] as OrderType[]).filter((y) => y === x || cur.includes(y))));
  }

  return (
    <Card>
      <h2 className="font-bo-heading text-lg font-semibold">{o.title}</h2>
      <p className="mt-1 text-sm text-bo-muted">{o.hint}</p>
      <div role="group" aria-label={o.title} className="mt-3 flex flex-wrap gap-2">
        {shown.map((x) => (
          <label key={x} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-bo-border px-4 text-sm font-semibold">
            <input type="checkbox" checked={types.includes(x)} onChange={() => toggle(x)} className="h-4 w-4" />
            {t.dish.types[x]}
          </label>
        ))}
      </div>
      {types.filter((x) => shown.includes(x)).length === 0 && <p className="mt-2 text-sm font-medium text-status-refused-fg">{o.needOne}</p>}
      {tvaOn && (
        <label className="mt-4 flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={exempt} disabled={!isOwner} onChange={(e) => setExempt(e.target.checked)} className="h-4 w-4" />
          <span>
            <span className="block font-semibold">{t.backoffice.inventory.tvaExempt}</span>
            <span className="block text-bo-muted">{isOwner ? t.backoffice.inventory.tvaExemptHint : t.backoffice.inventory.tvaExemptOwners}</span>
          </span>
        </label>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!dirty || pending || types.length === 0}
          onClick={() =>
            start(async () => {
              const res = await saveItemSaleRulesAction(productId, types, exempt);
              setMsg(res.ok ? { ok: true, text: t.backoffice.inventory.saleSaved } : { ok: false, text: res.error });
            })
          }
          className="min-h-11 rounded-full bg-bo-accent px-5 text-sm font-semibold text-white hover:bg-bo-accent-hover disabled:opacity-50"
        >
          {t.backoffice.inventory.saleSave}
        </button>
        {msg && <p role="status" className={`text-sm ${msg.ok ? "text-bo-muted" : "font-medium text-status-refused-fg"}`}>{msg.text}</p>}
      </div>
    </Card>
  );
}
