"use client";

import { saveTaxesAction } from "@/app/dashboard/settings/actions";
import { orderTva, tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { fill, t } from "@/lib/i18n";
import type { ShopSettings } from "@/lib/settings/types";
import { validateTaxes } from "@/lib/settings/validate";
import { Note, SectionCard, TextField, Toggle, useSection } from "./kit";

const x = t.backoffice.settings.taxes;

/** Settings → Taxes (owners; staff read-only). TVA stays in its own fields on orders. */
export function TaxesSection({ settings }: { settings: ShopSettings }) {
  const sec = useSection({
    tvaOn: settings.tvaOn,
    tvaRate: String(settings.tvaRate),
    tvaIncluded: settings.tvaIncluded,
    tvaOnDelivery: settings.tvaOnDelivery,
    tvaNumber: settings.tvaNumber ?? "",
  });
  const v = sec.value;
  const e = sec.errors;
  const rate = Number(v.tvaRate.replace(",", "."));
  const sample = Number.isFinite(rate) ? orderTva({ rate, included: v.tvaIncluded, onDelivery: false, number: null }, { lines: [{ total: 10, exempt: false }] }) : null;

  return (
    <SectionCard
      id="taxes"
      title={x.title}
      intro={x.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveTaxesAction, (y) => validateTaxes(y).errors)}
    >
      <Note>{x.accountant}</Note>
      <Toggle find="taxes.tva" label={x.on} hint={x.onHint} checked={v.tvaOn} onChange={(y) => sec.update("tvaOn", y)} />
      {v.tvaOn && (
        <div className="flex flex-col gap-5 border-s-4 border-bo-border ps-4">
          <TextField find="taxes.rate" label={x.rate} hint={x.rateHint} value={v.tvaRate} onChange={(y) => sec.update("tvaRate", y)}
            error={e.tvaRate} inputMode="decimal" className="max-w-28" />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">{x.mode}</legend>
            {([true, false] as const).map((inc) => (
              <label key={String(inc)} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-bo-card border border-bo-border p-3">
                <input type="radio" name="tva-mode" checked={v.tvaIncluded === inc} onChange={() => sec.update("tvaIncluded", inc)} className="mt-1 h-4 w-4" />
                <span>
                  <span className="block text-sm font-semibold">{inc ? x.included : x.onTop}</span>
                  <span className="block text-sm text-bo-muted">{inc ? x.includedHint : x.onTopHint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {sample && !e.tvaRate && (
            <p className="text-sm text-bo-muted">
              {fill(x.example, { text: `${tvaLabel(rate, v.tvaIncluded)} ${tvaValue(sample.amount, v.tvaIncluded)}` })}
            </p>
          )}
          <Toggle find="taxes.delivery" label={x.delivery} checked={v.tvaOnDelivery} onChange={(y) => sec.update("tvaOnDelivery", y)} />
          <TextField find="taxes.number" label={x.number} hint={x.numberHint} value={v.tvaNumber} onChange={(y) => sec.update("tvaNumber", y)}
            error={e.tvaNumber} max={40} />
          <p className="text-sm text-bo-muted">{x.exemptNote}</p>
        </div>
      )}
    </SectionCard>
  );
}
