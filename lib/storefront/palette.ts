/**
 * Shop page colours: TOKENS, never fixed colours in theme components.
 *
 *   bg         page background          surface     cards, sheets
 *   text       main text                muted       secondary text
 *   accent     buttons, highlights      onAccent    text ON accent
 *   accent2    badges, second colour    onAccent2   text ON accent2
 *   border     lines
 *   positive   "good" colour: Open now, Vegetarian / Vegan badges
 * Worked out automatically (never stored):
 *   onPositive text ON positive
 *   accentText the accent colour as TEXT (prices, links) — the nearest
 *              shade of `accent` that is readable on bg AND surface.
 *
 * Every pair that carries text must reach 4.5:1 (WCAG AA). Presets are
 * checked by a unit test (tests/palettes.test.ts); custom colours are
 * fixed automatically, so unreadable text is never published.
 */
import { contrastRatio, MIN_CONTRAST } from "../settings/contrast";

export const HEX = /^#[0-9A-Fa-f]{6}$/;

export type PaletteTokens = {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  onAccent: string;
  accent2: string;
  onAccent2: string;
  border: string;
  positive: string;
};

export type ResolvedPalette = PaletteTokens & { accentText: string; accent2Text: string; onPositive: string };

export type Mode = "light" | "dark";

/** The text pairs that must be readable: [text colour, background]. */
export const TEXT_PAIRS: readonly (readonly [keyof ResolvedPalette, keyof ResolvedPalette])[] = [
  ["text", "bg"],
  ["text", "surface"],
  ["muted", "bg"],
  ["muted", "surface"],
  ["onAccent", "accent"],
  ["onAccent2", "accent2"],
  ["onPositive", "positive"],
  ["accentText", "bg"],
  ["accentText", "surface"],
  ["accent2Text", "bg"],
  ["accent2Text", "surface"],
];

// ------------------------------------------------------------ colour maths
function toRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** Mixes two colours: amount 0 = a, 1 = b. */
export function mix(a: string, b: string, amount: number): string {
  const x = toRgb(a);
  const y = toRgb(b);
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * amount) as [number, number, number]);
}

const ratio = (a: string, b: string) => contrastRatio(a, b) ?? 1;

/** Lowest contrast of `fg` against several backgrounds. */
export function minContrast(fg: string, backgrounds: string[]): number {
  return Math.min(...backgrounds.map((b) => ratio(fg, b)));
}

/**
 * The nearest shade of `color` that is readable (4.5:1) on all the
 * backgrounds: mixes in black (on light backgrounds) or white (on dark
 * ones), step by step, keeping the colour's look as much as possible.
 */
export function readableShade(color: string, backgrounds: string[], min = MIN_CONTRAST): string {
  if (minContrast(color, backgrounds) >= min) return color.toUpperCase();
  const lightBgs = backgrounds.every((b) => ratio(b, "#000000") >= ratio(b, "#FFFFFF"));
  const target = lightBgs ? "#000000" : "#FFFFFF";
  for (let step = 1; step <= 100; step++) {
    const c = mix(color, target, step / 100);
    if (minContrast(c, backgrounds) >= min) return c;
  }
  return target;
}

/** Text ON a colour: the preferred colours first, else black or white
 *  (one of them always reaches 4.5:1). */
export function textOn(background: string, preferred: string[] = ["#FFFFFF"]): string {
  for (const p of preferred) if (HEX.test(p) && ratio(p, background) >= MIN_CONTRAST) return p.toUpperCase();
  return ratio("#000000", background) >= ratio("#FFFFFF", background) ? "#000000" : "#FFFFFF";
}

/** Adds the worked-out tokens and repairs any unreadable pair. */
export function resolveTokens(p: PaletteTokens): ResolvedPalette {
  const backs = [p.bg, p.surface];
  const text = readableShade(p.text, backs);
  const muted = readableShade(p.muted, backs);
  return {
    ...p,
    text,
    muted,
    onAccent: textOn(p.accent, [p.onAccent, "#FFFFFF", text]),
    onAccent2: textOn(p.accent2, [p.onAccent2, "#FFFFFF", text]),
    accentText: readableShade(p.accent, backs),
    accent2Text: readableShade(p.accent2, backs),
    onPositive: textOn(p.positive, ["#FFFFFF", text]),
  };
}

/** Every text pair below 4.5:1 (empty = all readable). */
export function contrastProblems(p: ResolvedPalette): { pair: string; ratio: number }[] {
  return TEXT_PAIRS.map(([fg, bg]) => ({ pair: `${fg} on ${bg}`, ratio: ratio(p[fg], p[bg]) })).filter(
    (x) => x.ratio < MIN_CONTRAST,
  );
}

/** CSS variables for a palette (used as an inline style on the shop page). */
export function paletteVars(p: ResolvedPalette): Record<string, string> {
  return {
    "--sf-bg": p.bg,
    "--sf-surface": p.surface,
    "--sf-text": p.text,
    "--sf-muted": p.muted,
    "--sf-accent": p.accent,
    "--sf-on-accent": p.onAccent,
    "--sf-accent-2": p.accent2,
    "--sf-on-accent-2": p.onAccent2,
    "--sf-accent-text": p.accentText,
    "--sf-accent-2-text": p.accent2Text,
    "--sf-border": p.border,
    "--sf-positive": p.positive,
    "--sf-on-positive": p.onPositive,
  };
}

/** Same as paletteVars, as a CSS text ("--sf-bg: #…; …"). Colours are
 *  always #RRGGBB here (checked), so nothing else can reach the CSS. */
export function paletteCss(p: ResolvedPalette): string {
  return Object.entries(paletteVars(p))
    .filter(([, v]) => HEX.test(v))
    .map(([k, v]) => `${k}: ${v};`)
    .join(" ");
}
