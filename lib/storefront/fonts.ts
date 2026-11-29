import { Bricolage_Grotesque, Cormorant_Garamond, DM_Sans, Fredoka, Inter, Italiana, Jost, Manrope, Nunito, Unbounded } from "next/font/google";
import type { ThemeId } from "./themes";

/**
 * Theme fonts (Latin for now; each theme has an `arabic` slot in
 * lib/storefront/themes.ts for the translation step).
 * display: swap = text shows at once in a fallback font. preload: false =
 * a font file downloads only when a page actually uses it, so a shop only
 * loads its own theme's fonts.
 * The CSS variable names match `cssVar` in the theme config.
 * (Next.js needs every option written out here — no shared object.)
 */
const cormorant = Cormorant_Garamond({ subsets: ["latin"], display: "swap", preload: false, weight: ["500", "600", "700"], variable: "--font-sf-cormorant" });
const jost = Jost({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-jost" });
const italiana = Italiana({ subsets: ["latin"], display: "swap", preload: false, weight: "400", variable: "--font-sf-italiana" });
const manrope = Manrope({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-manrope" });
const unbounded = Unbounded({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-unbounded" });
const inter = Inter({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-inter" });
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-bricolage" });
const dmSans = DM_Sans({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-dmsans" });
const fredoka = Fredoka({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-fredoka" });
const nunito = Nunito({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-sf-nunito" });

/** Class names that define one theme's font variables. */
export const THEME_FONT_VARS: Record<ThemeId, string> = {
  atelier: `${cormorant.variable} ${jost.variable}`,
  glow: `${italiana.variable} ${manrope.variable}`,
  pulse: `${unbounded.variable} ${inter.variable}`,
  menu: `${bricolage.variable} ${dmSans.variable}`,
  bloom: `${fredoka.variable} ${nunito.variable}`,
};

/** All of them (the theme picker shows every theme's fonts). */
export const ALL_THEME_FONT_VARS = Object.values(THEME_FONT_VARS).join(" ");
