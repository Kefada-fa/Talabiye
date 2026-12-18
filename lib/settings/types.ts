import type { LinkBio } from "@/lib/storefront/link-bio";
import type { SizeGuide } from "@/lib/storefront/size-guide";
import type { Focus } from "@/lib/storefront/section-types";
// Shape of everything the Settings page shows. Safe for client code.
import type { Lang, Localized } from "@/lib/i18n/owner-text";
import type { ThemeId } from "@/lib/storefront/themes";
import type { ThemeSettings } from "@/lib/storefront/theme-settings";
import type { ShopTypeId } from "@/lib/storefront/shopTypes";
import type { FilterDef } from "@/lib/storefront/filters";
import type { Hours } from "@/lib/storefront/hours";

export type CatalogLabel = {
  id: string;
  kind: "collection" | "category";
  name: string;
  position: number;
  products: number; // how many products use it
  sizeGuide: SizeGuide | null; // collections only (Settings → Lists)
  photoPath: string | null; // categories: small round cover photo (Menu cards)
};

export type OptionPreset = { name: string; values: string[] };

export type ShopSettings = {
  shopId: string;
  slug: string;
  // profile
  name: string;
  tagline: string | null;
  heroText: string | null;
  whatsapp: string | null;
  instagram: string | null;
  facebook: string | null;
  theme: ThemeId;
  themeSettings: ThemeSettings;
  sections: unknown; // raw saved list (null = theme defaults); read with readSections()
  mapsUrl: string | null; // "Get directions" link (Google Maps / Waze)
  shopType: ShopTypeId;
  filters: FilterDef[]; // shop page filters, in order
  hours: Hours | null; // opening hours (Contact page)
  addressText: Localized | null;
  tiktok: string | null;
  xHandle: string | null;
  callNumber: string | null; // +961…, landline allowed
  aboutPhotoUrl: string | null;
  aboutPhotoFocus: Focus; // "Adjust" of the About photo
  logoPath: string | null;
  logoUrl: string | null;
  logoFocus: Focus; // "Adjust" of the logo (round)
  linkBio: LinkBio; // Settings → Shop info → Link in bio
  // link preview
  description: string | null;
  shareImagePath: string | null;
  shareImageUrl: string | null;
  // taking orders
  acceptingOrders: boolean;
  closedMessage: string | null;
  minOrder: number | null;
  maxPieces: number;
  /** Step 12: days after delivery / pickup an order can still be exchanged (null = no limit). */
  exchangeDays: number | null;
  /** Step 14.4 "Tell me when it's back" (never shown for Restaurant mode). */
  backInStockOn: boolean;
  /** Step 13: the invoice's "Return & exchange policy" box ({en, ar, fr}; null = built from the exchange days). */
  invoicePolicy: Localized | null;
  /** Step 13: item codes under the item names on the invoice. */
  invoiceShowCodes: boolean;
  /** Restaurant mode on: the 80 mm receipt is the invoice (no A4, no policy box). */
  restaurantOn: boolean;
  // delivery + pickup
  deliveryOn: boolean;
  /** Every price list of the shop (Step 11: the company's fee IS the customer's delivery fee). */
  priceLists: PriceListRow[];
  /** The Main company: its list is what customers see (company / both). */
  mainCompanyId: string | null;
  /** The OWN drivers' price list (mode, fees, areas, free delivery) — the companies' are in priceLists. */
  deliveryMode: "fixed" | "governorate" | "areas";
  areas: DeliveryAreaRow[]; // the own list's areas (all, hidden too)
  areasWhatsappOn: boolean;
  deliveryFixed: number;
  governorates: string[];
  fees: Record<string, number | null>;
  freeOn: boolean;
  freeAbove: number | null;
  deliveryNote: string | null;
  pickupOn: boolean;
  /** Who brings delivery orders: a delivery company, the shop's own drivers, or both (Step 11). */
  deliveryBy: "company" | "own" | "both";
  pickupNote: string | null;
  // product page, policy, reviews
  descriptionOn: boolean;
  lowStockAt: number;
  policyOn: boolean;
  policyText: string | null;
  reviewsOn: boolean;
  reviewsNeedApproval: boolean;
  // private (members only)
  invoicePrefix: string;
  depositOn: boolean;
  depositType: "fixed" | "delivery_fee";
  depositAmount: number | null;
  depositInstructions: string | null;
  templates: Record<import("./validate").TemplateKey, string | null>;
  /** Whish payments (Step 11 A2): shown to customers at checkout + after ordering. */
  whishOn: boolean;
  whishName: string | null;
  whishNumber: string | null;
  whishNote: string | null;
  whishMinutes: number;
  whishItemsOnly: boolean;
  emailEnabled: boolean;
  orderEmails: string[];
  // gifts & checkout (Step 10.1)
  tvaOn: boolean;
  tvaRate: number;
  tvaIncluded: boolean;
  tvaOnDelivery: boolean;
  tvaNumber: string | null;
  giftWrapOn: boolean;
  giftWrapPrice: number;
  giftWrapLabel: Localized | null;
  giftMessageOn: boolean;
  dayChoiceOn: boolean;
  dayTodayUntil: number | null; // hour (Beirut); null = never same day
  dayMaxAhead: number;
  landmarkOn: boolean;
  // shop info (Step 10.1)
  aboutText: Localized | null;
  contactText: Localized | null;
  whatsappFloatOn: boolean;
  lbpOn: boolean;
  lbpRate: number | null;
  languages: Lang[];
  defaultLanguage: Lang;
  // lists
  labels: CatalogLabel[];
  presets: OptionPreset[];
};

/** What every save action returns. */
export type SaveResult = { ok: true; message?: string } | { ok: false; error?: string; fieldErrors?: Record<string, string> };

/** One of the shop's own delivery areas (Settings → Delivery → My own areas). */
/** One delivery price list (a company's, or the own drivers' when companyId is null). */
export type PriceListRow = {
  id: string;
  companyId: string | null;
  customized: boolean;
  mode: "fixed" | "governorate" | "areas";
  fixedFee: number;
  fees: Record<string, number | null>;
  freeOn: boolean;
  freeAbove: number | null;
  returnFee: number | null;
  areas: DeliveryAreaRow[];
};

export type DeliveryAreaRow = {
  id: string;
  name: import("@/lib/i18n/owner-text").Localized;
  fee: number;
  minOrder: number | null;
  freeOver: number | null;
  extraMinutes: number;
  visible: boolean;
};
