/**
 * shops.theme_settings — which palette the shop uses:
 *   { "palette": "<preset id>" | "custom",
 *     "custom": { "mode": "light" | "dark", "main": "#RRGGBB", "accent": "#RRGGBB" } }
 * {} = the theme's first palette. ONE custom palette per shop: it is kept
 * when the theme changes (only the neutral shades come from the theme).
 * The database checks the shape (private.theme_settings_ok).
 */
import { HEX, resolveTokens, type Mode, type PaletteTokens, type ResolvedPalette } from "./palette";
import { FALLBACK_DARK, themeOf, type Palette, type ThemeId } from "./themes";

export type CustomColors = { mode: Mode; main: string | null; accent: string | null };
export type ThemeSettings = { palette: string | null; custom: CustomColors | null };

export const CUSTOM = "custom";

export function parseThemeSettings(raw: unknown): ThemeSettings {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const c = o.custom && typeof o.custom === "object" ? (o.custom as Record<string, unknown>) : null;
  const hex = (x: unknown) => (typeof x === "string" && HEX.test(x) ? x.toUpperCase() : null);
  return {
    palette: typeof o.palette === "string" && /^[a-z0-9-]{1,30}$/.test(o.palette) ? o.palette : null,
    custom: c ? { mode: c.mode === "dark" ? "dark" : "light", main: hex(c.main), accent: hex(c.accent) } : null,
  };
}

/** What gets saved (only known keys, nulls left out). */
export function serializeThemeSettings(s: ThemeSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.palette) out.palette = s.palette;
  if (s.custom) {
    const c: Record<string, string> = { mode: s.custom.mode };
    if (s.custom.main) c.main = s.custom.main;
    if (s.custom.accent) c.accent = s.custom.accent;
    out.custom = c;
  }
  return out;
}

/** The preset in use (unknown id, or one of another theme → the theme's first). */
export function presetOf(theme: ThemeId, paletteId: string | null): Palette {
  const def = themeOf(theme);
  return def.palettes.find((p) => p.id === paletteId) ?? def.palettes[0];
}

/** The neutral shades a custom palette is built on (theme's first light / dark preset). */
function baseFor(theme: ThemeId, mode: Mode): PaletteTokens {
  const p = themeOf(theme).palettes.find((x) => x.mode === mode);
  return p ? p.tokens : mode === "dark" ? FALLBACK_DARK : themeOf(theme).palettes[0].tokens;
}

/** A custom palette: the owner's main + accent on the theme's neutrals.
 *  Text on the colours and the text shades are worked out (always readable). */
export function customTokens(theme: ThemeId, c: CustomColors): PaletteTokens {
  const base = baseFor(theme, c.mode);
  const accent = c.main ?? base.accent;
  const accent2 = c.accent ?? base.accent2;
  return {
    ...base,
    accent,
    onAccent: base.onAccent,
    accent2,
    onAccent2: base.onAccent2,
  };
}

export type ShopPalette = { id: string; mode: Mode; palette: ResolvedPalette };

/** The colours a shop page uses (always readable: see resolveTokens). */
export function resolveShopPalette(theme: ThemeId, settings: ThemeSettings): ShopPalette {
  if (settings.palette === CUSTOM && settings.custom) {
    return { id: CUSTOM, mode: settings.custom.mode, palette: resolveTokens(customTokens(theme, settings.custom)) };
  }
  const preset = presetOf(theme, settings.palette);
  return { id: preset.id, mode: preset.mode, palette: resolveTokens(preset.tokens) };
}

/**
 * Advice for custom colours, shown BEFORE saving: when a colour can't be
 * used as text on the page as it is, the shop page uses the nearest
 * readable shade instead (`suggested`). Nothing unreadable is published.
 */
export function customAdvice(theme: ThemeId, c: CustomColors) {
  const p = resolveTokens(customTokens(theme, c));
  const tokens = customTokens(theme, c);
  return {
    palette: p,
    mainAsText: tokens.accent.toUpperCase() === p.accentText ? null : p.accentText,
    accentAsText: tokens.accent2.toUpperCase() === p.accent2Text ? null : p.accent2Text,
  };
}
