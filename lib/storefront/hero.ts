/**
 * Hero text sits ON the photo, white, over a dark gradient ("scrim").
 * Contrast is checked for the WORST case — a pure white photo: wherever
 * the text can be, the scrim is at least HERO_SCRIM_MIN black, which keeps
 * white text at 4.5:1 or more (unit-tested). The text block is kept in
 * the lower part of the photo (where the scrim is that dark).
 */
import { contrastRatio } from "../settings/contrast";

export const HERO_SCRIM_MIN = 0.6; // black opacity under the text, at least
export const HERO_SCRIM_MAX = 0.82; // at the very bottom

/** The colour a white photo pixel becomes under `alpha` black. */
export function underScrim(alpha: number, photo = "#FFFFFF"): string {
  const n = parseInt(photo.slice(1), 16);
  const ch = (v: number) => Math.round(v * (1 - alpha)).toString(16).padStart(2, "0");
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`.toUpperCase();
}

/** Worst-case contrast of the white hero text. */
export const heroTextContrast = () => contrastRatio("#FFFFFF", underScrim(HERO_SCRIM_MIN)) ?? 0;
