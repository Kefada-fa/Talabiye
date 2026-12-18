import type { LinkBio } from "@/lib/storefront/link-bio";
import type { SizeGuide } from "@/lib/storefront/size-guide";
import type { PhotoFocus } from "@/components/photo/focused-photo";
import type { Lang, Localized, Translations } from "@/lib/i18n/owner-text";
import type { ThemeId } from "@/lib/storefront/themes";
import type { NewMode } from "@/lib/storefront/new-badge";
import type { ShopTypeId } from "@/lib/storefront/shopTypes";
import type { FilterDef } from "@/lib/storefront/filters";
import type { Hours } from "@/lib/storefront/hours";
import type { ThemeSettings } from "@/lib/storefront/theme-settings";
import type { AvailHours, DishBadge } from "@/lib/restaurant/menu";
import type { OrderType } from "@/lib/restaurant/order-type";
import type { ShopTva } from "@/lib/checkout/tva";

// Shapes of the public catalog data used by the storefront.
// Safe to import from both server and client code.
// Product-neutral: option types are named by the seller (Size, Flavor, Color…).

export type StoreShop = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  logoUrl: string | null;
  logoFocus: PhotoFocus; // the owner's "Adjust" of the logo (round frame)
  linkBio: LinkBio; // <shop>/links (null in the database = automatic buttons)
  whatsappNumber: string | null;
  deliveryOn: boolean;
  pickupOn: boolean; // off by default: delivery-only shops
  /** Whish payments (Step 11 A2), null = off: account name, number (+961…), note, minutes to pay. */
  /** itemsOnly = the delivery fee is paid in cash to the driver (Whish = the items). */
  whish: { name: string; number: string; note: string | null; minutes: number; itemsOnly: boolean } | null;
  deliveryMode: "fixed" | "governorate" | "areas"; // areas = the shop's own delivery areas
  areasWhatsappOn: boolean; // "Not in your area? Message us on WhatsApp" (areas mode)
  deliveryFixed: number;
  freeDeliveryOn: boolean;
  freeDeliveryAbove: number | null;
  deliveryNote: string | null;
  descriptionOn: boolean;
  policyOn: boolean;
  policyText: string | null;
  lowStockAt: number;
  heroText: string | null;
  tagline: string | null;
  pickupNote: string | null;
  acceptingOrders: boolean; // owner's open/closed switch (holidays)
  backInStockOn: boolean; // Step 14.4 "Tell me when it's back" (never for Restaurant mode)
  ordersPausedAt: string | null; // restaurant "Pause orders" (then acceptingOrders is false)
  closedMessage: string | null;
  minOrder: number | null; // subtotal before delivery
  maxPieces: number;
  shareImageUrl: string | null; // link preview picture
  instagram: string | null;
  facebook: string | null;
  // Step 10.1: checkout options + shop info
  giftWrapOn: boolean;
  giftWrapPrice: number; // 0 = free
  giftWrapLabel: Localized | null;
  giftMessageOn: boolean;
  dayChoiceOn: boolean;
  dayTodayUntil: number | null;
  dayMaxAhead: number;
  landmarkOn: boolean;
  whatsappFloatOn: boolean;
  lbpRate: number | null; // null = don't show LBP
  tva: ShopTva | null; // null = TVA off
  languages: Lang[];
  defaultLanguage: Lang;
  theme: ThemeId; // Step 10.2
  themeSettings: ThemeSettings; // palette / custom colours
  // Step 10.3: the shop page
  sections: unknown; // raw saved list (null = theme defaults) → readSections()
  aboutText: Localized | null;
  contactText: Localized | null;
  reviewsOn: boolean;
  mapsUrl: string | null; // "Get directions": Google Maps / Waze only
  shopType: ShopTypeId;
  filters: FilterDef[]; // shop page filters, in order (Settings → Filters)
  hours: Hours | null; // opening hours (Contact page)
  addressText: Localized | null;
  tiktok: string | null;
  xHandle: string | null;
  callNumber: string | null; // +961…; null = call the WhatsApp number
  aboutPhotoUrl: string | null;
  aboutPhotoFocus: PhotoFocus;
  /** "" on the shop's own subdomain, "/<slug>" on the main domain (build links with shopHref). */
  base: string;
  translations: Translations | null; // name / tagline / hero text… in other languages
};

export type StoreOptionValue = {
  id: string;
  value: string;
  swatch: string | null; // "#RRGGBB" colour dot (shade finder)
  photoIndex: number | null; // the gallery photo of this value (switches on choose)
};

/** "Size", "Flavor", "Color"… with its values in the seller's order. */
export type StoreOptionType = {
  id: string;
  name: string;
  position: 1 | 2;
  values: StoreOptionValue[];
};

/** One combination of option values (1 or 2), with its own stock / price. */
export type StoreVariant = {
  id: string;
  value1Id: string | null;
  value2Id: string | null;
  label: string; // "4Y" or "Red / M"
  stock: number | null; // null = not tracked (unlimited)
  priceOverride: number | null; // the option's own price wins
};

export type StoreProduct = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  salePrice: number | null; // null when there's no sale or it ended
  saleEndsAt: string | null; // ISO time (countdown in 10.3)
  photos: string[]; // full URLs, in order
  photoFocus: PhotoFocus[]; // same order: what shows on 4:5 cards (seller's "Adjust")
  code: string | null;
  brand: string | null;
  weight: string | null;
  expiryDate: string | null; // YYYY-MM-DD
  stock: number | null; // for products without options; null = unlimited
  optionTypes: StoreOptionType[]; // 0, 1 or 2
  variants: StoreVariant[];
  // Step 10.3 (all optional; empty ones never show)
  collection: string | null;
  categories: string[];
  createdAt: string;
  newMode: NewMode; // "New" badge: auto (20 days) / on / off
  isNew: boolean; // shows the New badge now
  translations: Translations | null;
  details: { label: Localized; value: Localized }[];
  inTheBox: Localized[];
  badge: { type: "new" | "bestseller" | "custom"; text: Localized | null } | null;
  related: { mode: "none" | "collection" | "picked"; ids: string[] };
  sizeGuide: SizeGuide | null; // the item's own (else its collection's: getCollectionGuides)
  video: StoreVideo | null;
  // Restaurant mode (10b): empty / defaults on other shops
  kind: "item" | "deal"; // a meal deal: steps in StoreMenu.deals
  sortOrder: number; // the Menu page order
  leaveOut: Localized[]; // free removals ("No onions")
  kitchenNoteOn: boolean;
  orderTypes: OrderType[]; // "Available for" (default all)
  tvaExempt: boolean;
  dishBadges: DishBadge[];
  spicy: number; // 0–3
  calories: number | null;
  serves: number | null;
  soldOutUntil: string | null; // "sold out today" (back at the next opening)
  avail: AvailHours; // e.g. breakfast 07:00–11:00
  goesWith: string[]; // "Goes well with" item ids
};

/** An item video: an uploaded file, or an Instagram / TikTok / YouTube link. */
export type StoreVideo = {
  kind: "upload" | "link";
  src: string; // file URL, or the original link
  poster: string | null; // null = the item's first photo
  position: number; // place in the gallery (0 = first)
};

/**
 * An approved review of ONE delivered / picked-up order, as the public may see
 * it (order_reviews_public — never the order or the customer). `name` null =
 * Anonymous; `liked` = the items the customer gave a thumbs up.
 */
export type StoreReview = {
  id: string;
  rating: number;
  name: string | null;
  text: string | null;
  createdAt: string;
  photos: string[];
  reply: string | null;
  liked: string[];
  /** Items rated 👍 OR 👎: the item's stars and its page's list use these. */
  rated: string[];
};

/** A governorate for the checkout dropdowns (fee = null → no delivery there). */
export type DeliveryArea = {
  governorate: string;
  districts: string[];
  fee: number | null;
};

/** Most of one item a customer can order (same limit as the database). */
/** Safety cap for one item when its stock isn't counted (the shop's
 *  "max pieces" setting is usually lower). */
export const MAX_QTY_PER_ITEM = 99;
/** Most pieces in one order (same limit as the database). */
export const MAX_PIECES_PER_ORDER = 20;
/** Most different lines in one cart (same limit as the database). */
export const MAX_CART_LINES = 30;
