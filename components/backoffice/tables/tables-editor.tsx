"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { fill, t } from "@/lib/i18n";
import { saveTablesAction, type TableInput } from "@/app/dashboard/tables/actions";
import { Card } from "@/components/backoffice/ui";
import { dangerButton, inputClass, primaryButton, secondaryButton } from "@/components/backoffice/settings/kit";

const ts = t.backoffice.tables.settings;

type Row = TableInput & { key: string };
let n = 0;
const key = () => `new-${++n}`;

/**
 * Settings → Restaurant → Tables (owners edit, staff view): name, seats,
 * zone, shown; order with ↑ ↓. One Save for the whole list
 * (save_tables: renames may swap; a table with bills can't be removed).
 */
export function TablesEditor({ initial, isOwner }: { initial: TableInput[]; isOwner: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>(() => initial.map((x) => ({ ...x, key: x.id ?? key() })));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string, patch: Partial<TableInput>) => setRows((r) => r.map((x) => (x.key === k ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length) return r;
      const c = [...r];
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });
  const add = () => setRows((r) => [...r, { key: key(), id: null, name: `T${r.length + 1}`, seats: 4, zone: null, visible: true }]);
  const addMany = () => setRows(Array.from({ length: 10 }, (_, i) => ({ key: key(), id: null, name: `T${i + 1}`, seats: 4, zone: null, visible: true })));

  function save() {
    setMsg(null);
    start(async () => {
      const r = await saveTablesAction(rows.map(({ key: _k, ...x }) => (void _k, x)));
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      setMsg({ ok: true, text: ts.saved });
      router.refresh();
    });
  }

  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="font-bo-heading text-lg font-semibold">{ts.title}</h2>
        <p className="text-sm text-bo-muted">{ts.intro}</p>
      </div>
      <fieldset disabled={!isOwner || pending} className="flex flex-col gap-2">
        {rows.length > 0 && (
          <div className="hidden grid-cols-[1fr_5rem_1fr_4rem_auto] gap-2 px-1 text-xs font-semibold text-bo-muted sm:grid">
            <span>{ts.name}</span><span>{ts.seats}</span><span>{ts.zone}</span><span>{ts.shown}</span><span />
          </div>
        )}
        <ul className="flex flex-col gap-2">
          {rows.map((x, i) => (
            <li key={x.key} className="grid grid-cols-2 gap-2 rounded-xl border border-bo-border p-2 sm:grid-cols-[1fr_5rem_1fr_4rem_auto] sm:items-center sm:border-0 sm:p-0">
              <label className="flex flex-col gap-1 text-xs font-semibold sm:block">
                <span className="sm:sr-only">{ts.name}</span>
                <input className={inputClass} value={x.name} maxLength={20} onChange={(e) => set(x.key, { name: e.target.value.toUpperCase() })} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold sm:block">
                <span className="sm:sr-only">{ts.seats}</span>
                <input className={inputClass} type="number" inputMode="numeric" min={1} max={50} value={x.seats ?? ""}
                  onChange={(e) => set(x.key, { seats: e.target.value === "" ? null : Number(e.target.value) })} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold sm:block">
                <span className="sm:sr-only">{ts.zone}</span>
                <input className={inputClass} value={x.zone ?? ""} maxLength={30} onChange={(e) => set(x.key, { zone: e.target.value || null })} />
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
                <input type="checkbox" className="h-5 w-5" checked={x.visible} onChange={(e) => set(x.key, { visible: e.target.checked })} />
                <span className="sm:sr-only">{ts.shown}</span>
              </label>
              <div className="col-span-2 flex gap-1 sm:col-span-1">
                <button type="button" className={secondaryButton} aria-label={fill(ts.up, { name: x.name })} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className={secondaryButton} aria-label={fill(ts.down, { name: x.name })} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className={dangerButton} aria-label={fill(ts.remove, { name: x.name })} onClick={() => setRows((r) => r.filter((y) => y.key !== x.key))}>×</button>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-sm text-bo-muted">{ts.hint}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} onClick={add}>{ts.add}</button>
          {rows.length === 0 && <button type="button" className={secondaryButton} onClick={addMany}>{fill(ts.addMany, { n: 10 })}</button>}
          <button type="button" className={primaryButton} onClick={save}>{ts.save}</button>
        </div>
      </fieldset>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-status-paid-fg" : "text-status-refused-fg"}`}>{msg.text}</p>}
    </Card>
  );
}
