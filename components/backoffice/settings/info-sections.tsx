"use client";

import { saveCheckoutOptionsAction, saveShopInfoAction } from "@/app/dashboard/settings/actions";
import { fill, t } from "@/lib/i18n";
import { withText, type Lang, type Localized } from "@/lib/i18n/owner-text";
import { formatPrice } from "@/lib/format";
import type { ShopSettings } from "@/lib/settings/types";
import { validateCheckoutOptions, validateShopInfo } from "@/lib/settings/validate";
import { inputClass, moneyText, Note, SectionCard, TextField, Toggle, useReadOnly, useSection } from "./kit";
import { useEffect, useState } from "react";
import { formatLebanesePhone } from "@/lib/phone";
import { isDirectionsLink } from "@/lib/storefront/directions";
import { DAYS, type Day, type Hours } from "@/lib/storefront/hours";
import { SHOP_TYPE_LIST } from "@/lib/storefront/shopTypes";
import { ImagePicker, saveImageChoice, type ImageChoice } from "./image-picker";
import { TabBar, TabPanel, useTabState } from "@/components/backoffice/tabs";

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
      <Toggle find="checkout.gift-wrap" label={c.giftWrapOn} checked={v.giftWrapOn} onChange={(x) => sec.update("giftWrapOn", x)} />
      {v.giftWrapOn && (
        <div className="grid gap-5 border-s-4 border-bo-border ps-4 md:grid-cols-2">
          <TextField find="checkout.gift-wrap-price" label={c.giftWrapPrice} hint={c.giftWrapPriceHint} value={v.giftWrapPrice} onChange={(x) => sec.update("giftWrapPrice", x)}
            error={e.giftWrapPrice} inputMode="decimal" prefix="$" />
          <TextField find="checkout.gift-wrap-label" label={c.giftWrapLabel} hint={c.giftWrapLabelHint} value={en(v.giftWrapLabel)} max={40}
            onChange={(x) => sec.update("giftWrapLabel", withText(v.giftWrapLabel, "en", x))} error={e.giftWrapLabel} />
        </div>
      )}

      <Toggle find="checkout.gift-message" label={c.giftMessageOn} hint={c.giftMessageHint} checked={v.giftMessageOn} onChange={(x) => sec.update("giftMessageOn", x)} />

      <Toggle find="checkout.day-choice" label={c.dayChoiceOn} hint={c.dayChoiceHint} checked={v.dayChoiceOn} onChange={(x) => sec.update("dayChoiceOn", x)} />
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
          <TextField find="checkout.max-ahead" label={c.maxAhead} hint={c.maxAheadHint} value={v.dayMaxAhead} onChange={(x) => sec.update("dayMaxAhead", x)}
            error={e.dayMaxAhead} inputMode="numeric" className="max-w-28" />
        </div>
      )}

      <Toggle find="checkout.landmark" label={c.landmarkOn} hint={c.landmarkHint} checked={v.landmarkOn} onChange={(x) => sec.update("landmarkOn", x)} />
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
    shopType: settings.shopType as string,
    callNumber: formatLebanesePhone(settings.callNumber),
    instagram: settings.instagram ?? "",
    facebook: settings.facebook ?? "",
    tiktok: settings.tiktok ?? "",
    xHandle: settings.xHandle ?? "",
    addressText: settings.addressText,
    hours: (settings.hours ?? {}) as Hours,
    languages: settings.languages as string[],
    defaultLanguage: settings.defaultLanguage as string,
  });
  const v = sec.value;
  const e = sec.errors;
  const [aboutPhoto, setAboutPhoto] = useState<ImageChoice>({ kind: "keep" });
  const [aboutFocus, setAboutFocus] = useState(settings.aboutPhotoFocus);
  const aboutFocusChanged = JSON.stringify(aboutFocus) !== JSON.stringify(settings.aboutPhotoFocus);
  // An older saved map link that isn't Google Maps / Waze: hidden on the shop.
  const oldMapLink = !!settings.mapsUrl && !isDirectionsLink(settings.mapsUrl) && v.mapsUrl === settings.mapsUrl;
  const rate = Number(v.lbpRate.replace(/[ ,]/g, ""));
  const example = 10;

  function toggleLang(lang: Lang) {
    const on = v.languages.includes(lang);
    const next = on ? v.languages.filter((l) => l !== lang) : [...v.languages, lang];
    sec.setValue({ ...v, languages: next, defaultLanguage: next.includes(v.defaultLanguage) ? v.defaultLanguage : (next[0] ?? "en") });
  }

  const has = (...keys: string[]) => Object.keys(e).some((k) => keys.some((x) => k === x || k.startsWith(x + ".")));
  const tabs = [
    { id: "about", label: i.tabs.about, error: has("shopType", "aboutText") },
    { id: "contact", label: i.tabs.contact, error: has("contactText", "addressText", "callNumber", "mapsUrl", "instagram", "facebook", "tiktok", "xHandle", "hours") },
    { id: "display", label: i.tabs.display, error: has("lbpRate", "languages", "defaultLanguage") },
  ];
  // The Profile page links to "#social": open the Contact tab there.
  const [tab, setTab] = useTabState(tabs);
  useEffect(() => {
    if (window.location.hash !== "#social") return;
    setTab("contact");
    requestAnimationFrame(() => document.getElementById("social")?.scrollIntoView());
  }, [setTab]);

  return (
    <SectionCard
      id="shop-info"
      title={i.title}
      intro={i.intro}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      dirty={sec.dirty || aboutPhoto.kind !== "keep" || aboutFocusChanged}
      tabBar={<TabBar idBase="info" label={i.tabs.label} tabs={tabs} active={tab} onChange={setTab} />}
      onSave={() =>
        sec.save(
          async (value) => {
            // About photo first (upload + save its path), then the fields.
            const img = await saveImageChoice(settings.shopId, "about", aboutPhoto, { value: aboutFocus, changed: aboutFocusChanged });
            if (!img.ok) return img;
            if (aboutPhoto.kind !== "keep") setAboutPhoto({ kind: "keep" });
            return saveShopInfoAction(value);
          },
          (x) => validateShopInfo(x).errors,
        )
      }
    >
      <TabPanel idBase="info" active={tab} id="about">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="shop-type" className="text-sm font-semibold">{i.shopType}</label>
        <select id="shop-type" value={v.shopType} onChange={(x) => sec.update("shopType", x.target.value)} className={`${inputClass} max-w-sm`}>
          {SHOP_TYPE_LIST.map((st) => (
            <option key={st.id} value={st.id}>{st.label}</option>
          ))}
        </select>
        <p className="text-sm text-bo-muted">{i.shopTypeHint}</p>
      </div>

      <TextField find="info.about" label={i.about} hint={i.aboutHint} value={en(v.aboutText)} max={2000} multiline rows={5}
        onChange={(x) => sec.update("aboutText", withText(v.aboutText, "en", x))} error={e.aboutText} />
      <ImagePicker
        kind="about"
        label={i.aboutPhoto}
        hint={i.aboutPhotoHint}
        currentUrl={settings.aboutPhotoUrl}
        choice={aboutPhoto}
        onChange={setAboutPhoto}
        focus={aboutFocus}
        onFocus={setAboutFocus}
        chooseLabel={i.aboutPhotoChoose}
        changeLabel={i.aboutPhotoChange}
        removeLabel={i.aboutPhotoRemove}
        readOnly={readOnly}
      />

      </TabPanel>

      <TabPanel idBase="info" active={tab} id="contact">
      <TextField find="info.contact" label={i.contact} hint={i.contactHint} value={en(v.contactText)} max={1000} multiline rows={3}
        onChange={(x) => sec.update("contactText", withText(v.contactText, "en", x))} error={e.contactText} />
      <TextField find="info.address" label={i.address} hint={i.addressHint} value={en(v.addressText)} max={300} multiline rows={2}
        onChange={(x) => sec.update("addressText", withText(v.addressText, "en", x))} error={e.addressText} />

      <div className="grid gap-5 md:grid-cols-2">
        <TextField find="info.call-number" label={i.callNumber} hint={i.callNumberHint} value={v.callNumber} onChange={(x) => sec.update("callNumber", x)}
          error={e.callNumber} type="tel" inputMode="tel" placeholder="01 123 456" />
      </div>

      <TextField find="info.maps" label={i.maps} hint={i.mapsHint} value={v.mapsUrl} onChange={(x) => sec.update("mapsUrl", x.trim())} error={e.mapsUrl}
        type="url" inputMode="url" placeholder="https://maps.app.goo.gl/…" />
      {oldMapLink && <Note tone="warning">{i.mapsOld}</Note>}

      <fieldset id="social" className="flex min-w-0 scroll-mt-24 flex-col gap-4">
        <legend className="mb-1 text-base font-semibold">{i.socialTitle}</legend>
        <p className="text-sm text-bo-muted">{i.socialHint}</p>
        <div className="grid gap-5 md:grid-cols-2">
          <TextField find="info.instagram" label={s.profile.instagram} hint={s.profile.instagramHint} value={v.instagram} onChange={(x) => sec.update("instagram", x)} error={e.instagram} prefix="@" />
          <TextField find="info.facebook" label={s.profile.facebook} hint={s.profile.facebookHint} value={v.facebook} onChange={(x) => sec.update("facebook", x)} error={e.facebook} type="url" inputMode="url" placeholder="https://facebook.com/…" />
          <TextField find="info.tiktok" label={i.tiktok} hint={i.tiktokHint} value={v.tiktok} onChange={(x) => sec.update("tiktok", x)} error={e.tiktok} prefix="@" />
          <TextField find="info.x" label={i.x} hint={i.xHint} value={v.xHandle} onChange={(x) => sec.update("xHandle", x)} error={e.xHandle} prefix="@" />
        </div>
      </fieldset>

      <HoursEditor hours={v.hours} errors={e} onChange={(h) => sec.update("hours", h)} />

      </TabPanel>

      <TabPanel idBase="info" active={tab} id="display">
      <Toggle find="info.whatsapp-float" label={i.whatsappFloat} hint={i.whatsappFloatHint} checked={v.whatsappFloatOn} onChange={(x) => sec.update("whatsappFloatOn", x)} />

      <Toggle find="info.lbp" label={i.lbpOn} hint={i.lbpHint} checked={v.lbpOn} onChange={(x) => sec.update("lbpOn", x)} />
      {v.lbpOn && (
        <div className="flex flex-col gap-2 border-s-4 border-bo-border ps-4">
          <TextField find="info.lbp-rate" label={i.lbpRate} value={v.lbpRate} onChange={(x) => sec.update("lbpRate", x)} error={e.lbpRate}
            inputMode="decimal" className="max-w-48" />
          {rate > 0 && (
            <Note>
              {formatPrice(example)} ≈ {Math.round(example * rate).toLocaleString(t.locale)} {i.lbpRateSuffix}
            </Note>
          )}
        </div>
      )}

      <fieldset className="flex min-w-0 flex-col gap-2">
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
      </TabPanel>
    </SectionCard>
  );
}

/** Opening hours per day: not shown / open from–to / closed. */
function HoursEditor({ hours, errors, onChange }: { hours: Hours; errors: Record<string, string>; onChange: (h: Hours) => void }) {
  const i = s.shopInfo;
  const days = t.shop.days;
  const setDay = (d: Day, v: Hours[Day] | undefined) => {
    const next = { ...hours };
    if (v) next[d] = v;
    else delete next[d];
    onChange(next);
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold">{i.hours}</legend>
      <p className="text-sm text-bo-muted">{i.hoursHint}</p>
      <ul className="flex flex-col divide-y divide-bo-border rounded-xl border border-bo-border">
        {DAYS.map((d) => {
          const h = hours[d];
          const state = !h ? "unset" : h.open ? "open" : "closed";
          const err = errors[`hours.${d}`];
          return (
            <li key={d} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="w-24 shrink-0 text-sm font-semibold">{days[d]}</span>
              <select
                aria-label={days[d]}
                value={state}
                onChange={(x) => setDay(d, x.target.value === "open" ? { open: true, from: h?.from ?? "09:00", to: h?.to ?? "18:00" } : x.target.value === "closed" ? { open: false } : undefined)}
                className={`${inputClass} w-auto min-w-32`}
              >
                <option value="unset">{i.hoursUnset}</option>
                <option value="open">{i.hoursOpen}</option>
                <option value="closed">{i.hoursClosed}</option>
              </select>
              {h?.open && (
                <span className="flex items-center gap-2">
                  <label className="sr-only" htmlFor={`from-${d}`}>{`${days[d]} ${i.hoursFrom}`}</label>
                  <input id={`from-${d}`} type="time" value={h.from ?? ""} onChange={(x) => setDay(d, { ...h, from: x.target.value })} className={`${inputClass} w-auto`} />
                  <span aria-hidden>–</span>
                  <label className="sr-only" htmlFor={`to-${d}`}>{`${days[d]} ${i.hoursTo}`}</label>
                  <input id={`to-${d}`} type="time" value={h.to ?? ""} onChange={(x) => setDay(d, { ...h, to: x.target.value })} className={`${inputClass} w-auto`} />
                </span>
              )}
              {/* Optional second range (e.g. lunch + dinner). */}
              {h?.open && h.from2 === undefined && (
                <button type="button" className="min-h-11 text-sm font-semibold text-bo-accent underline" onClick={() => setDay(d, { ...h, from2: "18:00", to2: "23:00" })}>
                  {i.hoursAddRange}
                </button>
              )}
              {h?.open && h.from2 !== undefined && (
                <span className="flex flex-wrap items-center gap-2">
                  <span aria-hidden>·</span>
                  <label className="sr-only" htmlFor={`from2-${d}`}>{`${days[d]} ${i.hoursRange2} ${i.hoursFrom}`}</label>
                  <input id={`from2-${d}`} type="time" value={h.from2 ?? ""} onChange={(x) => setDay(d, { ...h, from2: x.target.value })} className={`${inputClass} w-auto`} />
                  <span aria-hidden>–</span>
                  <label className="sr-only" htmlFor={`to2-${d}`}>{`${days[d]} ${i.hoursRange2} ${i.hoursTo}`}</label>
                  <input id={`to2-${d}`} type="time" value={h.to2 ?? ""} onChange={(x) => setDay(d, { ...h, to2: x.target.value })} className={`${inputClass} w-auto`} />
                  <button
                    type="button"
                    aria-label={`${days[d]}: ${i.hoursRemoveRange}`}
                    className="flex h-11 w-11 items-center justify-center rounded-full text-bo-muted hover:bg-bo-page"
                    onClick={() => setDay(d, { open: true, from: h.from, to: h.to })}
                  >
                    ✕
                  </button>
                </span>
              )}
              {err && <p className="basis-full text-sm font-medium text-status-refused-fg">{err}</p>}
            </li>
          );
        })}
      </ul>
      {Object.keys(hours).length > 0 && (
        <button type="button" className="w-fit text-sm font-semibold text-bo-accent underline" onClick={() => onChange({})}>{i.hoursClear}</button>
      )}
    </fieldset>
  );
}
