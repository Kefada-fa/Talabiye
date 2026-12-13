"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { savePriceListAction, setMainCompanyAction } from "@/app/dashboard/settings/actions";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import type { Partner } from "@/lib/orders/delivery";
import type { PriceListRow, ShopSettings } from "@/lib/settings/types";
import { validatePriceList } from "@/lib/settings/validate";
import { moneyText, primaryButton, secondaryButton, TextField } from "./kit";
import { ListFields, listForm, type ListForm } from "./shop-sections";

const s = t.backoffice.settings;
const L = s.delivery.lists;

/**
 * Settings → Delivery (company / both): one card per delivery company with its price list. The
 * Main company's list is what customers pay; owners edit, staff view.
 */
export function CompanyPriceLists({ settings, companies, isOwner }: { settings: ShopSettings; companies: Partner[]; isOwner: boolean }) {
  const lists = new Map(settings.priceLists.filter((l) => l.companyId).map((l) => [l.companyId as string, l]));
  const shown = companies.filter((c) => lists.has(c.id));
  return (
    <section aria-labelledby="price-lists-title" className="flex flex-col gap-4 rounded-bo-card border border-bo-border bg-bo-card p-5 md:p-6">
      <div>
        <h2 id="price-lists-title" className="font-bo-heading text-xl font-semibold">{L.title}</h2>
        <p className="mt-1 text-sm text-bo-muted">{L.intro}</p>
      </div>
      {shown.length === 0 && <p className="text-sm text-bo-muted">{L.none}</p>}
      <ul className="flex flex-col gap-3">
        {shown.map((c) => (
          <CompanyCard
            key={c.id}
            company={c}
            list={lists.get(c.id) as PriceListRow}
            main={settings.mainCompanyId === c.id}
            governorates={settings.governorates}
            isOwner={isOwner}
          />
        ))}
      </ul>
    </section>
  );
}

function summary(l: PriceListRow): string {
  const what = l.mode === "areas"
    ? plural(l.areas.length, L.summaryAreas)
    : l.mode === "governorate" ? L.summaryGov : fill(L.summaryFixed, { fee: formatPrice(l.fixedFee) });
  return l.freeOn && l.freeAbove ? `${what} · ${fill(L.free, { amount: formatPrice(l.freeAbove) })}` : what;
}

function CompanyCard({ company, list, main, governorates, isOwner }: {
  company: Partner; list: PriceListRow; main: boolean; governorates: string[]; isOwner: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<ListForm & { returnFee: string }>(() => ({ ...listForm(list, governorates), returnFee: moneyText(list.returnFee) }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function save() {
    const local = validatePriceList(v, governorates, true).errors;
    setErrors(local);
    if (Object.keys(local).length > 0) return setMsg({ ok: false, text: s.errors.fixFields });
    start(async () => {
      const r = await savePriceListAction(list.id, v);
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        return setMsg({ ok: false, text: r.error ?? s.errors.generic });
      }
      setMsg({ ok: true, text: L.saved });
      router.refresh();
    });
  }
  function makeMain() {
    start(async () => {
      const r = await setMainCompanyAction(company.id);
      if (!r.ok) return setMsg({ ok: false, text: r.error ?? s.errors.generic });
      router.refresh();
    });
  }

  return (
    <li className={`flex flex-col gap-3 rounded-xl border p-4 ${main ? "border-bo-accent" : "border-bo-border"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="me-auto min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            {company.name}
            {main && <span className="rounded-full bg-bo-accent px-2.5 py-0.5 text-xs font-bold text-white">{L.main}</span>}
            {!company.active && <span className="rounded-full bg-status-cancelled-bg px-2.5 py-0.5 text-xs font-semibold text-status-cancelled-fg">{L.inactive}</span>}
          </p>
          <p className="text-sm text-bo-muted">{summary(list)}{list.returnFee ? ` · ${L.returnFee}: ${formatPrice(list.returnFee)}` : ""}</p>
          {main && <p className="text-sm text-bo-muted">{L.mainHint}</p>}
        </div>
        {isOwner && !main && company.active && (
          <button type="button" className={secondaryButton} disabled={pending} onClick={makeMain}>{L.makeMain}</button>
        )}
        <button type="button" className={secondaryButton} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? L.close : L.edit}
        </button>
      </div>
      {open && (
        <fieldset disabled={!isOwner || pending} className="flex min-w-0 flex-col gap-5 border-t border-bo-border pt-4">
          <legend className="sr-only">{`${L.edit}: ${company.name}`}</legend>
          <ListFields v={v} e={errors} governorates={governorates} set={(k, x) => { setMsg(null); setV((o) => ({ ...o, [k]: x })); }} />
          <TextField
            label={L.returnFee}
            hint={L.returnFeeHint}
            value={v.returnFee}
            onChange={(x) => setV((o) => ({ ...o, returnFee: x }))}
            error={errors.returnFee}
            inputMode="decimal"
            prefix="$"
            className="max-w-40"
          />
          {isOwner && (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={primaryButton} onClick={save}>{L.save}</button>
            </div>
          )}
        </fieldset>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-status-paid-fg" : "text-status-refused-fg"}`}>{msg.text}</p>}
    </li>
  );
}
