/**
 * THE theme config — one place for everything about the 5 shop themes:
 * name + "Best for" (texts in lib/i18n/en.ts), tags (for the future theme
 * quiz / plan limits), fonts, colour palettes and default sections.
 *
 * Plan gating later (Step 18/22): `plan` on a theme or palette is the one
 * place to say which plan may use it. Everything is open for now.
 */
import { t } from "../i18n";
import type { Mode, PaletteTokens } from "./palette";
import type { SectionType } from "./section-types";

export const THEME_IDS = ["atelier", "glow", "pulse", "menu", "bloom"] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = "atelier";
export const isThemeId = (x: unknown): x is ThemeId => typeof x === "string" && (THEME_IDS as readonly string[]).includes(x);

/** A font from Google Fonts (loaded in lib/storefront/fonts.ts, display: swap). */
export type ThemeFont = { family: string; cssVar: string };

export type Palette = {
  id: string; // unique inside the theme, a-z 0-9 -
  name: string;
  mode: Mode;
  tokens: PaletteTokens;
};

export type ThemeDef = {
  id: ThemeId;
  name: string;
  bestFor: string;
  tags: string[];
  fonts: {
    heading: ThemeFont;
    body: ThemeFont;
    /** Arabic font: added in the translation step (one per theme). */
    arabic: ThemeFont | null;
  };
  palettes: Palette[]; // the first one is the default
  /** The default page, in order (a new shop starts with it). */
  defaultSections: SectionType[];
  /** Section types this theme doesn't show (kept, but hidden). */
  unused: SectionType[];
  plan?: string; // later: the lowest plan that can use this theme
};

const th = t.themes;

export const THEMES: Record<ThemeId, ThemeDef> = {
  atelier: {
    id: "atelier",
    name: th.atelier.name,
    bestFor: th.atelier.bestFor,
    tags: ["fashion", "kids", "clothes", "shoes", "bags", "accessories", "editorial"],
    fonts: {
      heading: { family: "Cormorant Garamond", cssVar: "--font-sf-cormorant" },
      body: { family: "Jost", cssVar: "--font-sf-jost" },
      arabic: null,
    },
    palettes: [
      { id: "ivory-rust", name: th.palettes.ivoryRust, mode: "light", tokens: { bg: "#F7F3EE", surface: "#FFFFFF", text: "#1B1A17", muted: "#6A6259", accent: "#B4532A", onAccent: "#FFFFFF", accent2: "#5E6B4E", onAccent2: "#FFFFFF", border: "#E4DCD1", positive: "#2F6B45" } },
      { id: "black-white", name: th.palettes.blackWhite, mode: "light", tokens: { bg: "#FFFFFF", surface: "#F5F5F5", text: "#111111", muted: "#595959", accent: "#111111", onAccent: "#FFFFFF", accent2: "#B4532A", onAccent2: "#FFFFFF", border: "#E2E2E2", positive: "#2F6B45" } },
      { id: "sage", name: th.palettes.sage, mode: "light", tokens: { bg: "#F3F5EF", surface: "#FFFFFF", text: "#1F2A1F", muted: "#566151", accent: "#4F6B4A", onAccent: "#FFFFFF", accent2: "#9C6638", onAccent2: "#FFFFFF", border: "#DCE3D5", positive: "#2F6B45" } },
      { id: "blush", name: th.palettes.blush, mode: "light", tokens: { bg: "#FBF3F1", surface: "#FFFFFF", text: "#2B1E1C", muted: "#6F5A55", accent: "#A8505A", onAccent: "#FFFFFF", accent2: "#E7B9AF", onAccent2: "#2B1E1C", border: "#EDDCD7", positive: "#2F6B45" } },
    ],
    defaultSections: ["announcement", "highlights", "hero", "welcome", "category_tiles", "product_row", "lookbook", "review_highlight", "trust_badges", "all_items", "about", "contact", "footer_links"],
    unused: ["flash_deal", "specials"],
  },
  glow: {
    id: "glow",
    name: th.glow.name,
    bestFor: th.glow.bestFor,
    tags: ["beauty", "cosmetics", "perfume", "jewellery", "skincare", "makeup", "soft"],
    fonts: {
      heading: { family: "Italiana", cssVar: "--font-sf-italiana" },
      body: { family: "Manrope", cssVar: "--font-sf-manrope" },
      arabic: null,
    },
    palettes: [
      { id: "rose", name: th.palettes.rose, mode: "light", tokens: { bg: "#FBF6F8", surface: "#FFFFFF", text: "#2A1E2C", muted: "#6A5869", accent: "#B03A6E", onAccent: "#FFFFFF", accent2: "#F0C9D8", onAccent2: "#2A1E2C", border: "#EEDFE6", positive: "#2F6B45" } },
      { id: "lilac", name: th.palettes.lilac, mode: "light", tokens: { bg: "#F7F4FB", surface: "#FFFFFF", text: "#261F33", muted: "#605774", accent: "#7A4FB5", onAccent: "#FFFFFF", accent2: "#D9CBF0", onAccent2: "#261F33", border: "#E4DDF0", positive: "#2F6B45" } },
      { id: "champagne-gold", name: th.palettes.champagneGold, mode: "light", tokens: { bg: "#FAF6EF", surface: "#FFFFFF", text: "#2A2418", muted: "#665C48", accent: "#7F612A", onAccent: "#FFFFFF", accent2: "#E6D3A8", onAccent2: "#2A2418", border: "#EADFCB", positive: "#2F6B45" } },
      { id: "noir", name: th.palettes.noir, mode: "dark", tokens: { bg: "#120E12", surface: "#1E181E", text: "#F5EDF2", muted: "#B9A9B4", accent: "#E58AB4", onAccent: "#1A0F15", accent2: "#C9A45C", onAccent2: "#1A0F15", border: "#3A2F38", positive: "#7FCB93" } },
    ],
    defaultSections: ["announcement", "hero", "welcome", "shade_finder", "product_row", "promo_banner", "review_highlight", "trust_badges", "all_items", "about", "contact", "footer_links"],
    unused: ["specials"],
  },
  pulse: {
    id: "pulse",
    name: th.pulse.name,
    bestFor: th.pulse.bestFor,
    tags: ["electronics", "gaming", "phones", "supplements", "sports", "tech", "bold"],
    fonts: {
      heading: { family: "Unbounded", cssVar: "--font-sf-unbounded" },
      body: { family: "Inter", cssVar: "--font-sf-inter" },
      arabic: null,
    },
    palettes: [
      { id: "neon-night", name: th.palettes.neonNight, mode: "dark", tokens: { bg: "#0B0D12", surface: "#151922", text: "#F2F5F7", muted: "#9AA3B2", accent: "#C6FF3D", onAccent: "#0B0D12", accent2: "#3DE0FF", onAccent2: "#0B0D12", border: "#262C38", positive: "#7FCB93" } },
      { id: "arctic", name: th.palettes.arctic, mode: "light", tokens: { bg: "#F4F8FC", surface: "#FFFFFF", text: "#0E1726", muted: "#52606F", accent: "#1F64D6", onAccent: "#FFFFFF", accent2: "#00A7C4", onAccent2: "#0E1726", border: "#DCE5EF", positive: "#2F6B45" } },
      { id: "carbon-red", name: th.palettes.carbonRed, mode: "dark", tokens: { bg: "#111214", surface: "#1C1D21", text: "#F3F3F4", muted: "#A3A5AB", accent: "#FF3B3B", onAccent: "#111214", accent2: "#FFB020", onAccent2: "#111214", border: "#2C2E33", positive: "#7FCB93" } },
      { id: "mint-tech", name: th.palettes.mintTech, mode: "light", tokens: { bg: "#F2FBF7", surface: "#FFFFFF", text: "#0D1F1A", muted: "#4B6159", accent: "#0B7A55", onAccent: "#FFFFFF", accent2: "#6C5CE7", onAccent2: "#FFFFFF", border: "#D5EDE3", positive: "#2F6B45" } },
    ],
    defaultSections: ["announcement", "hero", "welcome", "flash_deal", "category_tiles", "product_row", "steps", "review_highlight", "trust_badges", "all_items", "about", "contact", "footer_links"],
    unused: ["lookbook", "occasions", "specials"],
  },
  menu: {
    id: "menu",
    name: th.menu.name,
    bestFor: th.menu.bestFor,
    tags: ["restaurant", "food", "cafe", "bakery", "sweets", "catering"],
    fonts: {
      heading: { family: "Bricolage Grotesque", cssVar: "--font-sf-bricolage" },
      body: { family: "DM Sans", cssVar: "--font-sf-dmsans" },
      arabic: null,
    },
    palettes: [
      { id: "tomato", name: th.palettes.tomato, mode: "light", tokens: { bg: "#FFF8EF", surface: "#FFFFFF", text: "#1E140D", muted: "#6A5A4D", accent: "#C4321E", onAccent: "#FFFFFF", accent2: "#F5B83D", onAccent2: "#1E140D", border: "#F0E2D0", positive: "#2F5D3A" } },
      { id: "olive-cream", name: th.palettes.oliveCream, mode: "light", tokens: { bg: "#FBF7EC", surface: "#FFFFFF", text: "#22241A", muted: "#5F624B", accent: "#5F6B2D", onAccent: "#FFFFFF", accent2: "#C9772F", onAccent2: "#22241A", border: "#E8E2CC", positive: "#2F5D3A" } },
      { id: "charcoal-mustard", name: th.palettes.charcoalMustard, mode: "dark", tokens: { bg: "#1C1B19", surface: "#262522", text: "#F6F1E7", muted: "#B5AE9F", accent: "#E8B023", onAccent: "#1C1B19", accent2: "#F06A4F", onAccent2: "#1C1B19", border: "#3A3833", positive: "#7FCB93" } },
      { id: "ocean", name: th.palettes.ocean, mode: "light", tokens: { bg: "#F3F8FA", surface: "#FFFFFF", text: "#0F2230", muted: "#4C6270", accent: "#0F6E8C", onAccent: "#FFFFFF", accent2: "#F28C38", onAccent2: "#0F2230", border: "#D9E6EC", positive: "#2F6B45" } },
    ],
    defaultSections: ["announcement", "hero", "welcome", "category_tiles", "product_row", "steps", "trust_badges", "review_highlight", "specials", "all_items", "about", "contact", "footer_links"],
    unused: ["lookbook", "shade_finder", "occasions"],
  },
  bloom: {
    id: "bloom",
    name: th.bloom.name,
    bestFor: th.bloom.bestFor,
    tags: ["gifts", "flowers", "toys", "home", "party", "kids", "playful"],
    fonts: {
      heading: { family: "Fredoka", cssVar: "--font-sf-fredoka" },
      body: { family: "Nunito", cssVar: "--font-sf-nunito" },
      arabic: null,
    },
    palettes: [
      { id: "sunny", name: th.palettes.sunny, mode: "light", tokens: { bg: "#FFF5E6", surface: "#FFFFFF", text: "#2B2340", muted: "#615978", accent: "#FF7A59", onAccent: "#2B2340", accent2: "#3FA37C", onAccent2: "#2B2340", border: "#F2E3CB", positive: "#2F6B45" } },
      { id: "garden-green", name: th.palettes.gardenGreen, mode: "light", tokens: { bg: "#F1F8F1", surface: "#FFFFFF", text: "#1F2B22", muted: "#526256", accent: "#2E7D5B", onAccent: "#FFFFFF", accent2: "#FF7A59", onAccent2: "#1F2B22", border: "#D6E8D8", positive: "#2F6B45" } },
      { id: "candy", name: th.palettes.candy, mode: "light", tokens: { bg: "#FFF2F7", surface: "#FFFFFF", text: "#33203A", muted: "#6E5A75", accent: "#FF5FA2", onAccent: "#33203A", accent2: "#7454F2", onAccent2: "#FFFFFF", border: "#F6DCE8", positive: "#2F6B45" } },
      { id: "sky", name: th.palettes.sky, mode: "light", tokens: { bg: "#EEF6FF", surface: "#FFFFFF", text: "#1C2540", muted: "#535D77", accent: "#2F6FD6", onAccent: "#FFFFFF", accent2: "#FFC93D", onAccent2: "#1C2540", border: "#D6E6F7", positive: "#2F6B45" } },
    ],
    defaultSections: ["announcement", "hero", "welcome", "occasions", "category_tiles", "product_row", "promo_banner", "steps", "review_highlight", "trust_badges", "all_items", "about", "contact", "footer_links"],
    unused: ["specials"],
  },
};

export const THEME_LIST: ThemeDef[] = THEME_IDS.map((id) => THEMES[id]);

export function themeOf(id: unknown): ThemeDef {
  return THEMES[isThemeId(id) ? id : DEFAULT_THEME];
}

/** Is this section type shown by the theme? (Unused ones stay saved, hidden.) */
export function themeShows(theme: ThemeId, type: SectionType): boolean {
  return !THEMES[theme].unused.includes(type);
}

/** Neutral dark colours for a custom DARK palette on a theme that has no
 *  dark preset (only the neutrals are used; accents are the owner's). */
export const FALLBACK_DARK: PaletteTokens = {
  bg: "#121214", surface: "#1C1C20", text: "#F4F4F5", muted: "#A1A1AA",
  accent: "#FFFFFF", onAccent: "#121214", accent2: "#A1A1AA", onAccent2: "#121214", border: "#2E2E33", positive: "#7FCB93",
};
