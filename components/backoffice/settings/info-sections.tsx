"use client";

import { saveCheckoutOptionsAction, saveShopInfoAction } from "@/app/dashboard/settings/actions";
import { fill, t } from "@/lib/i18n";
import { withText, type Lang, type Localized } from "@/lib/i18n/owner-text";
import { formatPrice } from "@/lib/format";
import type { ShopSettings } from "@/lib/settings/types";
import { validateCheckoutOptions, validateShopInfo } from "@/lib/settings/validate";
import { inputClass, moneyText, Note, SectionCard, TextField, Toggle, useReadOnly, useSection } from "./kit";

const s = t.backoffice.settings;
const en = (l: Localized | null | undefined) => l?.en ?? "";

// ------------------------------------------------------- Gifts & checkout
export function CheckoutOptionsSection({ settings }: { settings: ShopSettings }) {
  const c = s.checkoutOptions;
  const sec = useSection({
    giftWrapOn: settings.giftWrapOn,
    giftWrapPrice: moneyText(settings.giftWrapPrice),
    giftWrapLabel: settings.giftWrapLabel,
    giftMessageOn: settings.giftMessageOn,
    dayChoiceOn: settings.dayChoiceOn,
    dayTodayUntil: settings.dayTodayUntil === null ? "none" : String(settings.dayTodayUntil),
    dayMaxAhead: String(settings.dayMaxAhead),
    landmarkOn: settings.landmarkOn,
  });
  const v = sec.value;
  const e = sec.errors;

  return (
    <SectionCard
      id="checkout-options"
      title={c.title}
      intro={c.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveCheckoutOptionsAction, (x) => validateCheckoutOptions(x).errors)}
    >
      <Toggle label={c.giftWrapOn} checked={v.giftWrapOn} onChange={(x) => sec.update("giftWrapOn", x)} />
      {v.giftWrapOn && (
        <div className="grid gap-5 border-s-4 border-bo-border ps-4 md:grid-cols-2">
          <TextField label={c.giftWrapPrice} hint={c.giftWrapPriceHint} value={v.giftWrapPrice} onChange={(x) => sec.update("giftWrapPrice", x)}
            error={e.giftWrapPrice} inputMode="decimal" prefix="$" />
          <TextField label={c.giftWrapLabel} hint={c.giftWrapLabelHint} value={en(v.giftWrapLabel)} max={40}
            onChange={(x) => sec.update("giftWrapLabel", withText(v.giftWrapLabel, "en", x))} error={e.giftWrapLabel} />
        </div>
      )}

      <Toggle label={c.giftMessageOn} hint={c.giftMessageHint} checked={v.giftMessageOn} onChange={(x) => sec.update("giftMessageOn", x)} />

      <Toggle label={c.dayChoiceOn} hint={c.dayChoiceHint} checked={v.dayChoiceOn} onChange={(x) => sec.update("dayChoiceOn", x)} />
      {v.dayChoiceOn && (
        <div className="grid gap-5 border-s-4 border-bo-border ps-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="today-until" className="text-sm font-semibold">{c.todayUntil}</label>
            <select id="today-until" value={v.dayTodayUntil} onChange={(x) => sec.update("dayTodayUntil", x.target.value)} className={inputClass}>
              <option value="none">{c.todayNever}</option>
              {Array.from({ length: 25 }, (_, h) => (
                <option key={h} value={String(h)}>{fill(c.todayHour, { hour: String(h).padStart(2, "0") })}</option>
              ))}
            </select>
            {e.dayTodayUntil && <p className="text-sm font-medium text-status-refused-fg">{e.dayTodayUntil}</p>}
          </div>
          <TextField label={c.maxAhead} hint={c.maxAheadHint} value={v.dayMaxAhead} onChange={(x) => sec.update("dayMaxAhead", x)}
            error={e.dayMaxAhead} inputMode="numeric" className="max-w-28" />
        </div>
      )}

      <Toggle label={c.landmarkOn} hint={c.landmarkHint} checked={v.landmarkOn} onChange={(x) => sec.update("landmarkOn", x)} />
    </SectionCard>
  );
}

// -------------------------------------------------------------- Shop info
export function ShopInfoSection({ settings }: { settings: ShopSettings }) {
  const i = s.shopInfo;
  const readOnly = useReadOnly();
  const sec = useSection({
    aboutText: settings.aboutText,
    contactText: settings.contactText,
    whatsappFloatOn: settings.whatsappFloatOn,
    lbpOn: settings.lbpOn,
    lbpRate: moneyText(settings.lbpRate),
    mapsUrl: settings.mapsUrl ?? "",
    languages: settings.languages as string[],
    defaultLanguage: settings.defaultLanguage as string,
  });
  const v = sec.value;
  const e = sec.errors;
  const rate = Number(v.lbpRate.replace(/[ ,]/g, ""));
  const example = 10;

  function toggleLang(lang: Lang) {
    const on = v.languages.includes(lang);
    const next = on ? v.languages.filter((l) => l !== lang) : [...v.languages, lang];
    sec.setValue({ ...v, languages: next, defaultLanguage: next.includes(v.defaultLanguage) ? v.defaultLanguage : (next[0] ?? "en") });
  }

  return (
    <SectionCard
      id="shop-info"
      title={i.title}
      intro={i.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveShopInfoAction, (x) => validateShopInfo(x).errors)}
    >
      <TextField label={i.about} hint={i.aboutHint} value={en(v.aboutText)} max={2000} multiline rows={5}
        onChange={(x) => sec.update("aboutText", withText(v.aboutText, "en", x))} error={e.aboutText} />
      <TextField label={i.contact} hint={i.contactHint} value={en(v.contactText)} max={1000} multiline rows={3}
        onChange={(x) => sec.update("contactText", withText(v.contactText, "en", x))} error={e.contactText} />

      <TextField label={i.maps} hint={i.mapsHint} value={v.mapsUrl} onChange={(x) => sec.update("mapsUrl", x.trim())} error={e.mapsUrl}
        type="url" inputMode="url" placeholder="https://maps.app.goo.gl/…" />

      <Toggle label={i.whatsappFloat} hint={i.whatsappFloatHint} checked={v.whatsappFloatOn} onChange={(x) => sec.update("whatsappFloatOn", x)} />

      <Toggle label={i.lbpOn} hint={i.lbpHint} checked={v.lbpOn} onChange={(x) => sec.update("lbpOn", x)} />
      {v.lbpOn && (
        <div className="flex flex-col gap-2 border-s-4 border-bo-border ps-4">
          <TextField label={i.lbpRate} value={v.lbpRate} onChange={(x) => sec.update("lbpRate", x)} error={e.lbpRate}
            inputMode="decimal" className="max-w-48" />
          {rate > 0 && (
            <Note>
              {formatPrice(example)} ≈ {Math.round(example * rate).toLocaleString(t.locale)} {i.lbpRateSuffix}
            </Note>
          )}
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{i.languages}</legend>
        <div className="flex flex-wrap gap-2">
          {(["en", "ar", "fr"] as const).map((lang) => (
            <label key={lang} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3.5 text-sm ${v.languages.includes(lang) ? "border-bo-accent bg-bo-accent/10 font-semibold" : "border-bo-border bg-white"}`}>
              <input type="checkbox" className="h-5 w-5 accent-bo-accent" checked={v.languages.includes(lang)} disabled={readOnly}
                onChange={() => toggleLang(lang)} />
              {i.languageNames[lang]}
            </label>
          ))}
        </div>
        <p className="text-sm text-bo-muted">{i.languagesHint}</p>
        {e.languages && <p className="text-sm font-medium text-status-refused-fg">{e.languages}</p>}
      </fieldset>
      {v.languages.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="default-language" className="text-sm font-semibold">{i.defaultLanguage}</label>
          <select id="default-language" value={v.defaultLanguage} onChange={(x) => sec.update("defaultLanguage", x.target.value)} className={`${inputClass} max-w-64`}>
            {v.languages.map((l) => (
              <option key={l} value={l}>{i.languageNames[l as Lang]}</option>
            ))}
          </select>
          {e.defaultLanguage && <p className="text-sm font-medium text-status-refused-fg">{e.defaultLanguage}</p>}
        </div>
      )}
    </SectionCard>
  );
}
