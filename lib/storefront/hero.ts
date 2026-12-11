/**
 * Hero text sits ON the photo, white, over a dark gradient ("scrim").
 * Contrast is checked for the WORST case — a pure white photo: wherever
 * the text can be, the scrim is at least HERO_SCRIM_MIN black, which keeps
 * white text at 4.5:1 or more (unit-tested). The text block is kept in
 * the lower part of the photo (where the scrim is that dark).
 */
import { contrastRatio } from "../settings/contrast";
import type { Focus, HeroSlide, PhoneShape } from "./section-types";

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

// ------------------------------------------------------------ slideshow (10.5)

export const HERO_SLIDE_MS = 5000; // each photo
/** Review highlight row: a little faster than the banner photos. */
export const REVIEW_SLIDE_MS = Math.round(HERO_SLIDE_MS * 0.7);
export const HERO_VIDEO_SLIDE_MS = 10000; // the video slide

/** Slide number that loops (−1 → last, n → 0). */
export const nextSlide = (i: number, n: number) => (n <= 0 ? 0 : ((i % n) + n) % n);

/**
 * What the slideshow shows, in order: the photos (max 5, empty slides
 * skipped), with the video as its OWN slide at the owner's place
 * (videoSlide: 1 = first; past the end = last). The video slide shows
 * photo 1 as its cover while the video loads (and for reduced motion).
 */
export function heroSlides(slides: HeroSlide[], video: string | null, videoSlide = 1): { photo: string; focus: Focus; video: string | null }[] {
  const photos = slides.filter((s): s is HeroSlide & { photo: string } => !!s.photo).slice(0, 5);
  const out = photos.map((s) => ({ photo: s.photo, focus: s.photo_focus, video: null as string | null }));
  if (video && photos.length) {
    const at = Math.min(Math.max(1, Math.floor(videoSlide)), out.length + 1) - 1;
    out.splice(at, 0, { photo: photos[0].photo, focus: photos[0].photo_focus, video });
  }
  return out;
}

/**
 * The hero's shape on phones: Tall 4:5, Square, or the first photo's own
 * shape ("Whole photo", no cropping; 4:5 when its size isn't known).
 * Computers: always the wide 70vh frame (same focus point).
 */
export function phoneShape(shape: PhoneShape, first?: HeroSlide | null): { className: string; ratio: string | null; measure: boolean } {
  if (shape === "square") return { className: "aspect-square", ratio: null, measure: false };
  if (shape === "whole") {
    // Size known (saved at upload) → its shape now. Older photos: 4:5 until
    // the phone has measured the photo (measure = true).
    if (first?.w && first?.h) return { className: "aspect-(--hero-ratio)", ratio: wholeRatio(first.w, first.h), measure: false };
    return { className: "aspect-(--hero-ratio)", ratio: wholeRatio(4, 5), measure: true };
  }
  return { className: "aspect-[4/5]", ratio: null, measure: false };
}

/** "Whole photo" shape: the photo's own, kept between 9:16 (very tall) and 16:9 (very wide). */
export const wholeRatio = (w: number, h: number) => Math.min(16 / 9, Math.max(9 / 16, w / h)).toFixed(4);

// ------------------------------------------------------------ video fit

/** "Fill" may cut at most this share of the video; more → show it whole. */
export const VIDEO_FILL_MAX_CUT = 0.3;
/** A typical computer banner (wide, 70vh high) — for the owner's notes. */
export const COMPUTER_HERO_RATIO = 2;

export type VideoFit = "fill" | "whole";

/**
 * How the banner video fits its frame. "fill" covers the frame (a little
 * is cut); "whole" shows the full video centred with a soft blurred
 * background — never a tall reel cropped to a thin strip. Unknown sizes = fill.
 */
export function videoFit(videoW: number, videoH: number, frameW: number, frameH: number): VideoFit {
  if (!(videoW > 0 && videoH > 0 && frameW > 0 && frameH > 0)) return "fill";
  const v = videoW / videoH;
  const f = frameW / frameH;
  const cut = 1 - Math.min(v, f) / Math.max(v, f); // share of the video "fill" would cut off
  return cut > VIDEO_FILL_MAX_CUT ? "whole" : "fill";
}

/** The phone banner's shape as width / height (for the owner's notes). */
export function phoneRatio(shape: PhoneShape, first?: HeroSlide | null): number {
  if (shape === "square") return 1;
  if (shape === "whole" && first?.w && first?.h) return Number(wholeRatio(first.w, first.h));
  return 4 / 5;
}

/**
 * Notes for the owner after choosing a video: "tall" / "narrow" when it
 * won't fill the wide computer banner, "wide" when it won't fill the phone one.
 */
export function videoNotes(videoW: number, videoH: number, phone: number): ("tall" | "narrow" | "wide")[] {
  if (!(videoW > 0 && videoH > 0)) return [];
  const out: ("tall" | "narrow" | "wide")[] = [];
  if (videoFit(videoW, videoH, COMPUTER_HERO_RATIO, 1) === "whole") out.push(videoW < videoH ? "tall" : "narrow");
  if (videoW > videoH && videoFit(videoW, videoH, phone, 1) === "whole") out.push("wide");
  return out;
}
