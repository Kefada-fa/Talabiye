"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { reorderMenuAction, setMenuPriceAction, setSoldOutAction } from "@/app/dashboard/restaurant-actions";
import { reorderLabelsAction } from "@/app/dashboard/settings/actions";
import { soldOutNow } from "@/lib/restaurant/menu";
import type { MenuProduct } from "@/lib/restaurant/data";
import { groupMenu, menuOrder, type MenuGroup } from "@/lib/restaurant/menu-groups";
import { Note, primaryButton } from "@/components/backoffice/settings/kit";

const m = t.backoffice.restaurant.menu;
/** Menu fast mode: prices, sold out today, order. Members edit; categories: owners. */
export function MenuBoard({
  products,
  categories,
  isOwner,
  now,
}: {
  products: MenuProduct[];
  categories: { id: string; name: string }[];
  isOwner: boolean;
  now: number;
}) {
  const [items, setItems] = useState(products);
  const [cats, setCats] = useState(categories);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const groups = useMemo(() => groupMenu(items, cats), [items, cats]);
  const multi = items.some((p) => p.kind === "item" && p.categories.length > 1);

  const saveOrder = (next: MenuGroup[]) => {
    const ids = menuOrder(next);
    const byId = new Map(items.map((p) => [p.id, p]));
    setItems(ids.map((id, i) => ({ ...byId.get(id)!, sortOrder: (i + 1) * 10 })));
    start(async () => {
      const r = await reorderMenuAction(ids);
      if (!r.ok) setError(r.error);
    });
  };
  const moveItem = (g: number, i: number, to: number) => {
    const next = groups.map((x) => ({ ...x, items: [...x.items] }));
    const list = next[g].items;
    if (to < 0 || to >= list.length) return;
    const [it] = list.splice(i, 1);
    list.splice(to, 0, it);
    saveOrder(next);
  };
  const moveCat = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= cats.length) return;
    const next = [...cats];
    [next[i], next[j]] = [next[j], next[i]];
    setCats(next);
    start(async () => {
      const r = await reorderLabelsAction("category", next.map((c) => c.id));
      if (!r.ok) setError(r.error ?? m.saveFailed);
    });
  };
  const setSoldOut = (id: string, on: boolean) =>
    start(async () => {
      const r = await setSoldOutAction("item", id, on);
      if (r.ok) setItems((x) => x.map((p) => (p.id === id ? { ...p, soldOutUntil: r.until } : p)));
      else setError(r.error);
    });

  if (items.length === 0) {
    return (
      <section className="flex flex-col items-start gap-3 rounded-bo-card border border-bo-border bg-bo-card p-5">
        <p className="text-bo-muted">{m.empty}</p>
        <Link href="/dashboard/inventory/new" className={primaryButton}>{m.addItem}</Link>
      </section>
    );
  }

  const catIndex = (g: MenuGroup) => cats.findIndex((c) => c.id === g.labelId);

  return (
    <div className="flex flex-col gap-4">
      <Note>
        {m.dragHint} {multi ? m.multiCat : ""} {!isOwner ? m.catOwners : ""}
      </Note>
      {error && <p role="alert" className="rounded-xl bg-status-refused-bg p-3 text-sm text-status-refused-fg">{error}</p>}
      {groups.map((g, gi) => {
        const ci = catIndex(g);
        return (
          <section key={g.key} aria-labelledby={`cat-${gi}`} className="rounded-bo-card border border-bo-border bg-bo-card">
            <div className="flex items-center gap-2 border-b border-bo-border px-4 py-2">
              <h2 id={`cat-${gi}`} className="flex-1 font-bo-heading text-lg font-semibold">{g.label}</h2>
              {isOwner && ci >= 0 && (
                <>
                  <button type="button" aria-label={fill(m.catUp, { name: g.label })} disabled={ci === 0 || pending} onClick={() => moveCat(ci, -1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-bo-page disabled:opacity-30">↑</button>
                  <button type="button" aria-label={fill(m.catDown, { name: g.label })} disabled={ci === cats.length - 1 || pending} onClick={() => moveCat(ci, 1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-bo-page disabled:opacity-30">↓</button>
                </>
              )}
            </div>
            <ul className="divide-y divide-bo-border">
              {g.items.map((p, i) => (
                <li
                  key={p.id}
                  onDragOver={(e) => drag && drag !== p.id && g.items.some((x) => x.id === drag) && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = g.items.findIndex((x) => x.id === drag);
                    if (from >= 0) moveItem(gi, from, i);
                    setDrag(null);
                  }}
                  className={`flex flex-wrap items-center gap-2 px-3 py-2 ${drag === p.id ? "opacity-50" : ""}`}
                >
                  <span
                    draggable
                    onDragStart={(e) => {
                      setDrag(p.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => setDrag(null)}
                    aria-hidden
                    className="hidden h-11 w-6 cursor-grab items-center justify-center text-bo-muted md:flex"
                  >
                    ⋮⋮
                  </span>
                  <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-bo-page">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.photo && <img src={p.photo} alt="" className="h-full w-full object-cover" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link href={`/dashboard/inventory/${p.id}`} aria-label={fill(m.edit, { name: p.name })} className="inline-flex min-h-11 items-center font-semibold hover:underline">
                      {p.name}
                    </Link>
                    {!p.isActive && <span className="ms-2 rounded-full bg-bo-page px-2 py-0.5 text-xs text-bo-muted">{m.hidden}</span>}
                  </div>
                  <PriceInput product={p} onSaved={(price) => setItems((x) => x.map((y) => (y.id === p.id ? { ...y, price } : y)))} />
                  <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                    <input type="checkbox" checked={soldOutNow(p.soldOutUntil, now)} disabled={pending} onChange={(e) => setSoldOut(p.id, e.target.checked)} className="h-5 w-5 accent-bo-accent" />
                    {m.soldOut}
                  </label>
                  <span className="flex">
                    <button type="button" aria-label={fill(m.moveUp, { name: p.name })} disabled={i === 0 || pending} onClick={() => moveItem(gi, i, i - 1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-bo-page disabled:opacity-30">↑</button>
                    <button type="button" aria-label={fill(m.moveDown, { name: p.name })} disabled={i === g.items.length - 1 || pending} onClick={() => moveItem(gi, i, i + 1)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-bo-page disabled:opacity-30">↓</button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Inline price: saves on Enter or when leaving the box. */
function PriceInput({ product, onSaved }: { product: MenuProduct; onSaved: (price: number) => void }) {
  const [v, setV] = useState(String(product.price));
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [msg, setMsg] = useState("");
  const save = async () => {
    if (v.trim() === String(product.price)) return;
    setState("saving");
    const r = await setMenuPriceAction(product.id, v.trim());
    if (r.ok) {
      onSaved(Number(v));
      setState("saved");
    } else {
      setState("error");
      setMsg(r.error);
    }
  };
  const id = `price-${product.id}`;
  return (
    <span className="flex flex-col">
      <label htmlFor={id} className="sr-only">{fill(m.price, { name: product.name })}</label>
      <span className="flex items-center gap-1">
        <span aria-hidden className="text-bo-muted">$</span>
        <input
          id={id}
          inputMode="decimal"
          value={v}
          onChange={(e) => {
            setV(e.target.value);
            setState("idle");
          }}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
          aria-invalid={state === "error"}
          aria-describedby={`${id}-msg`}
          className="min-h-11 w-24 rounded-xl border border-bo-border bg-white px-3 text-end tabular-nums outline-none focus:border-bo-accent focus:ring-2 focus:ring-bo-accent/25 aria-[invalid=true]:border-status-refused-fg"
        />
      </span>
      <span id={`${id}-msg`} role="status" className={`text-xs ${state === "error" ? "text-status-refused-fg" : "text-status-paid-fg"}`}>
        {state === "saved" ? m.priceSaved : state === "error" ? msg : ""}
      </span>
    </span>
  );
}
