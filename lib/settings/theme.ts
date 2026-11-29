import { t } from "@/lib/i18n";
import { HEX } from "@/lib/storefront/palette";
import { CUSTOM, serializeThemeSettings, type ThemeSettings } from "@/lib/storefront/theme-settings";
import { isThemeId, THEMES, type ThemeId } from "@/lib/storefront/themes";
import type { FieldErrors } from "./validate";

/** What the Theme & colours form sends. */
export type ThemeInput = {
  theme: string;
  palette: string;
  customMode: "light" | "dark";
  customMain: string;
  customAccent: string;
};

const m = () => t.backoffice.settings.theme.errors;

/** Same rules in the browser and on the server. */
export function validateTheme(input: Partial<ThemeInput>): {
  value: { theme: ThemeId; theme_settings: Record<string, unknown> };
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  const theme: ThemeId = isThemeId(input.theme) ? input.theme : "atelier";
  if (!isThemeId(input.theme)) errors.theme = m().theme;

  const palette = String(input.palette ?? "");
  const known = palette === CUSTOM || THEMES[theme].palettes.some((p) => p.id === palette);
  if (!known) errors.palette = m().palette;

  const hex = (field: string, v: unknown) => {
    const c = String(v ?? "").trim();
    if (!c) return null;
    if (!HEX.test(c)) {
      errors[field] = m().color;
      return null;
    }
    return c.toUpperCase();
  };
  const main = hex("customMain", input.customMain);
  const accent = hex("customAccent", input.customAccent);
  const mode = input.customMode === "dark" ? "dark" : "light";

  // The ONE custom palette is kept even while a preset is in use.
  const settings: ThemeSettings = {
    palette: known ? palette : null,
    custom: main || accent || palette === CUSTOM ? { mode, main, accent } : null,
  };
  return { value: { theme, theme_settings: serializeThemeSettings(settings) }, errors };
}
