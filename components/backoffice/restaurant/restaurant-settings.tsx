"use client";

import { hasOpenHours } from "@/lib/restaurant/book-table";
import Link from "next/link";
import { useState } from "react";
import { fill, t } from "@/lib/i18n";
import { saveRestaurantSettingsAction } from "@/app/dashboard/restaurant-actions";
import {
  applyPreset,
  CART_UPSELL_MAX,
  FOOD_TYPES,
  isFoodType,
  PLUS_FEATURES,
  PREP_MAX,
  restaurantProblems,
  SLOT_MAX_ORDERS,
  SLOT_MINUTES,
  TABLE_LIMITS,
  type FoodType,
  type RestaurantForm,
} from "@/lib/restaurant/settings";
import type { RestaurantData } from "@/lib/restaurant/data";
import { SHOP_TYPES } from "@/lib/storefront/shopTypes";
import { Choice, inputClass, Note, SectionCard, secondaryButton, Toggle, useReadOnly, useSection } from "@/components/backoffice/settings/kit";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import { TabBar, TabPanel, useTabState } from "@/components/backoffice/tabs";

const r = t.backoffice.restaurant;
const sw = r.sw;
const tset = t.backoffice.tables.settings;

function formFrom(d: RestaurantData): RestaurantForm {
  const { busyMinutes: _b, busyUntil: _u, tableOrderingPaused: _p, ...rest } = d.settings;
  void _b;
  void _u;
  void _p;
  return rest;
}

/** A PLUS feature: shown, greyed, "Coming soon". */
function Plus({ ids }: { ids: readonly (keyof typeof r.plus)[] }) {
  if (!ids.length) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label={r.plus.soon}>
      {ids.map((id) => (
        <li key={id} className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-dashed border-bo-border px-4 py-2 text-bo-muted">
          <span>{r.plus[id]}</span>
          <span className="rounded-full bg-bo-page px-2.5 py-1 text-xs font-semibold">{r.plus.soon}</span>
        </li>
      ))}
    </ul>
  );
}

/** A small heading inside a tab that holds two groups. */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-1 font-bo-heading text-lg font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

const numText = (n: number | null) => (n === null ? "" : String(n));
const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));

/** Settings → Restaurant (owners edit, staff see it read-only). */
export function RestaurantSettingsForm({ data }: { data: RestaurantData }) {
  const sec = useSection<RestaurantForm>(formFrom(data));
  const readOnly = useReadOnly();
  const v = sec.value;
  const [presetType, setPresetType] = useState<FoodType>(isFoodType(data.shop.shopType) ? data.shop.shopType : "restaurant");
  const [presetDone, setPresetDone] = useState(false);
  const items = data.products.filter((p) => p.kind === "item");
  const nameOf = (id: string) => data.products.find((p) => p.id === id)?.name ?? "—";
  const bookReady = data.shop.whatsapp && hasOpenHours(data.shop.hours);

  const errorsFor = (f: RestaurantForm) => {
    const p = restaurantProblems(f);
    const out: Record<string, string> = {};
    for (const [k, code] of Object.entries(p)) if (code) out[k] = r.errors[code];
    if (Object.keys(out).length) out.form = Object.values(out)[0];
    return out;
  };

  const tabs = [
    { id: "menu", label: r.groups.menu },
    { id: "ordering", label: r.groups.ordering, error: !!(sec.errors.prep || sec.errors.slotMaxOrders) },
    { id: "dine", label: r.groups.dineInKitchen },
    { id: "marketing", label: r.groups.marketing, error: !!sec.errors.cartUpsell },
  ];
  const [tab, setTab] = useTabState(tabs);
  return (
    <SectionCard
      id="restaurant"
      title={r.title}
      intro={r.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveRestaurantSettingsAction, errorsFor)}
      tabBar={<TabBar idBase="rest" label={r.groups.tabsLabel} tabs={tabs} active={tab} onChange={setTab} />}
      head={
        <>
          <Toggle find="restaurant.master" label={r.master} hint={r.masterHint} checked={v.restaurantOn} onChange={(x) => sec.update("restaurantOn", x)} />

          {/* Preset for food shops */}
          {!readOnly && (
            <div className="flex flex-col gap-2 rounded-xl bg-bo-page p-4">
              <p className="text-sm font-semibold">{r.preset}</p>
              <p className="text-sm text-bo-muted">{r.presetHint}</p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-sm font-semibold">
                  {r.presetPick}
                  <select value={presetType} onChange={(e) => setPresetType(e.target.value as FoodType)} className={`${inputClass} w-auto`}>
                    {FOOD_TYPES.map((x) => (
                      <option key={x} value={x}>
                        {SHOP_TYPES[x].label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => {
                    sec.setValue(applyPreset(v, presetType));
                    setPresetDone(true);
                  }}
                >
                  {fill(r.presetApply, { type: SHOP_TYPES[presetType].label })}
                </button>
              </div>
              {presetDone && (
                <p role="status" className="text-sm font-semibold text-bo-accent">
                  {r.presetDone}
                </p>
              )}
            </div>
          )}
        </>
      }
    >
      <TabPanel idBase="rest" active={tab} id="menu">
        <Toggle find="restaurant.addons" label={sw.addons} hint={sw.addonsHint} checked={v.addonsOn} onChange={(x) => sec.update("addonsOn", x)} />
        <Toggle find="restaurant.badges" label={sw.badges} hint={sw.badgesHint} checked={v.badgesOn} onChange={(x) => sec.update("badgesOn", x)} />
        <Toggle find="restaurant.deals" label={sw.deals} hint={sw.dealsHint} checked={v.dealsOn} onChange={(x) => sec.update("dealsOn", x)} />
        <Plus ids={PLUS_FEATURES.menu} />
      </TabPanel>

      <TabPanel idBase="rest" active={tab} id="ordering">
        <Toggle find="restaurant.hours-ordering" label={sw.hoursOrdering} hint={sw.hoursOrderingHint} checked={v.hoursOrderingOn} onChange={(x) => sec.update("hoursOrderingOn", x)} />
        {v.hoursOrderingOn && (
          <Choice find="restaurant.closed-mode"
            label={sw.closedMode}
            value={v.closedMode}
            options={[
              { value: "later", label: sw.closedLater },
              { value: "none", label: sw.closedNone },
            ]}
            onChange={(x) => sec.update("closedMode", x)}
          />
        )}
        <Toggle find="restaurant.later" label={sw.later} hint={sw.laterHint} checked={v.laterOn} onChange={(x) => sec.update("laterOn", x)} />
        {v.laterOn && (
          <div className="flex flex-col gap-3 ps-1">
            <label className="flex flex-col gap-1 text-sm font-semibold">
              {sw.slotMinutes}
              <select
                value={v.slotMinutes}
                onChange={(e) => sec.update("slotMinutes", Number(e.target.value) as RestaurantForm["slotMinutes"])}
                className={`${inputClass} w-auto`}
              >
                {SLOT_MINUTES.map((n) => (
                  <option key={n} value={n}>
                    {fill(sw.slotOption, { n })}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-semibold">
              {sw.slotMax}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={SLOT_MAX_ORDERS}
                value={numText(v.slotMaxOrders)}
                onChange={(e) => sec.update("slotMaxOrders", numOrNull(e.target.value))}
                aria-describedby="slot-max-hint"
                className={`${inputClass} w-32`}
              />
              <span id="slot-max-hint" className="text-sm font-normal text-bo-muted">
                {sw.slotMaxHint}
              </span>
              {sec.errors.slotMaxOrders && <span className="text-sm font-medium text-status-refused-fg">{sec.errors.slotMaxOrders}</span>}
            </label>
            <Note>{fill(sw.daysAhead, { n: data.shop.dayMaxAhead })}</Note>
          </div>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="text-base font-semibold">{sw.prepTitle}</legend>
          <p className="text-sm text-bo-muted">{sw.prepHint}</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm font-semibold">
              {sw.prepMin}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={PREP_MAX}
                value={numText(v.prepMin)}
                onChange={(e) => sec.update("prepMin", numOrNull(e.target.value))}
                className={`${inputClass} w-24`}
              />
            </label>
            <span aria-hidden className="pb-3">
              –
            </span>
            <label className="flex flex-col gap-1 text-sm font-semibold">
              {sw.prepMax}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={PREP_MAX}
                value={numText(v.prepMax)}
                onChange={(e) => sec.update("prepMax", numOrNull(e.target.value))}
                className={`${inputClass} w-24`}
              />
            </label>
          </div>
          {sec.errors.prep && <p className="text-sm font-medium text-status-refused-fg">{sec.errors.prep}</p>}
        </fieldset>
        <Note>
          {sw.orderTypes}{" "}
          <Link href={`${SETTINGS_BASE}/delivery`} className="font-semibold text-bo-accent underline">
            {sw.orderTypesLink}
          </Link>
        </Note>
        <Plus ids={PLUS_FEATURES.ordering} />
      </TabPanel>

      <TabPanel idBase="rest" active={tab} id="dine">
        <Group title={r.groups.dineIn}>
          <Toggle find="restaurant.dine-in" label={sw.dineIn} hint={sw.dineInHint} checked={v.dineInOn} onChange={(x) => sec.update("dineInOn", x)} />
          {v.dineInOn && (
            <Toggle find="restaurant.dine-in-no-qr" label={sw.dineInNoQr} hint={sw.dineInNoQrHint} checked={v.dineInNoQr} onChange={(x) => sec.update("dineInNoQr", x)} />
          )}
          <Plus ids={PLUS_FEATURES.dineIn} />
        </Group>

        {v.dineInOn && (
          <Group title={tset.rules}>
            <Toggle find="restaurant.table-ok-first" label={tset.okFirst} hint={tset.okFirstHint} checked={v.tableOkFirst} onChange={(x) => sec.update("tableOkFirst", x)} />
            <div className="grid gap-3 sm:grid-cols-2">
              {([
                ["tableRoundsMax", tset.roundsMax, TABLE_LIMITS.roundsMax, "1"],
                ["tableIdleHours", tset.idle, TABLE_LIMITS.idleHours, "1"],
                ["tableHoldMinutes", tset.hold, TABLE_LIMITS.holdMinutes, "1"],
                ["servicePct", tset.service, TABLE_LIMITS.servicePct, "0.5"],
              ] as const).map(([key, label, [min, max], step]) => (
                <label key={key} className="flex flex-col gap-1 text-sm font-semibold">
                  {label}
                  <input
                    type="number"
                    inputMode="decimal"
                    min={min}
                    max={max}
                    step={step}
                    value={Number.isFinite(v[key]) ? v[key] : ""}
                    onChange={(e) => sec.update(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
                    className={`${inputClass} w-32`}
                  />
                  {key === "servicePct" && <span className="text-sm font-normal text-bo-muted">{tset.serviceHint}</span>}
                </label>
              ))}
            </div>
            {sec.errors.tables && <p className="text-sm font-medium text-status-refused-fg">{sec.errors.tables}</p>}
            <Link href="/dashboard/live?tab=tables" className="text-sm font-semibold text-bo-accent underline">{tset.open}</Link>
          </Group>
        )}

        <Group title={r.groups.kitchen}>
          <Toggle find="restaurant.kitchen-screen" label={sw.kitchenScreen} hint={sw.kitchenScreenHint} checked={v.kitchenScreenOn} onChange={(x) => sec.update("kitchenScreenOn", x)} />
          {v.kitchenScreenOn ? (
            <Toggle find="restaurant.kitchen-sound" label={sw.kitchenSound} hint={sw.kitchenSoundHint} checked={v.kitchenSoundOn} onChange={(x) => sec.update("kitchenSoundOn", x)} />
          ) : (
            <Toggle find="restaurant.kitchen-print" label={sw.kitchenPrint} hint={sw.kitchenPrintHint} checked={v.kitchenPrintOnConfirm} onChange={(x) => sec.update("kitchenPrintOnConfirm", x)} />
          )}
        </Group>

        <Group title={r.groups.book}>
          {/* Greyed until the shop has a WhatsApp number and opening hours (turning it off always works). */}
          <fieldset disabled={!bookReady && !v.bookButtonOn} className="flex flex-col gap-2 disabled:opacity-60">
            <Toggle find="restaurant.book-button" label={sw.bookButton} hint={sw.bookButtonHint} checked={v.bookButtonOn} onChange={(x) => sec.update("bookButtonOn", x)} />
          </fieldset>
          {!data.shop.whatsapp && <p className="text-sm font-medium text-bo-attention-text">{sw.bookNeedsWhatsapp}</p>}
          {!hasOpenHours(data.shop.hours) && <p className="text-sm font-medium text-bo-attention-text">{sw.bookNeedsHours}</p>}
        </Group>
      </TabPanel>

      <TabPanel idBase="rest" active={tab} id="marketing">
        <Toggle find="restaurant.upsells" label={sw.upsells} hint={sw.upsellsHint} checked={v.upsellsOn} onChange={(x) => sec.update("upsellsOn", x)} />
        {v.upsellsOn && (
          <div className="flex flex-col gap-2">
            <p className="text-base font-semibold">{sw.cartUpsell}</p>
            <p className="text-sm text-bo-muted">{sw.cartUpsellHint}</p>
            <ul className="flex flex-wrap gap-2">
              {v.cartUpsell.map((id) => (
                <li key={id} className="flex items-center gap-1 rounded-full border border-bo-border bg-white ps-3">
                  <span className="text-sm">{nameOf(id)}</span>
                  <button
                    type="button"
                    aria-label={fill(sw.remove, { name: nameOf(id) })}
                    className="flex h-11 w-11 items-center justify-center rounded-full text-bo-muted hover:bg-bo-page"
                    onClick={() =>
                      sec.update(
                        "cartUpsell",
                        v.cartUpsell.filter((x) => x !== id),
                      )
                    }
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            {v.cartUpsell.length < CART_UPSELL_MAX ? (
              <select
                aria-label={sw.cartUpsellAdd}
                value=""
                onChange={(e) => e.target.value && sec.update("cartUpsell", [...v.cartUpsell, e.target.value])}
                className={`${inputClass} w-auto max-w-full`}
              >
                <option value="">{sw.cartUpsellAdd}</option>
                {items
                  .filter((p) => !v.cartUpsell.includes(p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            ) : (
              <p className="text-sm text-bo-muted">{sw.cartUpsellFull}</p>
            )}
          </div>
        )}
        <Note>{sw.specials}</Note>
        <Plus ids={PLUS_FEATURES.marketing} />
      </TabPanel>
    </SectionCard>
  );
}
