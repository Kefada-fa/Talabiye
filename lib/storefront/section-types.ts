/**
 * Shop page sections: the 19 types, what each one holds, limits, defaults
 * and checks. Used by the Shop page editor (browser) AND the save action
 * (server); the database checks again (private.sections_problem: known
 * types, max 30, plain text, safe links, own photos/videos, real reviews).
 *
 * Owner texts are stored per language: { en, ar, fr } (Localized). The
 * forms edit English only for now (withText keeps the others).
 *
 * Content key names matter to the database check:
 *   …link → safe link · …photo → own "shop-assets/<shop>/section-…"
 *   …video → own "shop-media/<shop>/hero/…" · review_id → approved review
 */
import { fill, t } from "../i18n";
import type { Localized } from "../i18n/owner-text";
import { hasHtmlTag, isSafeLink } from "./safety";

export const SECTION_TYPES = [
  "announcement", "highlights", "hero", "category_tiles", "product_row", "lookbook", "promo_banner",
  "occasions", "shade_finder", "flash_deal", "steps", "trust_badges", "review_highlight", "about",
  "contact", "footer_links", "welcome", "all_items", "specials",
] as const;
export type SectionType = (typeof SECTION_TYPES)[number];
export const isSectionType = (x: unknown): x is SectionType =>
  typeof x === "string" && (SECTION_TYPES as readonly string[]).includes(x);

export const MAX_SECTIONS = 30;

/** Pages of the shop a link can open ("Choose a page"). */
export const SHOP_PAGES = ["home", "items", "all", "new", "sale", "about", "contact", "policy"] as const;
export type ShopPage = (typeof SHOP_PAGES)[number];

/**
 * Where a tile / button / circle / footer link leads. The CHOICE is saved
 * (a page, a collection name, an item id), not a ready-made address, so
 * links keep working on the shop's own address and after renames
 * (rename_catalog_label updates collection / category names).
 * "link" = a custom https:// link (old saved "/…" paths still work).
 */
export type LinkTarget = {
  to: "none" | "page" | "collection" | "category" | "product" | "link";
  page?: ShopPage;
  collection?: string;
  category?: string;
  product_id?: string;
  link?: string;
};

export const TRUST_BADGES = ["cod", "all_governorates", "exchange", "warranty", "original", "gift_wrap"] as const;
export type TrustBadge = (typeof TRUST_BADGES)[number];

type L = Localized | null;

export type SectionContent = {
  announcement: { texts: L[]; speed: "slow" | "normal" | "fast" };
  highlights: {
    items: { title: L; photo: string | null; photo_focus: Focus; target: LinkTarget }[];
    auto_new: boolean; // automatic "New in" circle (items with the New badge)
    auto_sale: boolean; // automatic "Sale" circle (items on sale)
    new_photo: string | null; // its cover (null = newest item's photo)
    new_photo_focus: Focus;
    sale_photo: string | null;
    sale_photo_focus: Focus;
  };
  /** video_slide: where the video plays in the slideshow (1 = first); photo 1 is its cover while it loads. */
  hero: { slides: HeroSlide[]; video: string | null; video_slide: number; label: L; headline: L; button: L; target: LinkTarget; phone_shape: PhoneShape };
  category_tiles: { title: L; tiles: { label: L; photo: string | null; photo_focus: Focus; target: LinkTarget }[] };
  product_row: {
    title: L;
    source: "new" | "bestsellers" | "collection" | "picked";
    collection: string | null;
    product_ids: string[];
    count: number;
    layout: "grid" | "scroll";
    autoplay: boolean; // swipe rows only: slow auto-scroll (default on)
  };
  lookbook: { title: L; items: { title: L; photo: string | null; photo_focus: Focus; target: LinkTarget }[] };
  promo_banner: { text: L; button: L; photo: string | null; photo_focus: Focus; target: LinkTarget };
  occasions: { title: L; chips: { label: L; target: LinkTarget }[] };
  shade_finder: { title: L; option_name: string | null };
  flash_deal: { title: L; product_id: string | null };
  steps: { title: L; steps: L[] };
  trust_badges: { badges: TrustBadge[]; custom: L[] };
  /** Several reviews (all = every shown review, also future ones); older pages had one review_id. */
  review_highlight: { title: L; review_ids: string[]; all: boolean }; // title optional: blank = no heading
  about: { title: L };
  contact: { title: L };
  footer_links: { links: { label: L; target: LinkTarget }[] };
  /** The shop's welcome words (empty = the old Shop profile "Welcome text"). */
  welcome: { text: L };
  /** The shop's item list (search, filters, sort, Load more). Always on the page. */
  all_items: { title: L; per_load: PerLoad };
  /** Menu theme + Restaurant mode: items on sale + meal deals (max 10), above the menu. */
  specials: { title: L };
};

/** What part of a photo shows in its frame (0–100 % across / down, zoom
 *  1–3) — the same "Adjust" as product photos. The file is never cut. */
export type Focus = { x: number; y: number; zoom: number };
export const NO_FOCUS: Focus = { x: 50, y: 50, zoom: 1 };

/** Hero slides: up to 5 photos (+ one video, which uses the first photo as its cover). */
export type HeroSlide = { photo: string | null; photo_focus: Focus; w: number | null; h: number | null };
/** How the hero is shaped on phones: tall 4:5, square, or the photo's own shape. */
export const PHONE_SHAPES = ["tall", "square", "whole"] as const;
export type PhoneShape = (typeof PHONE_SHAPES)[number];

export const PER_LOAD = [12, 24, 48] as const;
export type PerLoad = (typeof PER_LOAD)[number];

/** One of each, always in the list: can't be removed or duplicated
 *  ("All items" can't be hidden either). Added if missing. */
export const SINGLE_TYPES: readonly SectionType[] = ["welcome", "all_items"];
export const isSingle = (type: SectionType) => SINGLE_TYPES.includes(type);
export const canHide = (type: SectionType) => type !== "all_items";

export type Section<T extends SectionType = SectionType> = {
  id: string;
  type: T;
  visible: boolean;
  content: SectionContent[T];
};
export type AnySection = { [K in SectionType]: Section<K> }[SectionType];

/** Limits (characters / counts) — shown in the forms and checked on save. */
export const LIMITS = {
  title: 60,
  announcement: 80,
  announcements: 4,
  highlightTitle: 24,
  highlights: 12,
  heroLabel: 40,
  heroHeadline: 60,
  heroSlides: 5,
  button: 30,
  tileLabel: 30,
  tiles: 6,
  rowProducts: 12,
  lookbookTitle: 40,
  lookbook: 8,
  promo: 120,
  welcome: 300,
  chip: 24,
  chips: 10,
  optionName: 40,
  step: 80,
  steps: 3,
  badgeText: 40,
  customBadges: 3,
  footerLabel: 30,
  footerLinks: 8,
  collection: 60,
  reviews: 30,
} as const;

const NONE: LinkTarget = { to: "none" };

/** Empty content of a new section (nothing invented: the page hides a
 *  section until it has what it needs). */
export function emptyContent<T extends SectionType>(type: T): SectionContent[T] {
  const c: { [K in SectionType]: SectionContent[K] } = {
    announcement: { texts: [], speed: "normal" },
    highlights: { items: [], auto_new: true, auto_sale: true, new_photo: null, new_photo_focus: NO_FOCUS, sale_photo: null, sale_photo_focus: NO_FOCUS },
    hero: { slides: [], video: null, video_slide: 1, label: null, headline: null, button: null, target: NONE, phone_shape: "tall" },
    category_tiles: { title: null, tiles: [] },
    product_row: { title: null, source: "new", collection: null, product_ids: [], count: 8, layout: "scroll", autoplay: true },
    lookbook: { title: null, items: [] },
    promo_banner: { text: null, button: null, photo: null, photo_focus: NO_FOCUS, target: NONE },
    occasions: { title: null, chips: [] },
    shade_finder: { title: null, option_name: null },
    flash_deal: { title: null, product_id: null },
    steps: { title: null, steps: [null, null, null] },
    // Every order is cash on delivery: always true.
    trust_badges: { badges: ["cod"], custom: [] },
    review_highlight: { title: null, review_ids: [], all: false },
    about: { title: null },
    contact: { title: null },
    footer_links: { links: [] },
    welcome: { text: null },
    all_items: { title: null, per_load: 24 },
    specials: { title: null },
  };
  return structuredClone(c[type]);
}

/** A short random section id ("s-1a2b3c4d"). */
export function newSectionId(random: () => string): string {
  return `s-${random().replace(/-/g, "").slice(0, 8).toLowerCase()}`;
}

export function newSection<T extends SectionType>(type: T, random: () => string): Section<T> {
  return { id: newSectionId(random), type, visible: true, content: emptyContent(type) };
}

/** The theme's default page (ids are stable so React keys don't jump). */
export function defaultSections(types: readonly SectionType[]): AnySection[] {
  return withSingles(types.map((type, i) => ({ id: `d-${i}-${type.replace(/_/g, "-")}`.slice(0, 40), type, visible: true, content: emptyContent(type) }) as AnySection));
}

/**
 * "Reset to theme default": the theme's order and visibility, keeping the
 * content the owner already typed (first section of each type).
 */
export function resetSections(current: AnySection[], types: readonly SectionType[]): AnySection[] {
  const used = new Set<string>();
  return defaultSections(types).map((d) => {
    const old = current.find((s) => s.type === d.type && !used.has(s.id));
    if (!old) return d;
    used.add(old.id);
    return { ...old, visible: true } as AnySection;
  });
}

// --------------------------------------------------------------- reading
// Turns whatever is saved (or sent) into the exact shape (unknown keys
// dropped, wrong types → empty). Checks come after.
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x.trim() : null);
const loc = (x: unknown): L => {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const out: Localized = {};
  for (const k of ["en", "ar", "fr"] as const) {
    const v = str(o[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
};
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const readFocus = (x: unknown): Focus => {
  const o = obj(x);
  return { x: clamp(num(o.x, 50), 0, 100), y: clamp(num(o.y, 50), 0, 100), zoom: clamp(num(o.zoom, 1), 1, 3) };
};
const size = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x > 0 && x <= 20000 ? x : null);
const oneOf = <T extends string>(x: unknown, list: readonly T[], fallback: T): T =>
  typeof x === "string" && (list as readonly string[]).includes(x) ? (x as T) : fallback;

/** A typed address → the matching page when it's one of the shop's own
 *  pages ("/about" → About), else a custom link. */
export function linkTarget(link: string): LinkTarget {
  const own: Record<string, ShopPage> = { "/": "home", "/about": "about", "/contact": "contact", "/policy": "policy", "/items": "all" };
  const page = own[link.length > 1 && link.endsWith("/") ? link.slice(0, -1) : link];
  return page ? { to: "page", page } : { to: "link", link };
}

export function target(x: unknown): LinkTarget {
  const o = obj(x);
  const to = oneOf(o.to, ["none", "page", "collection", "category", "product", "link"] as const, "none");
  if (to === "page") return { to, page: oneOf(o.page, SHOP_PAGES, "home") };
  if (to === "collection") return { to, collection: str(o.collection) ?? "" };
  if (to === "category") return { to, category: str(o.category) ?? "" };
  if (to === "product") return { to, product_id: str(o.product_id) ?? "" };
  if (to === "link") return linkTarget(str(o.link) ?? "");
  return NONE;
}

export function normalizeContent<T extends SectionType>(type: T, raw: unknown): SectionContent[T] {
  const o = obj(raw);
  const r: { [K in SectionType]: () => SectionContent[K] } = {
    announcement: () => ({ texts: arr(o.texts).map(loc), speed: oneOf(o.speed, ["slow", "normal", "fast"] as const, "normal") }),
    highlights: () => ({
      items: arr(o.items).map((i) => ({ title: loc(obj(i).title), photo: str(obj(i).photo), photo_focus: readFocus(obj(i).photo_focus), target: target(obj(i).target) })),
      auto_new: o.auto_new !== false,
      auto_sale: o.auto_sale !== false,
      new_photo: str(o.new_photo),
      new_photo_focus: readFocus(o.new_photo_focus),
      sale_photo: str(o.sale_photo),
      sale_photo_focus: readFocus(o.sale_photo_focus),
    }),
    hero: () => {
      // Older heroes had ONE "photo": it becomes slide 1.
      const slides = arr(o.slides).map((x) => {
        const s = obj(x);
        return { photo: str(s.photo), photo_focus: readFocus(s.photo_focus), w: size(s.w), h: size(s.h) };
      });
      if (slides.length === 0 && str(o.photo)) slides.push({ photo: str(o.photo), photo_focus: readFocus(o.photo_focus), w: null, h: null });
      const videoSlide = typeof o.video_slide === "number" && Number.isInteger(o.video_slide) ? Math.min(LIMITS.heroSlides + 1, Math.max(1, o.video_slide)) : 1;
      return { slides, video: str(o.video), video_slide: videoSlide, label: loc(o.label), headline: loc(o.headline), button: loc(o.button), target: target(o.target), phone_shape: oneOf(o.phone_shape, PHONE_SHAPES, "tall") };
    },
    category_tiles: () => ({ title: loc(o.title), tiles: arr(o.tiles).map((i) => ({ label: loc(obj(i).label), photo: str(obj(i).photo), photo_focus: readFocus(obj(i).photo_focus), target: target(obj(i).target) })) }),
    product_row: () => ({
      title: loc(o.title),
      source: oneOf(o.source, ["new", "bestsellers", "collection", "picked"] as const, "new"),
      collection: str(o.collection),
      product_ids: arr(o.product_ids).filter((x): x is string => typeof x === "string"),
      count: typeof o.count === "number" && Number.isFinite(o.count) ? Math.round(o.count) : 8,
      layout: oneOf(o.layout, ["grid", "scroll"] as const, "scroll"),
      autoplay: o.autoplay !== false,
    }),
    lookbook: () => ({ title: loc(o.title), items: arr(o.items).map((i) => ({ title: loc(obj(i).title), photo: str(obj(i).photo), photo_focus: readFocus(obj(i).photo_focus), target: target(obj(i).target) })) }),
    promo_banner: () => ({ text: loc(o.text), button: loc(o.button), photo: str(o.photo), photo_focus: readFocus(o.photo_focus), target: target(o.target) }),
    occasions: () => ({ title: loc(o.title), chips: arr(o.chips).map((i) => ({ label: loc(obj(i).label), target: target(obj(i).target) })) }),
    shade_finder: () => ({ title: loc(o.title), option_name: str(o.option_name) }),
    flash_deal: () => ({ title: loc(o.title), product_id: str(o.product_id) }),
    steps: () => {
      const s = arr(o.steps).map(loc).slice(0, LIMITS.steps);
      while (s.length < LIMITS.steps) s.push(null);
      return { title: loc(o.title), steps: s };
    },
    trust_badges: () => ({
      badges: [...new Set(arr(o.badges).filter((b): b is TrustBadge => (TRUST_BADGES as readonly unknown[]).includes(b)))],
      custom: arr(o.custom).map(loc),
    }),
    review_highlight: () => {
      const ids = arr(o.review_ids).filter((x): x is string => typeof x === "string");
      const old = str(o.review_id);
      const list = ids.length > 0 ? ids : old ? [old] : [];
      // An older page with one picked review keeps exactly that one.
      return { title: loc(o.title), review_ids: [...new Set(list)].slice(0, LIMITS.reviews), all: o.all === true };
    },
    about: () => ({ title: loc(o.title) }),
    contact: () => ({ title: loc(o.title) }),
    // Older footer links were a typed address ("link"): kept as a custom link.
    footer_links: () => ({
      links: arr(o.links).map((i) => {
        const x = obj(i);
        return { label: loc(x.label), target: x.target ? target(x.target) : str(x.link) ? linkTarget(str(x.link)!) : NONE };
      }),
    }),
    welcome: () => ({ text: loc(o.text) }),
    all_items: () => ({ title: loc(o.title), per_load: (PER_LOAD as readonly unknown[]).includes(o.per_load) ? (o.per_load as PerLoad) : 24 }),
    specials: () => ({ title: loc(o.title) }),
  };
  return r[type]();
}

/** Saved sections (or null = theme defaults) → clean list. Broken entries are skipped. */
export function readSections(raw: unknown, themeDefaults: readonly SectionType[]): AnySection[] {
  if (!Array.isArray(raw)) return defaultSections(themeDefaults);
  const out: AnySection[] = [];
  const ids = new Set<string>();
  for (const x of raw.slice(0, MAX_SECTIONS)) {
    const o = obj(x);
    if (!isSectionType(o.type) || typeof o.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(o.id) || ids.has(o.id)) continue;
    ids.add(o.id);
    out.push({ id: o.id, type: o.type, visible: o.visible !== false, content: normalizeContent(o.type, o.content) } as AnySection);
  }
  return withSingles(out);
}

/**
 * Exactly one "Welcome text" and one "All items" (extra copies dropped).
 * Missing ones are added where the page had them before 10.5: Welcome text
 * after the hero (else first), All items after the page sections. "All
 * items" is always visible. Then the footer pieces go last.
 */
export function withSingles(list: AnySection[]): AnySection[] {
  const seen = new Set<SectionType>();
  const out = list
    .filter((s) => {
      if (!isSingle(s.type)) return true;
      if (seen.has(s.type)) return false;
      seen.add(s.type);
      return true;
    })
    .map((s) => (s.type === "all_items" && !s.visible ? ({ ...s, visible: true } as AnySection) : s));
  if (!seen.has("welcome")) {
    const hero = out.findIndex((s) => s.type === "hero");
    out.splice(hero + 1, 0, { id: "d-welcome", type: "welcome", visible: true, content: emptyContent("welcome") });
  }
  if (!seen.has("all_items")) out.push({ id: "d-all-items", type: "all_items", visible: true, content: emptyContent("all_items") });
  return pinFooter(out);
}

/**
 * About, Contact and Footer links are FOOTER-ONLY: never drawn in the page
 * itself. About / Contact are their own pages, linked from the footer; the
 * footer shows the Footer links. In the editor they stay at the end.
 */
export const FOOTER_ONLY: readonly SectionType[] = ["about", "contact", "footer_links"];
export const isFooterOnly = (type: SectionType) => FOOTER_ONLY.includes(type);

/** Page sections first, then About, Contact, and the footer LAST. */
export function pinFooter(list: AnySection[]): AnySection[] {
  const rank = (s: AnySection) => (s.type === "footer_links" ? 3 : s.type === "contact" ? 2 : s.type === "about" ? 1 : 0);
  return list
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .map((x) => x.s);
}

// --------------------------------------------------------------- checks
export type SectionError = { sectionId: string; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const e = () => t.backoffice.shopPage.errors;

/** Checks ONE text in every language: length + no HTML. */
function checkText(v: L, max: number, label: string, out: string[]) {
  if (!v) return;
  for (const text of Object.values(v)) {
    if (!text) continue;
    if (text.length > max) out.push(fill(e().tooLong, { field: label, max }));
    if (hasHtmlTag(text)) out.push(fill(e().html, { field: label }));
  }
}

function checkTarget(x: LinkTarget, label: string, out: string[]) {
  if (x.to === "page" && !(SHOP_PAGES as readonly string[]).includes(x.page ?? "")) out.push(fill(e().linkMissing, { field: label }));
  if (x.to === "link" && x.link && !isSafeLink(x.link)) out.push(fill(e().link, { field: label }));
  if (x.to === "link" && !x.link) out.push(fill(e().linkMissing, { field: label }));
  if (x.to === "product" && x.product_id && !UUID.test(x.product_id)) out.push(fill(e().product, { field: label }));
  if (x.to === "collection" && (x.collection ?? "").length > LIMITS.collection) out.push(fill(e().tooLong, { field: label, max: LIMITS.collection }));
  if (x.to === "category" && (x.category ?? "").length > LIMITS.collection) out.push(fill(e().tooLong, { field: label, max: LIMITS.collection }));
}

function checkPhoto(path: string | null, out: string[]) {
  if (path && !/^[0-9a-f-]{36}\/section-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$/.test(path)) out.push(e().photo);
}

const f = () => t.backoffice.shopPage.fields;

/** Problems with one section (empty = fine). Product ids are checked
 *  against the shop on the server (productIds). */
export function checkSection(s: AnySection, productIds?: Set<string>): string[] {
  const out: string[] = [];
  const many = (n: number, max: number) => {
    if (n > max) out.push(fill(e().tooMany, { max }));
  };
  const ownProduct = (id: string | null | undefined) => {
    if (!id) return;
    if (!UUID.test(id) || (productIds && !productIds.has(id))) out.push(e().notYourProduct);
  };
  switch (s.type) {
    case "announcement":
      many(s.content.texts.length, LIMITS.announcements);
      s.content.texts.forEach((x) => checkText(x, LIMITS.announcement, f().announcement, out));
      break;
    case "highlights":
      many(s.content.items.length, LIMITS.highlights);
      s.content.items.forEach((i) => {
        checkText(i.title, LIMITS.highlightTitle, f().circleTitle, out);
        checkPhoto(i.photo, out);
        checkTarget(i.target, f().opens, out);
        if (i.target.to === "product") ownProduct(i.target.product_id);
      });
      checkPhoto(s.content.new_photo, out);
      checkPhoto(s.content.sale_photo, out);
      break;
    case "hero":
      checkText(s.content.label, LIMITS.heroLabel, f().label, out);
      checkText(s.content.headline, LIMITS.heroHeadline, f().headline, out);
      checkText(s.content.button, LIMITS.button, f().button, out);
      many(s.content.slides.length, LIMITS.heroSlides);
      s.content.slides.forEach((x) => checkPhoto(x.photo, out));
      if (s.content.video && !/^[0-9a-f-]{36}\/hero\/[A-Za-z0-9-]{1,64}\.(mp4|webm)$/.test(s.content.video)) out.push(e().video);
      if (s.content.video && !s.content.slides[0]?.photo) out.push(e().videoNeedsPhoto);
      checkTarget(s.content.target, f().buttonOpens, out);
      if (s.content.target.to === "product") ownProduct(s.content.target.product_id);
      break;
    case "category_tiles":
      checkText(s.content.title, LIMITS.title, f().title, out);
      many(s.content.tiles.length, LIMITS.tiles);
      s.content.tiles.forEach((i) => {
        checkText(i.label, LIMITS.tileLabel, f().tileLabel, out);
        checkPhoto(i.photo, out);
        checkTarget(i.target, f().opens, out);
        if (i.target.to === "product") ownProduct(i.target.product_id);
      });
      break;
    case "product_row":
      checkText(s.content.title, LIMITS.title, f().title, out);
      if (s.content.count < 2 || s.content.count > LIMITS.rowProducts) out.push(fill(e().count, { min: 2, max: LIMITS.rowProducts }));
      many(s.content.product_ids.length, LIMITS.rowProducts);
      s.content.product_ids.forEach(ownProduct);
      if ((s.content.collection ?? "").length > LIMITS.collection) out.push(fill(e().tooLong, { field: f().collection, max: LIMITS.collection }));
      break;
    case "lookbook":
      checkText(s.content.title, LIMITS.title, f().title, out);
      many(s.content.items.length, LIMITS.lookbook);
      s.content.items.forEach((i) => {
        checkText(i.title, LIMITS.lookbookTitle, f().photoTitle, out);
        checkPhoto(i.photo, out);
        checkTarget(i.target, f().opens, out);
        if (i.target.to === "product") ownProduct(i.target.product_id);
      });
      break;
    case "promo_banner":
      checkText(s.content.text, LIMITS.promo, f().promoText, out);
      checkText(s.content.button, LIMITS.button, f().button, out);
      checkPhoto(s.content.photo, out);
      checkTarget(s.content.target, f().buttonOpens, out);
      if (s.content.target.to === "product") ownProduct(s.content.target.product_id);
      break;
    case "occasions":
      checkText(s.content.title, LIMITS.title, f().title, out);
      many(s.content.chips.length, LIMITS.chips);
      s.content.chips.forEach((i) => {
        checkText(i.label, LIMITS.chip, f().chip, out);
        checkTarget(i.target, f().opens, out);
        if (i.target.to === "product") ownProduct(i.target.product_id);
      });
      break;
    case "shade_finder":
      checkText(s.content.title, LIMITS.title, f().title, out);
      if ((s.content.option_name ?? "").length > LIMITS.optionName) out.push(fill(e().tooLong, { field: f().optionType, max: LIMITS.optionName }));
      break;
    case "flash_deal":
      checkText(s.content.title, LIMITS.title, f().title, out);
      ownProduct(s.content.product_id);
      break;
    case "steps":
      checkText(s.content.title, LIMITS.title, f().title, out);
      many(s.content.steps.length, LIMITS.steps);
      s.content.steps.forEach((x) => checkText(x, LIMITS.step, f().step, out));
      break;
    case "trust_badges":
      many(s.content.custom.length, LIMITS.customBadges);
      s.content.custom.forEach((x) => checkText(x, LIMITS.badgeText, f().ownBadge, out));
      break;
    case "review_highlight":
      checkText(s.content.title, LIMITS.title, f().title, out);
      if (s.content.review_ids.length > LIMITS.reviews || s.content.review_ids.some((x) => !UUID.test(x))) out.push(e().review);
      break;
    case "about":
    case "contact":
    case "specials":
      checkText(s.content.title, LIMITS.title, f().title, out);
      break;
    case "welcome":
      checkText(s.content.text, LIMITS.welcome, f().welcomeText, out);
      break;
    case "all_items":
      checkText(s.content.title, LIMITS.title, f().title, out);
      if (!(PER_LOAD as readonly number[]).includes(s.content.per_load)) out.push(e().perLoad);
      break;
    case "footer_links":
      many(s.content.links.length, LIMITS.footerLinks);
      s.content.links.forEach((l) => {
        checkText(l.label, LIMITS.footerLabel, f().linkLabel, out);
        if (l.target.to === "none") out.push(fill(e().linkMissing, { field: f().footerLink }));
        checkTarget(l.target, f().footerLink, out);
        if (l.target.to === "product") ownProduct(l.target.product_id);
      });
      break;
  }
  return [...new Set(out)];
}

export function checkSections(list: AnySection[], productIds?: Set<string>): SectionError[] {
  const errors: SectionError[] = [];
  if (list.length > MAX_SECTIONS) errors.push({ sectionId: "", message: fill(e().tooManySections, { max: MAX_SECTIONS }) });
  const ids = new Set<string>();
  for (const s of list) {
    if (ids.has(s.id)) errors.push({ sectionId: s.id, message: e().duplicate });
    ids.add(s.id);
    for (const message of checkSection(s, productIds)) errors.push({ sectionId: s.id, message });
  }
  return errors;
}

/** Product ids a list of sections points to (to check they're the shop's). */
export function productIdsUsed(list: AnySection[]): string[] {
  const ids: string[] = [];
  const fromTarget = (x: LinkTarget) => x.to === "product" && x.product_id && ids.push(x.product_id);
  for (const s of list) {
    if (s.type === "product_row") ids.push(...s.content.product_ids);
    if (s.type === "flash_deal" && s.content.product_id) ids.push(s.content.product_id);
    if (s.type === "hero" || s.type === "promo_banner") fromTarget(s.content.target);
    if (s.type === "highlights" || s.type === "lookbook") s.content.items.forEach((i) => fromTarget(i.target));
    if (s.type === "category_tiles") s.content.tiles.forEach((i) => fromTarget(i.target));
    if (s.type === "occasions") s.content.chips.forEach((i) => fromTarget(i.target));
    if (s.type === "footer_links") s.content.links.forEach((i) => fromTarget(i.target));
  }
  return [...new Set(ids)];
}
