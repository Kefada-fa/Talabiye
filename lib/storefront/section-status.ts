/**
 * Is a section complete enough to show? ONE shared rule set:
 *   - the Page sections editor shows it as a status chip ("Live",
 *     "Hidden", "Needs a photo"…);
 *   - the shop page (10.3) hides every section that isn't "live".
 * Pure data in, no database calls (safe for server and browser).
 */
import { themeShows, type ThemeId } from "./themes";
import type { AnySection, LinkTarget } from "./section-types";
import type { Localized } from "../i18n/owner-text";

/** What the rules need to know about the shop. */
export type StatusContext = {
  products: {
    id: string;
    salePrice: number | null;
    saleEndsAt: string | null;
    collection: string | null;
    isNew: boolean; // shows the New badge now (lib/storefront/new-badge.ts)
    onSale: boolean; // on sale now
    kind?: string; // "deal" = a meal deal (Restaurant mode)
  }[];
  reviewIds: Set<string>; // approved reviews of this shop
  swatchOptions: string[]; // option type names that have colour dots
  hasAbout: boolean; // Shop info → About text
  hasContact: boolean; // Contact text, WhatsApp, Instagram or Facebook
  deliversEverywhere: boolean; // delivery to all 9 governorates
  giftWrapOn: boolean;
  hasWelcome: boolean; // the old Shop profile "Welcome text" (fallback of the Welcome section)
  now: number; // ms — for sale end dates
};

export type Need =
  | "message" | "photo" | "items" | "newItems" | "collectionItems" | "pickedItems" | "text" | "chip"
  | "swatchOption" | "saleItem" | "special" | "step" | "badge" | "review" | "about" | "contact" | "link";

export type SectionStatus =
  | { state: "live" }
  | { state: "hidden" }
  | { state: "unused" } // the current theme doesn't use this type
  | { state: "needs"; need: Need };

const has = (v: Localized | null | undefined) => !!v && Object.values(v).some((x) => !!x && x.trim() !== "");
const targetOk = (t: LinkTarget) =>
  t.to === "none" || t.to === "page" || (t.to === "link" ? !!t.link : t.to === "product" ? !!t.product_id : t.to === "collection" ? !!t.collection : !!t.category);

/** What's missing for the section to show (null = complete). */
export function sectionNeed(s: AnySection, ctx: StatusContext): Need | null {
  const ids = new Set(ctx.products.map((p) => p.id));
  switch (s.type) {
    case "announcement":
      return s.content.texts.some(has) ? null : "message";
    case "highlights":
      // Owner circles with a photo, or an automatic circle that has items.
      return s.content.items.some((i) => i.photo) ||
        (s.content.auto_new && ctx.products.some((p) => p.isNew)) ||
        (s.content.auto_sale && ctx.products.some((p) => p.onSale))
        ? null
        : "photo";
    case "hero":
      return s.content.slides.some((x) => !!x.photo) ? null : "photo";
    case "category_tiles":
      return s.content.tiles.some((i) => i.photo && targetOk(i.target)) ? null : "photo";
    case "product_row": {
      const c = s.content;
      if (c.source === "picked") return c.product_ids.some((id) => ids.has(id)) ? null : "pickedItems";
      if (c.source === "collection") return c.collection && ctx.products.some((p) => p.collection === c.collection) ? null : "collectionItems";
      if (c.source === "new") return ctx.products.some((p) => p.isNew) ? null : "newItems";
      return ctx.products.length > 0 ? null : "items";
    }
    case "lookbook":
      return s.content.items.some((i) => i.photo) ? null : "photo";
    case "promo_banner":
      return has(s.content.text) ? null : "text";
    case "occasions":
      return s.content.chips.some((c) => has(c.label) && targetOk(c.target)) ? null : "chip";
    case "shade_finder":
      return s.content.option_name && ctx.swatchOptions.includes(s.content.option_name) ? null : "swatchOption";
    case "flash_deal": {
      const p = ctx.products.find((x) => x.id === s.content.product_id);
      const ends = p?.saleEndsAt ? Date.parse(p.saleEndsAt) : NaN;
      return p && p.salePrice !== null && ends > ctx.now ? null : "saleItem";
    }
    case "steps":
      return s.content.steps.some(has) ? null : "step";
    case "trust_badges": {
      const real = s.content.badges.filter(
        (b) => (b !== "all_governorates" || ctx.deliversEverywhere) && (b !== "gift_wrap" || ctx.giftWrapOn),
      );
      return real.length > 0 || s.content.custom.some(has) ? null : "badge";
    }
    case "review_highlight":
      return (s.content.all ? ctx.reviewIds.size > 0 : s.content.review_ids.some((id) => ctx.reviewIds.has(id))) ? null : "review";
    case "about":
      return ctx.hasAbout ? null : "about";
    case "contact":
      return ctx.hasContact ? null : "contact";
    case "footer_links":
      return s.content.links.some((l) => has(l.label) && l.target.to !== "none" && targetOk(l.target)) ? null : "link";
    case "welcome":
      return has(s.content.text) || ctx.hasWelcome ? null : "text";
    case "all_items":
      return null; // always on the page
    case "specials":
      return ctx.products.some((p) => p.onSale || p.kind === "deal") ? null : "special";
  }
}

/** The chip in the editor. The shop page shows a section only when "live". */
export function sectionStatus(s: AnySection, theme: ThemeId, ctx: StatusContext): SectionStatus {
  if (!themeShows(theme, s.type)) return { state: "unused" };
  if (!s.visible && s.type !== "all_items") return { state: "hidden" };
  const need = sectionNeed(s, ctx);
  return need ? { state: "needs", need } : { state: "live" };
}
