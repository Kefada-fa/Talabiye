import "server-only";
import { cache } from "react";
import { itemsOnlyActive } from "@/lib/orders/whish-split";
import { parseDeliveryPrices, type DeliveryPrices } from "@/lib/delivery/price-lists";
import { headers } from "next/headers";
import { SHOP_HEADER } from "./shop-url";
import { createPublicClient } from "@/lib/supabase/public";
import { ownerText } from "@/lib/i18n/owner-text";
import type { ShopArea } from "./areas";
import { DEFAULT_FOCUS } from "@/components/photo/focused-photo";
import { isLang, type Localized, type Translations } from "@/lib/i18n/owner-text";
import { DEFAULT_THEME, isThemeId } from "./themes";
import { parseThemeSettings } from "./theme-settings";
import { isNew, isNewMode } from "./new-badge";
import { isDirectionsLink } from "./directions";
import { parseFilters } from "./filters";
import { parseHours } from "./hours";
import { isShopType } from "./shopTypes";
import { mediaUrl, photoUrl, shopAssetUrl } from "./photos";
import { readFocus } from "./section-types";
import { readSizeGuide, type SizeGuide } from "./size-guide";
import { readLinkBio } from "./link-bio";
import { isDishBadge } from "@/lib/restaurant/menu";
import { readOrderTypes } from "@/lib/restaurant/order-type";
import type {
  DeliveryArea,
  StoreOptionType,
  StoreProduct,
  StoreReview,
  StoreShop,
  StoreVariant,
  StoreVideo,
} from "./types";

// Same rules as the database, checked first so bad URLs never hit the DB.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

const num = (v: number | string | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);

/**
 * An active shop (with its PUBLIC settings) by its URL slug, or null.
 * cache() → layout and page share one database call per request.
 */
export const getShopBySlug = cache(async (slug: string): Promise<StoreShop | null> => {
  const shop = await loadShop(slug);
  if (!shop) return null;
  // Delivery prices = the ACTIVE price list (own drivers, or the Main company's), never the tables.
  const p = await getDeliveryPrices(shop.id);
  return p ? { ...shop, deliveryMode: p.mode, deliveryFixed: p.fixedFee, freeDeliveryOn: p.freeOn, freeDeliveryAbove: p.freeAbove } : shop;
});

/**
 * The active price list's customer-facing values (public.delivery_prices: fees, free-from, areas) —
 * never a company name, a return fee or another list. Null before the migration / on an error.
 */
export const getDeliveryPrices = cache(async (shopId: string): Promise<DeliveryPrices | null> => {
  const { data, error } = await createPublicClient().rpc("delivery_prices", { p_shop_id: shopId });
  if (error) {
    console.error("[storefront] delivery prices:", error.message);
    return null;
  }
  return parseDeliveryPrices(data);
});

const loadShop = cache(async (slug: string): Promise<StoreShop | null> => {
  if (!isValidSlug(slug)) return null;

  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shops")
    .select(
      "id, name, slug, description, logo_url, whatsapp_number, delivery_on, pickup_on, delivery_mode, " +
        "whish_on, whish_name, whish_number, whish_note, whish_minutes, whish_items_only, delivery_by, " +
        "delivery_fixed, free_delivery_on, free_delivery_above, delivery_note, description_on, " +
        "policy_on, policy_text, low_stock_at, hero_text, tagline, pickup_note, logo_path, share_image_path, " +
        "accepting_orders, closed_message, min_order_amount, max_pieces, instagram, facebook, " +
        "theme, theme_settings, gift_wrap_on, gift_wrap_price, gift_wrap_label, gift_message_on, " +
        "day_choice_on, day_today_until, day_max_ahead, landmark_on, whatsapp_float_on, lbp_on, lbp_rate, " +
        "languages, default_language, sections, about_text, contact_text, reviews_on, maps_url, translations, " +
        "shop_type, filters, hours, address_text, tiktok, x_handle, call_number, about_photo_path, logo_focus, about_photo_focus, link_bio, orders_paused_at, areas_whatsapp_on, " +
        "tva_on, tva_rate, tva_included, tva_on_delivery, tva_number, back_in_stock_on",
    )
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();

  if (error) throw new Error(`Could not load shop: ${error.message}`);
  if (!data) return null;
  const s = data as unknown as Record<string, unknown>;

  return {
    id: s.id as string,
    name: s.name as string,
    slug: s.slug as string,
    description: (s.description as string | null) ?? null,
    logoUrl: shopAssetUrl(s.logo_path as string | null) ?? ((s.logo_url as string | null) || null),
    logoFocus: readFocus(s.logo_focus),
    linkBio: readLinkBio(s.link_bio),
    whatsappNumber: (s.whatsapp_number as string | null) ?? null,
    deliveryOn: Boolean(s.delivery_on),
    pickupOn: Boolean(s.pickup_on),
    whish: s.whish_on && s.whish_name && s.whish_number
      ? { name: String(s.whish_name), number: String(s.whish_number), note: (s.whish_note as string | null) ?? null, minutes: Number(s.whish_minutes ?? 30), itemsOnly: itemsOnlyActive(s.whish_items_only !== false, s.delivery_by as string | null) }
      : null,
    deliveryMode: s.delivery_mode === "governorate" ? "governorate" : s.delivery_mode === "areas" ? "areas" : "fixed",
    areasWhatsappOn: s.areas_whatsapp_on !== false,
    deliveryFixed: Number(s.delivery_fixed ?? 0),
    freeDeliveryOn: Boolean(s.free_delivery_on),
    freeDeliveryAbove: num(s.free_delivery_above as number | string | null),
    deliveryNote: (s.delivery_note as string | null) ?? null,
    descriptionOn: Boolean(s.description_on),
    policyOn: Boolean(s.policy_on),
    policyText: (s.policy_text as string | null) ?? null,
    lowStockAt: Number(s.low_stock_at ?? 3),
    heroText: (s.hero_text as string | null) ?? null,
    tagline: (s.tagline as string | null) ?? null,
    pickupNote: (s.pickup_note as string | null) ?? null,
    acceptingOrders: s.accepting_orders !== false,
    backInStockOn: s.back_in_stock_on === true,
    ordersPausedAt: (s.orders_paused_at as string | null) ?? null,
    closedMessage: (s.closed_message as string | null) ?? null,
    minOrder: num(s.min_order_amount as number | string | null),
    maxPieces: Number(s.max_pieces ?? 20),
    shareImageUrl: shopAssetUrl(s.share_image_path as string | null),
    instagram: (s.instagram as string | null) ?? null,
    facebook: (s.facebook as string | null) ?? null,
    giftWrapOn: Boolean(s.gift_wrap_on),
    giftWrapPrice: Number(s.gift_wrap_price ?? 0),
    giftWrapLabel: (s.gift_wrap_label as Localized | null) ?? null,
    giftMessageOn: Boolean(s.gift_message_on),
    dayChoiceOn: Boolean(s.day_choice_on),
    dayTodayUntil: s.day_today_until === null || s.day_today_until === undefined ? null : Number(s.day_today_until),
    dayMaxAhead: Number(s.day_max_ahead ?? 7),
    landmarkOn: Boolean(s.landmark_on),
    whatsappFloatOn: s.whatsapp_float_on !== false,
    lbpRate: s.lbp_on && s.lbp_rate ? Number(s.lbp_rate) : null,
    // TVA (null = off): the database decides the real amounts.
    tva: s.tva_on
      ? { rate: Number(s.tva_rate ?? 11), included: s.tva_included !== false, onDelivery: s.tva_on_delivery !== false, number: (s.tva_number as string | null) || null }
      : null,
    languages: ((s.languages as string[] | null) ?? ["en"]).filter(isLang),
    defaultLanguage: isLang(s.default_language) ? s.default_language : "en",
    theme: isThemeId(s.theme) ? s.theme : DEFAULT_THEME,
    themeSettings: parseThemeSettings(s.theme_settings),
    sections: s.sections ?? null,
    aboutText: (s.about_text as Localized | null) ?? null,
    contactText: (s.contact_text as Localized | null) ?? null,
    reviewsOn: Boolean(s.reviews_on),
    // Only Google Maps / Waze links show (older other links stay hidden).
    mapsUrl: typeof s.maps_url === "string" && isDirectionsLink(s.maps_url) ? s.maps_url : null,
    shopType: isShopType(s.shop_type) ? s.shop_type : "other",
    filters: parseFilters(s.filters),
    hours: parseHours(s.hours),
    addressText: (s.address_text as Localized | null) ?? null,
    tiktok: (s.tiktok as string | null) ?? null,
    xHandle: (s.x_handle as string | null) ?? null,
    callNumber: (s.call_number as string | null) ?? null,
    aboutPhotoUrl: shopAssetUrl((s.about_photo_path as string | null) ?? null),
    aboutPhotoFocus: readFocus(s.about_photo_focus),
    // On its subdomain (proxy.ts said so) links have no /<slug> in front.
    base: (await headers()).get(SHOP_HEADER) === slug ? "" : `/${slug}`,
    translations: (s.translations as Translations | null) ?? null,
  };
});

const PRODUCT_COLUMNS =
  "id, name, description, price, sale_price, sale_ends_at, image_url, option_label, stock, code, brand, weight, " +
  "expiry_date, created_at, new_mode, collection, categories, translations, details, in_the_box, badge_type, badge_text, " +
  "related_mode, related_ids, size_guide, video_kind, video_path, video_url, video_poster, video_position, " +
  "kind, sort_order, leave_out, kitchen_note_on, dish_badges, spicy, calories, serves, sold_out_until, avail_from, avail_to, avail_mode, goes_with, order_types, tva_exempt, " +
  "product_option_types (id, name, position, product_option_values (id, value, position, created_at, swatch, photo_id)), " +
  "product_variants (id, label, stock, price_override, sort_order, created_at, value1_id, value2_id), " +
  "product_photos (id, storage_path, position, created_at, focus_x, focus_y, zoom)";

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  price: number | string;
  sale_price: number | string | null;
  sale_ends_at: string | null;
  image_url: string | null;
  option_label: string | null;
  stock: number | null;
  code: string | null;
  brand: string | null;
  weight: string | null;
  expiry_date: string | null;
  created_at: string;
  new_mode: string | null;
  collection: string | null;
  categories: string[] | null;
  translations: Translations | null;
  details: unknown;
  in_the_box: unknown;
  badge_type: string | null;
  badge_text: Localized | null;
  related_mode: string | null;
  related_ids: string[] | null;
  size_guide: unknown;
  video_kind: string | null;
  video_path: string | null;
  video_url: string | null;
  video_poster: string | null;
  video_position: number | null;
  kind: string | null;
  sort_order: number | null;
  leave_out: unknown;
  kitchen_note_on: boolean | null;
  order_types: string[] | null;
  tva_exempt: boolean | null;
  dish_badges: string[] | null;
  spicy: number | null;
  calories: number | null;
  serves: number | null;
  sold_out_until: string | null;
  avail_from: string | null;
  avail_to: string | null;
  avail_mode: string | null;
  goes_with: string[] | null;
  product_option_types: {
    id: string;
    name: string;
    position: number;
    product_option_values: { id: string; value: string; position: number; created_at: string; swatch: string | null; photo_id: string | null }[];
  }[];
  product_variants: {
    id: string;
    label: string;
    stock: number | null;
    price_override: number | string | null;
    sort_order: number;
    created_at: string;
    value1_id: string | null;
    value2_id: string | null;
  }[];
  product_photos: {
    id: string;
    storage_path: string;
    position: number;
    created_at: string;
    focus_x: number | string;
    focus_y: number | string;
    zoom: number | string;
  }[];
};

/** "Now" for this request (server only). */
function requestTime(): number {
  return Date.now();
}

const byPositionThenDate = (
  a: { position: number; created_at: string },
  b: { position: number; created_at: string },
) => a.position - b.position || a.created_at.localeCompare(b.created_at);

function toProduct(row: ProductRow): StoreProduct {
  const sorted = [...(row.product_photos ?? [])].sort(byPositionThenDate);
  const photoIndex = new Map(sorted.map((p, i) => [p.id, i]));
  const rawVariants = [...(row.product_variants ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at),
  );

  let optionTypes: StoreOptionType[] = [...(row.product_option_types ?? [])]
    .sort((a, b) => a.position - b.position)
    .slice(0, 2)
    .map((t) => ({
      id: t.id,
      name: t.name,
      position: (t.position === 2 ? 2 : 1) as 1 | 2,
      values: [...(t.product_option_values ?? [])]
        .sort(byPositionThenDate)
        .map((v) => ({
          id: v.id,
          value: v.value,
          swatch: v.swatch && /^#[0-9A-Fa-f]{6}$/.test(v.swatch) ? v.swatch : null,
          photoIndex: v.photo_id ? (photoIndex.get(v.photo_id) ?? null) : null,
        })),
    }));

  let variants: StoreVariant[] = rawVariants.map((v) => ({
    id: v.id,
    value1Id: v.value1_id,
    value2Id: v.value2_id,
    label: v.label,
    stock: v.stock,
    priceOverride: num(v.price_override),
  }));

  // Older data: variants without option values → one option type built
  // from the variant labels, so the picker still works.
  if (variants.length > 0 && variants.some((v) => !v.value1Id)) {
    const typeId = `legacy-${row.id}`;
    optionTypes = [
      {
        id: typeId,
        name: row.option_label ?? "Option",
        position: 1,
        values: variants.map((v) => ({ id: `legacy-${v.id}`, value: v.label, swatch: null, photoIndex: null })),
      },
    ];
    variants = variants.map((v) => ({ ...v, value1Id: `legacy-${v.id}`, value2Id: null }));
  }

  const photos = sorted.map((p) => photoUrl(p.storage_path));
  const photoFocus = sorted.map((p) => ({ x: Number(p.focus_x ?? 50), y: Number(p.focus_y ?? 50), zoom: Number(p.zoom ?? 1) }));
  if (photos.length === 0 && row.image_url) {
    photos.push(row.image_url);
    photoFocus.push(DEFAULT_FOCUS);
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price: Number(row.price),
    // A sale that ended is no sale (same rule as place_order).
    salePrice: row.sale_ends_at && new Date(row.sale_ends_at).getTime() <= requestTime() ? null : num(row.sale_price),
    saleEndsAt: row.sale_ends_at,
    photos,
    photoFocus,
    code: row.code,
    brand: row.brand,
    weight: row.weight,
    expiryDate: row.expiry_date,
    stock: row.stock,
    optionTypes,
    variants,
    collection: row.collection,
    categories: row.categories ?? [],
    createdAt: row.created_at,
    newMode: isNewMode(row.new_mode) ? row.new_mode : "auto",
    isNew: isNew(isNewMode(row.new_mode) ? row.new_mode : "auto", row.created_at, requestTime()),
    translations: row.translations ?? null,
    details: readDetails(row.details),
    inTheBox: Array.isArray(row.in_the_box) ? (row.in_the_box as Localized[]).filter((x) => x && typeof x === "object") : [],
    badge:
      row.badge_type === "new" || row.badge_type === "bestseller" || row.badge_type === "custom"
        ? { type: row.badge_type, text: row.badge_text ?? null }
        : null,
    related: {
      mode: row.related_mode === "none" || row.related_mode === "picked" ? row.related_mode : "collection",
      ids: row.related_ids ?? [],
    },
    video: readVideo(row),
    sizeGuide: readSizeGuide(row.size_guide),
    kind: row.kind === "deal" ? "deal" : "item",
    sortOrder: Number(row.sort_order ?? 0),
    leaveOut: Array.isArray(row.leave_out) ? (row.leave_out as Localized[]).filter((x) => x && typeof x === "object") : [],
    kitchenNoteOn: row.kitchen_note_on === true,
    orderTypes: readOrderTypes(row.order_types),
    tvaExempt: row.tva_exempt === true,
    dishBadges: (row.dish_badges ?? []).filter(isDishBadge),
    spicy: Math.max(0, Math.min(3, Number(row.spicy ?? 0))),
    calories: row.calories ?? null,
    serves: row.serves ?? null,
    soldOutUntil: row.sold_out_until ?? null,
    avail:
      row.avail_from && row.avail_to
        ? { from: row.avail_from.slice(0, 5), to: row.avail_to.slice(0, 5), mode: row.avail_mode === "show" ? "show" : "hide" }
        : null,
    goesWith: row.goes_with ?? [],
  };
}

function readDetails(raw: unknown): StoreProduct["details"] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is { label: Localized; value: Localized } => !!r && typeof r === "object" && "label" in r && "value" in r)
    .map((r) => ({ label: r.label, value: r.value }));
}

function readVideo(row: ProductRow): StoreVideo | null {
  const position = Math.max(0, Math.min(10, Number(row.video_position ?? 1)));
  const poster = row.video_poster ? mediaUrl(row.video_poster) : null;
  if (row.video_kind === "upload" && row.video_path) return { kind: "upload", src: mediaUrl(row.video_path), poster, position };
  if (row.video_kind === "link" && row.video_url && /^https:\/\//.test(row.video_url)) return { kind: "link", src: row.video_url, poster, position };
  return null;
}

/** All active products of a shop, newest first. */
export const getProducts = cache(async (shopId: string): Promise<StoreProduct[]> => {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_COLUMNS)
    .eq("shop_id", shopId)
    .eq("is_active", true)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`Could not load products: ${error.message}`);
  return ((data ?? []) as unknown as ProductRow[]).map(toProduct);
});

/** One active product of a shop, or null. */
/** Size guides of the shop's collections (lower-case name → guide). Public: collections are public. */
export const getCollectionGuides = cache(async (shopId: string): Promise<Map<string, SizeGuide>> => {
  const { data } = await createPublicClient()
    .from("shop_catalog_labels")
    .select("name, size_guide")
    .eq("shop_id", shopId)
    .eq("kind", "collection")
    .not("size_guide", "is", null);
  const out = new Map<string, SizeGuide>();
  for (const r of (data ?? []) as { name: string; size_guide: unknown }[]) {
    const g = readSizeGuide(r.size_guide);
    if (g) out.set(r.name.toLowerCase(), g);
  }
  return out;
});

export const getProduct = cache(
  async (shopId: string, productId: string): Promise<StoreProduct | null> => {
    if (!UUID_RE.test(productId)) return null;

    const supabase = createPublicClient();
    const { data, error } = await supabase
      .from("products")
      .select(PRODUCT_COLUMNS)
      .eq("shop_id", shopId)
      .eq("id", productId)
      .eq("is_active", true)
      .maybeSingle();

    if (error) throw new Error(`Could not load product: ${error.message}`);
    return data ? toProduct(data as unknown as ProductRow) : null;
  },
);

/**
 * Governorates + districts for the checkout, with this shop's delivery fee
 * for each (null = no delivery there). With a fixed fee, every governorate
 * gets the same fee. The database recalculates the fee anyway.
 */
export const getDeliveryAreas = cache(async (shop: StoreShop): Promise<DeliveryArea[]> => {
  // Own areas: the same shape (name + fee, no districts) for the footer,
  // "Delivery from $2" and the trust badges. The checkout uses getShopAreas.
  if (shop.deliveryMode === "areas") {
    return (await getShopAreas(shop)).map((a) => ({
      governorate: ownerText(a.name, shop.defaultLanguage, shop.defaultLanguage),
      districts: [],
      fee: a.fee,
    }));
  }
  const supabase = createPublicClient();
  const [govs, districts, prices] = await Promise.all([
    supabase.from("lebanon_governorates").select("name, sort_order").order("sort_order"),
    supabase.from("lebanon_districts").select("governorate, name, sort_order").order("sort_order"),
    getDeliveryPrices(shop.id),
  ]);
  if (govs.error) throw new Error(`Could not load governorates: ${govs.error.message}`);
  if (districts.error) throw new Error(`Could not load districts: ${districts.error.message}`);

  const feeByGov = new Map<string, number | null>(Object.entries(prices?.fees ?? {}));

  return (govs.data ?? []).map((g) => ({
    governorate: g.name as string,
    districts: (districts.data ?? [])
      .filter((d) => d.governorate === g.name)
      .map((d) => d.name as string),
    fee:
      shop.deliveryMode === "fixed"
        ? shop.deliveryFixed
        : (feeByGov.get(g.name as string) ?? null),
  }));
});

/**
 * Approved reviews customers may see (order_reviews_public: approved, active
 * shop with reviews on; one per order). Never the order or the customer.
 */
export const getShopReviews = cache(async (shopId: string): Promise<StoreReview[]> => {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("order_reviews_public")
    .select("id, stars, name_shown, text, photos, reply, liked, rated, created_at")
    .eq("shop_id", shopId)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) {
    // Reviews are extra: the shop page still opens without them (e.g. before the Step 11 D migration).
    console.error("[storefront] reviews:", error.message);
    return [];
  }
  return (data ?? []).map((r) => ({
    id: r.id as string,
    rating: Number(r.stars),
    name: (r.name_shown as string | null) ?? null,
    text: (r.text as string | null) ?? null,
    createdAt: r.created_at as string,
    photos: Array.isArray(r.photos) ? (r.photos as string[]) : [],
    reply: (r.reply as string | null) ?? null,
    liked: Array.isArray(r.liked) ? (r.liked as string[]) : [],
    rated: Array.isArray(r.rated) ? (r.rated as string[]) : [],
  }));
});

/** Which items sell most (ids only, last 90 days; never the numbers). */
export const getBestSellerIds = cache(async (shopId: string): Promise<string[]> => {
  const supabase = createPublicClient();
  const { data, error } = await supabase.rpc("shop_best_sellers", { p_shop_id: shopId, p_limit: 12 });
  if (error) {
    console.error("[storefront] best sellers:", error.message);
    return [];
  }
  return ((data ?? []) as { product_id: string }[]).map((r) => r.product_id);
});

/** The shop's own delivery areas customers can choose (shown ones, in order). */
export const getShopAreas = cache(async (shop: StoreShop): Promise<ShopArea[]> => {
  if (shop.deliveryMode !== "areas") return [];
  // The active price list's shown areas (in order).
  return ((await getDeliveryPrices(shop.id))?.areas ?? []).map((a) => ({ ...a }));
});
