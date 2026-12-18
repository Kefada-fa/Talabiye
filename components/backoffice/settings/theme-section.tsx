"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { saveThemeAction, startThemePreviewAction } from "@/app/dashboard/settings/design-actions";
import { fill, t } from "@/lib/i18n";
import type { DesignData } from "@/lib/backoffice/design";
import { validateTheme, type ThemeInput } from "@/lib/settings/theme";
import type { ShopSettings } from "@/lib/settings/types";
import { HEX } from "@/lib/storefront/palette";
import { readSections } from "@/lib/storefront/section-types";
import { CUSTOM, customAdvice, presetOf, resolveShopPalette } from "@/lib/storefront/theme-settings";
import { THEME_LIST, THEMES, type ThemeId } from "@/lib/storefront/themes";
import { ALL_THEME_FONT_VARS } from "@/lib/storefront/fonts";
import { ThemeSample, type SampleItem } from "@/components/storefront/theme-sample";
import { Choice, Field, inputClass, Note, SectionCard, secondaryButton, useReadOnly, useSection } from "./kit";

const th = t.backoffice.settings.theme;
const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export function ThemeSection({ settings, design }: { settings: ShopSettings; design?: DesignData }) {
  const readOnly = useReadOnly();
  const saved = settings.themeSettings;
  const sec = useSection<ThemeInput>({
    theme: settings.theme,
    palette: saved.palette === CUSTOM && saved.custom ? CUSTOM : presetOf(settings.theme, saved.palette).id,
    customMode: saved.custom?.mode ?? "light",
    customMain: saved.custom?.main ?? "",
    customAccent: saved.custom?.accent ?? "",
  });
  const v = sec.value;
  const theme = v.theme as ThemeId;
  const def = THEMES[theme];
  const [trying, startTry] = useTransition();
  const [tryError, setTryError] = useState<string | null>(null);

  const custom = { mode: v.customMode, main: HEX.test(v.customMain) ? v.customMain : null, accent: HEX.test(v.customAccent) ? v.customAccent : null };
  const shown = resolveShopPalette(theme, { palette: v.palette, custom }).palette;
  const advice = v.palette === CUSTOM ? customAdvice(theme, custom) : null;

  // Sections the chosen theme doesn't use (they stay saved, hidden).
  const hiddenTypes = useMemo(() => {
    const types = new Set(readSections(settings.sections, def.defaultSections).map((x) => x.type));
    return def.unused.filter((x) => types.has(x)).map((x) => t.backoffice.shopPage.types[x].name);
  }, [settings.sections, def]);

  const items: SampleItem[] = (design?.products ?? [])
    .filter((p) => p.photo)
    .slice(0, 4)
    .map((p) => ({ name: p.name, price: money(p.price), salePrice: p.salePrice ? money(p.salePrice) : null, photo: p.photo }));

  function chooseTheme(id: ThemeId) {
    // A preset of the old theme doesn't exist in the new one → its first.
    sec.setValue({ ...v, theme: id, palette: v.palette === CUSTOM ? CUSTOM : THEMES[id].palettes[0].id });
    sec.setSavedAt(0);
  }

  function tryOnShop() {
    setTryError(null);
    const errors = validateTheme(v).errors;
    if (Object.keys(errors).length) return setTryError(t.backoffice.settings.errors.fixFields);
    // Open the tab NOW (a tab opened after waiting is blocked on phones).
    const tab = window.open("", "_blank");
    startTry(async () => {
      const res = await startThemePreviewAction(v);
      if (!res.ok) {
        tab?.close();
        setTryError(res.error);
        return;
      }
      if (tab) tab.location.href = res.url;
      else window.location.href = res.url;
    });
  }

  return (
    <SectionCard
      id="theme"
      title={th.title}
      intro={th.intro}
      dirty={sec.dirty}
      pending={sec.pending}
      error={sec.error}
      savedAt={sec.savedAt}
      onSave={() => sec.save(saveThemeAction, (x) => validateTheme(x).errors)}
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* ---- Themes ---- */}
          <fieldset className={`flex flex-col gap-3 ${ALL_THEME_FONT_VARS}`}>
            <legend className="mb-2 text-sm font-semibold">{th.themeHeading}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {THEME_LIST.map((x) => {
                const on = x.id === theme;
                const p = x.palettes[0].tokens;
                return (
                  <label
                    key={x.id}
                    className={`flex cursor-pointer flex-col gap-2 rounded-xl border-2 p-3.5 ${on ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white hover:border-zinc-300"}`}
                  >
                    <span className="flex items-center gap-3">
                      <input type="radio" name="theme" value={x.id} checked={on} onChange={() => chooseTheme(x.id)} className="h-5 w-5 accent-bo-accent" />
                      <span className="text-xl leading-none" style={{ fontFamily: `var(${x.fonts.heading.cssVar})` }}>{x.name}</span>
                      {x.id === settings.theme && (
                        <span className="ms-auto rounded-full bg-bo-page px-2 py-0.5 text-xs font-semibold text-bo-muted">{th.current}</span>
                      )}
                    </span>
                    <span className="text-sm text-bo-muted">
                      <b className="font-semibold text-bo-ink">{th.bestFor}</b> {x.bestFor}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="flex overflow-hidden rounded-full border border-bo-border">
                        {[p.bg, p.text, p.accent, p.accent2].map((c, i) => (
                          <span key={i} className="h-5 w-5" style={{ backgroundColor: c }} />
                        ))}
                      </span>
                      <span className="text-xs text-bo-muted">{fill(th.fonts, { heading: x.fonts.heading.family, body: x.fonts.body.family })}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {sec.errors.theme && <p className="text-sm font-medium text-status-refused-fg">{sec.errors.theme}</p>}
          </fieldset>

          {hiddenTypes.length > 0 && <Note>{fill(th.unusedNote, { theme: def.name, types: hiddenTypes.join(", ") })}</Note>}

          {/* ---- Palettes of this theme + custom ---- */}
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-semibold">{th.paletteHeading}</legend>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {def.palettes.map((p) => (
                <PaletteChoice
                  key={p.id}
                  name={p.name}
                  tag={p.mode === "dark" ? th.dark : th.light}
                  colors={[p.tokens.bg, p.tokens.text, p.tokens.accent, p.tokens.accent2]}
                  checked={v.palette === p.id}
                  onChange={() => sec.update("palette", p.id)}
                />
              ))}
              <PaletteChoice
                name={th.custom}
                tag={v.customMode === "dark" ? th.dark : th.light}
                colors={[shown.bg, shown.text, custom.main ?? def.palettes[0].tokens.accent, custom.accent ?? def.palettes[0].tokens.accent2]}
                checked={v.palette === CUSTOM}
                onChange={() => sec.update("palette", CUSTOM)}
              />
            </div>
            {sec.errors.palette && <p className="text-sm font-medium text-status-refused-fg">{sec.errors.palette}</p>}
          </fieldset>

          {v.palette === CUSTOM && (
            <div className="flex flex-col gap-4 rounded-xl border border-bo-border p-4">
              <p className="text-sm text-bo-muted">{th.customIntro}</p>
              <Choice find="theme.custom-mode"
                label={th.customMode}
                value={v.customMode}
                options={[{ value: "light", label: th.light }, { value: "dark", label: th.dark }]}
                onChange={(x) => sec.update("customMode", x)}
              />
              <div className="grid gap-4 md:grid-cols-2">
                <ColorInput label={th.main} value={v.customMain} fallback={def.palettes[0].tokens.accent} error={sec.errors.customMain} onChange={(x) => sec.update("customMain", x)} />
                <ColorInput label={th.accent} value={v.customAccent} fallback={def.palettes[0].tokens.accent2} error={sec.errors.customAccent} onChange={(x) => sec.update("customAccent", x)} />
              </div>
              {advice && (advice.mainAsText || advice.accentAsText) ? (
                <div className="flex flex-col gap-2">
                  {advice.mainAsText && (
                    <Note tone="warning">
                      <span className="flex flex-wrap items-center gap-2">
                        <Swatch color={advice.mainAsText} /> {fill(th.mainAsText, { color: advice.mainAsText })}
                        {!readOnly && (
                          <button type="button" className={secondaryButton} onClick={() => sec.update("customMain", advice.mainAsText!)}>
                            {fill(th.useShade, { color: advice.mainAsText })}
                          </button>
                        )}
                      </span>
                    </Note>
                  )}
                  {advice.accentAsText && (
                    <Note tone="warning">
                      <span className="flex flex-wrap items-center gap-2">
                        <Swatch color={advice.accentAsText} /> {fill(th.accentAsText, { color: advice.accentAsText })}
                        {!readOnly && (
                          <button type="button" className={secondaryButton} onClick={() => sec.update("customAccent", advice.accentAsText!)}>
                            {fill(th.useShade, { color: advice.accentAsText })}
                          </button>
                        )}
                      </span>
                    </Note>
                  )}
                </div>
              ) : (
                <p className="text-sm font-semibold text-status-paid-fg">{th.allReadable}</p>
              )}
            </div>
          )}

          {!readOnly && (
            <div className="flex flex-col gap-2">
              <button type="button" onClick={tryOnShop} disabled={trying} className={`${secondaryButton} w-fit`}>
                {trying ? th.tryWorking : `${th.tryOnShop} ↗`}
              </button>
              <p className="text-sm text-bo-muted">{th.tryHint}</p>
              {tryError && <p role="alert" className="text-sm font-medium text-status-refused-fg">{tryError}</p>}
            </div>
          )}
        </div>

        {/* ---- Live preview ---- */}
        <div className="flex flex-col gap-2 lg:sticky lg:top-6 lg:self-start">
          <span className="text-sm font-semibold">{th.preview}</span>
          <ThemeSample
            theme={theme}
            palette={shown}
            shopName={settings.name}
            logoUrl={settings.logoUrl}
            heroText={settings.heroText}
            items={items}
          />
          <p className="text-center text-xs text-bo-muted">{th.previewHint}</p>
        </div>
      </div>
    </SectionCard>
  );
}

function Swatch({ color }: { color: string }) {
  return <span className="inline-block h-5 w-5 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: color }} />;
}

function PaletteChoice({ name, tag, colors, checked, onChange }: { name: string; tag: string; colors: string[]; checked: boolean; onChange: () => void }) {
  return (
    <label
      className={`flex min-h-11 cursor-pointer flex-col gap-2 rounded-xl border-2 p-2.5 ${checked ? "border-bo-accent bg-bo-accent/5" : "border-bo-border bg-white hover:border-zinc-300"}`}
    >
      <span className="flex h-8 overflow-hidden rounded-lg border border-black/10">
        {colors.map((c, i) => (
          <span key={i} className="flex-1" style={{ backgroundColor: c }} />
        ))}
      </span>
      <span className="flex items-start gap-2">
        <input type="radio" name="palette" checked={checked} onChange={onChange} className="mt-0.5 h-4 w-4 shrink-0 accent-bo-accent" />
        <span className="flex min-w-0 flex-col">
          <span className="text-sm font-semibold leading-tight">{name}</span>
          <span className="text-xs text-bo-muted">{tag}</span>
        </span>
      </span>
    </label>
  );
}

function ColorInput({ label, value, fallback, error, onChange }: { label: string; value: string; fallback: string; error?: string; onChange: (v: string) => void }) {
  const id = useId();
  const shown = HEX.test(value) ? value : fallback;
  return (
    <Field find={null} label={label} hint={th.colorHint} error={error} htmlFor={id}>
      <div className="flex gap-2">
        <input
          type="color"
          aria-label={label}
          value={shown.toLowerCase()}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-bo-border bg-white p-1"
        />
        <input
          id={id}
          value={value}
          placeholder={fallback}
          maxLength={7}
          onChange={(e) => onChange(e.target.value.trim())}
          aria-invalid={!!error}
          className={`${inputClass} font-mono uppercase`}
        />
      </div>
    </Field>
  );
}

