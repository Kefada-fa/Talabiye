import type { ThemeId } from "./themes";

/**
 * How each theme LOOKS: class names only, colours ONLY from the tokens
 * (bg-sf-*, text-sf-*, border-sf-*). One place, so the 16 sections and the
 * product page stay consistent per theme.
 *   Atelier: editorial serif, square 4:5 cards, quiet lines.
 *   Glow:    soft moving colour blobs, frosted-glass cards, round shapes.
 *   Pulse:   grid lines, neon glow, bold uppercase, tight corners.
 *   Menu:    bold food look, big rounded cards, chunky "+" buttons.
 *   Bloom:   chunky outlines + hard shadows, wavy dividers, playful.
 * Motion classes all go through "sf-anim" (off for reduced-motion users).
 */
export type Skin = {
  heading: string; // section titles + item names on the product page
  display: string; // the biggest titles (hero)
  eyebrow: string; // small labels above titles
  card: string; // product cards + boxes
  photo: string; // rounding of photos inside cards
  button: string; // main button (accent)
  ghost: string; // secondary button
  chip: string; // filter chips, option chips (not selected)
  chipOn: string; // selected chip
  circle: string; // story circles ring
  hero: string; // hero frame
  header: string; // shop header bar
  sectionGap: string; // vertical rhythm
  divider: "none" | "line" | "wave";
};

const base = "inline-flex min-h-11 items-center justify-center gap-2 px-5 text-sm font-semibold transition-transform active:scale-[0.98]";

export const SKINS: Record<ThemeId, Skin> = {
  atelier: {
    heading: "font-sf-heading text-3xl font-medium italic leading-tight tracking-tight",
    display: "font-sf-heading text-4xl font-medium italic leading-[1.05] tracking-tight md:text-6xl",
    eyebrow: "text-[11px] font-medium uppercase tracking-[0.25em] text-sf-muted",
    card: "bg-sf-surface",
    photo: "rounded-none",
    button: `${base} rounded-none bg-sf-accent text-sf-on-accent uppercase tracking-[0.18em] text-xs`,
    ghost: `${base} rounded-none border border-sf-text text-sf-text uppercase tracking-[0.18em] text-xs`,
    chip: "inline-flex min-h-11 items-center rounded-none border border-sf-border px-4 text-sm",
    chipOn: "inline-flex min-h-11 items-center rounded-none border border-sf-text bg-sf-text px-4 text-sm text-sf-bg",
    circle: "rounded-full p-[3px] ring-1 ring-sf-accent",
    hero: "rounded-none",
    header: "border-b border-sf-border bg-sf-bg/95",
    sectionGap: "gap-12 md:gap-16",
    divider: "line",
  },
  glow: {
    heading: "font-sf-heading text-3xl tracking-wide",
    display: "font-sf-heading text-4xl leading-tight tracking-wide md:text-6xl",
    eyebrow: "text-xs font-semibold uppercase tracking-[0.2em] text-sf-accent-text",
    card: "rounded-3xl border border-sf-border/60 bg-sf-surface/70 shadow-sm backdrop-blur-md",
    photo: "rounded-[22px]",
    button: `${base} rounded-full bg-sf-accent text-sf-on-accent shadow-[0_8px_24px_-10px_var(--sf-accent)]`,
    ghost: `${base} rounded-full border border-sf-border bg-sf-surface/70 text-sf-text backdrop-blur`,
    chip: "inline-flex min-h-11 items-center rounded-full border border-sf-border bg-sf-surface/70 px-4 text-sm backdrop-blur",
    chipOn: "inline-flex min-h-11 items-center rounded-full bg-sf-accent px-4 text-sm font-semibold text-sf-on-accent",
    circle: "rounded-full p-[3px] bg-gradient-to-tr from-sf-accent to-sf-accent-2",
    hero: "rounded-[32px]",
    header: "border-b border-sf-border/50 bg-sf-bg/70 backdrop-blur-md",
    sectionGap: "gap-12 md:gap-16",
    divider: "none",
  },
  pulse: {
    heading: "font-sf-heading text-2xl font-bold uppercase tracking-tight md:text-3xl",
    display: "font-sf-heading text-4xl font-bold uppercase leading-[0.95] tracking-tight md:text-6xl",
    eyebrow: "font-mono text-xs font-semibold uppercase tracking-widest text-sf-accent-text",
    card: "rounded-lg border border-sf-border bg-sf-surface transition-shadow hover:shadow-[0_0_24px_-6px_var(--sf-accent)]",
    photo: "rounded-md",
    button: `${base} rounded-md bg-sf-accent font-bold uppercase tracking-wider text-sf-on-accent shadow-[0_0_24px_-6px_var(--sf-accent)]`,
    ghost: `${base} rounded-md border border-sf-accent text-sf-accent-text uppercase tracking-wider`,
    chip: "inline-flex min-h-11 items-center rounded-md border border-sf-border bg-sf-surface px-4 font-mono text-xs uppercase tracking-wider",
    chipOn: "inline-flex min-h-11 items-center rounded-md border border-sf-accent bg-sf-accent px-4 font-mono text-xs font-bold uppercase tracking-wider text-sf-on-accent",
    circle: "rounded-full p-[3px] bg-sf-accent shadow-[0_0_14px_-2px_var(--sf-accent)]",
    hero: "rounded-xl",
    header: "border-b border-sf-border bg-sf-bg/90 backdrop-blur",
    sectionGap: "gap-10 md:gap-14",
    divider: "line",
  },
  menu: {
    heading: "font-sf-heading text-3xl font-extrabold tracking-tight",
    display: "font-sf-heading text-4xl font-extrabold leading-[1.02] tracking-tight md:text-6xl",
    eyebrow: "text-sm font-bold text-sf-accent-text",
    card: "rounded-2xl border border-sf-border bg-sf-surface",
    photo: "rounded-xl",
    button: `${base} rounded-full bg-sf-accent font-bold text-sf-on-accent`,
    ghost: `${base} rounded-full border-2 border-sf-text font-bold text-sf-text`,
    chip: "inline-flex min-h-11 items-center rounded-full border border-sf-border bg-sf-surface px-4 text-sm font-semibold",
    chipOn: "inline-flex min-h-11 items-center rounded-full bg-sf-text px-4 text-sm font-bold text-sf-bg",
    circle: "rounded-full p-[3px] ring-2 ring-sf-accent",
    hero: "rounded-3xl",
    header: "border-b border-sf-border bg-sf-bg/95",
    sectionGap: "gap-10 md:gap-14",
    divider: "none",
  },
  bloom: {
    heading: "font-sf-heading text-3xl font-semibold",
    display: "font-sf-heading text-4xl font-semibold leading-tight md:text-6xl",
    eyebrow: "text-sm font-bold text-sf-accent-2-text",
    card: "rounded-3xl border-2 border-sf-text bg-sf-surface shadow-[4px_4px_0_0_var(--sf-text)]",
    photo: "rounded-2xl",
    button: `${base} rounded-full border-2 border-sf-text bg-sf-accent font-bold text-sf-on-accent shadow-[3px_3px_0_0_var(--sf-text)]`,
    ghost: `${base} rounded-full border-2 border-sf-text bg-sf-surface font-bold text-sf-text shadow-[3px_3px_0_0_var(--sf-text)]`,
    chip: "inline-flex min-h-11 items-center rounded-full border-2 border-sf-text bg-sf-surface px-4 text-sm font-bold",
    chipOn: "inline-flex min-h-11 items-center rounded-full border-2 border-sf-text bg-sf-accent-2 px-4 text-sm font-bold text-sf-on-accent-2",
    circle: "rounded-full border-2 border-sf-text p-[3px] bg-sf-accent-2",
    hero: "rounded-[36px] border-2 border-sf-text shadow-[6px_6px_0_0_var(--sf-text)]",
    header: "border-b-2 border-sf-text bg-sf-bg",
    sectionGap: "gap-6 md:gap-8",
    divider: "wave",
  },
};
