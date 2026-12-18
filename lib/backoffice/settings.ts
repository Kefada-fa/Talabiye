import { TEMPLATE_COLUMNS, TEMPLATE_KEYS } from "@/lib/settings/validate";
import { isDeliveryBy } from "@/lib/orders/stages";
import "server-only";
import { readLinkBio } from "@/lib/storefront/link-bio";
import { readSizeGuide } from "@/lib/storefront/size-guide";
import { readFocus } from "@/lib/storefront/section-types";
import { createClient } from "@/lib/supabase/server";
import { shopAssetUrl } from "@/lib/storefront/photos";
import type { CatalogLabel, PriceListRow, ShopSettings } from "@/lib/settings/types";
import { isLang, type Localized } from "@/lib/i18n/owner-text";
import { DEFAULT_THEME, isThemeId } from "@/lib/storefront/themes";
import { parseThemeSettings } from "@/lib/storefront/theme-settings";
import { isShopType } from "@/lib/storefront/shopTypes";
import { parseFilters } from "@/lib/storefront/filters";
import { parseHours } from "@/lib/storefront/hours";

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/**
 * All settings of one shop, read with the logged-in user's session (RLS):
 * members (owners AND staff) can read them; other shops get nothing.
 */
export async function getShopSettings(shopId: string): Promise<ShopSettings | null> {
  const supabase = await createClient();
  const [shop, govs, fees, priv, notif, labels, usage, presets] = await Promise.all([
    supabase
      .from("shops")
      .select(
        "id, slug, name, tagline, hero_text, whatsapp_number, instagram, facebook, theme, theme_settings, sections, " +
          "logo_path, logo_url, description, share_image_path, accepting_orders, closed_message, min_order_amount, " +
          "max_pieces, exchange_days, invoice_policy, invoice_show_codes, delivery_on, delivery_mode, delivery_fixed, free_delivery_on, free_delivery_above, " +
          "delivery_note, pickup_on, pickup_note, delivery_by, whish_on, whish_name, whish_number, whish_note, whish_minutes, whish_items_only, description_on, low_stock_at, policy_on, policy_text, " +
          "reviews_on, reviews_need_approval, tva_on, tva_rate, tva_included, tva_on_delivery, tva_number, gift_wrap_on, gift_wrap_price, gift_wrap_label, gift_message_on, " +
          "day_choice_on, day_today_until, day_max_ahead, landmark_on, about_text, contact_text, whatsapp_float_on, " +
          "lbp_on, lbp_rate, languages, default_language, maps_url, shop_type, filters, hours, address_text, tiktok, x_handle, " +
          "call_number, about_photo_path, logo_focus, about_photo_focus, link_bio, areas_whatsapp_on, back_in_stock_on, shop_restaurant_settings (restaurant_on)",
      )
      .eq("id", shopId)
      .maybeSingle(),
    supabase.from("lebanon_governorates").select("name, sort_order").order("sort_order"),
    supabase.from("delivery_price_lists").select("id, company_id, customized, mode, fixed_fee, free_on, free_above, return_fee").eq("shop_id", shopId),
    supabase
      .from("shop_private_settings")
      .select(
        "invoice_prefix, deposit_on, deposit_type, deposit_amount, deposit_instructions, " +
          "wa_confirm_template, wa_deposit_template, wa_review_template, wa_whish_template, wa_onway_template, wa_onway_company_template",
      )
      .eq("shop_id", shopId)
      .maybeSingle(),
    supabase.from("shop_notification_settings").select("order_emails, email_enabled").eq("shop_id", shopId).maybeSingle(),
    supabase.from("shop_catalog_labels").select("id, kind, name, position, size_guide, photo_path").eq("shop_id", shopId),
    supabase.rpc("catalog_label_usage", { p_shop_id: shopId }),
    supabase.from("shop_option_presets").select("name, values, position").eq("shop_id", shopId).order("position"),
  ]);

  for (const r of [shop, govs, fees, priv, notif, labels, usage, presets]) {
    if (r.error) throw new Error(`Could not load settings: ${r.error.message}`);
  }
  if (!shop.data) return null;
  const s = shop.data as unknown as Record<string, unknown>;
  // Price lists (members read all): fees per governorate + areas (hidden too), per list.
  const listRows = (fees.data ?? []) as Record<string, unknown>[];
  const listIds = listRows.map((l) => String(l.id));
  const [areaRows, feeRows, mainRow] = await Promise.all([
    supabase.from("shop_delivery_areas").select("id, list_id, name, fee, min_order, free_over, extra_minutes, visible, position")
      .eq("shop_id", shopId).order("position"),
    listIds.length ? supabase.from("delivery_price_fees").select("list_id, governorate, fee").in("list_id", listIds) : Promise.resolve({ data: [] }),
    supabase.from("shops").select("main_company_id").eq("id", shopId).maybeSingle(),
  ]);
  const allAreas = ((areaRows.data ?? []) as Record<string, unknown>[]).map((a) => ({
    listId: String(a.list_id ?? ""),
    id: a.id as string,
    name: (a.name ?? {}) as Localized,
    fee: Number(a.fee ?? 0),
    minOrder: num(a.min_order as number | null),
    freeOver: num(a.free_over as number | null),
    extraMinutes: Number(a.extra_minutes ?? 0),
    visible: a.visible !== false,
  }));
  const allFees = (feeRows.data ?? []) as { list_id: string; governorate: string; fee: number }[];
  const governoratesList = (govs.data ?? []).map((g) => g.name as string);
  const priceLists: PriceListRow[] = listRows.map((l) => {
    const id = String(l.id);
    const feeMap = new Map(allFees.filter((f) => f.list_id === id).map((f) => [f.governorate, Number(f.fee)]));
    return {
      id,
      companyId: (l.company_id as string | null) ?? null,
      customized: l.customized === true,
      mode: l.mode === "governorate" ? "governorate" : l.mode === "areas" ? "areas" : "fixed",
      fixedFee: Number(l.fixed_fee ?? 0),
      fees: Object.fromEntries(governoratesList.map((g) => [g, feeMap.get(g) ?? null])),
      freeOn: l.free_on === true,
      freeAbove: num(l.free_above as number | null),
      returnFee: num(l.return_fee as number | null),
      areas: allAreas.filter((a) => a.listId === id).map(({ listId: _l, ...a }) => (void _l, a)),
    };
  });
  const own = priceLists.find((l) => l.companyId === null) ?? null;
  const areas = own?.areas ?? [];
  const p = (priv.data ?? {}) as Record<string, unknown>;
  const n = (notif.data ?? {}) as Record<string, unknown>;

  const governorates = (govs.data ?? []).map((g) => g.name as string);
  const usageMap = new Map(
    ((usage.data ?? []) as { label_id: string; products: number }[]).map((u) => [u.label_id, Number(u.products)]),
  );

  const labelList: CatalogLabel[] = ((labels.data ?? []) as { id: string; kind: string; name: string; position: number; size_guide: unknown; photo_path?: string | null }[])
    .map((l) => ({
      id: l.id,
      kind: l.kind === "category" ? ("category" as const) : ("collection" as const),
      name: l.name,
      position: l.position,
      products: usageMap.get(l.id) ?? 0,
      sizeGuide: readSizeGuide(l.size_guide),
      photoPath: l.photo_path ?? null,
    }))
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

  const logoPath = (s.logo_path as string | null) ?? null;
  const sharePath = (s.share_image_path as string | null) ?? null;

  return {
    shopId: s.id as string,
    slug: s.slug as string,
    name: s.name as string,
    tagline: (s.tagline as string | null) ?? null,
    heroText: (s.hero_text as string | null) ?? null,
    whatsapp: (s.whatsapp_number as string | null) ?? null,
    instagram: (s.instagram as string | null) ?? null,
    facebook: (s.facebook as string | null) ?? null,
    theme: isThemeId(s.theme) ? s.theme : DEFAULT_THEME,
    themeSettings: parseThemeSettings(s.theme_settings),
    sections: s.sections ?? null,
    mapsUrl: (s.maps_url as string | null) ?? null,
    shopType: isShopType(s.shop_type) ? s.shop_type : "other",
    filters: parseFilters(s.filters),
    hours: parseHours(s.hours),
    addressText: (s.address_text as Localized | null) ?? null,
    tiktok: (s.tiktok as string | null) ?? null,
    xHandle: (s.x_handle as string | null) ?? null,
    callNumber: (s.call_number as string | null) ?? null,
    aboutPhotoUrl: shopAssetUrl((s.about_photo_path as string | null) ?? null),
    aboutPhotoFocus: readFocus(s.about_photo_focus),
    logoFocus: readFocus(s.logo_focus),
    linkBio: readLinkBio(s.link_bio),
    logoPath,
    logoUrl: shopAssetUrl(logoPath) ?? ((s.logo_url as string | null) || null),
    description: (s.description as string | null) ?? null,
    shareImagePath: sharePath,
    shareImageUrl: shopAssetUrl(sharePath),
    acceptingOrders: Boolean(s.accepting_orders),
    closedMessage: (s.closed_message as string | null) ?? null,
    minOrder: num(s.min_order_amount),
    maxPieces: Number(s.max_pieces ?? 20),
    exchangeDays: s.exchange_days == null ? null : Number(s.exchange_days),
    backInStockOn: s.back_in_stock_on === true,
    invoicePolicy: (s.invoice_policy as Localized | null) ?? null,
    invoiceShowCodes: s.invoice_show_codes !== false,
    restaurantOn: (() => {
      const r = s.shop_restaurant_settings as { restaurant_on?: boolean } | { restaurant_on?: boolean }[] | null;
      return (Array.isArray(r) ? r[0] : r)?.restaurant_on === true;
    })(),
    deliveryOn: Boolean(s.delivery_on),
    priceLists,
    mainCompanyId: ((mainRow.data as { main_company_id?: string | null } | null)?.main_company_id) ?? null,
    deliveryMode: own?.mode ?? "fixed",
    areas,
    areasWhatsappOn: s.areas_whatsapp_on !== false,
    deliveryFixed: own?.fixedFee ?? 0,
    governorates,
    fees: own?.fees ?? Object.fromEntries(governorates.map((g) => [g, null])),
    freeOn: own?.freeOn ?? false,
    freeAbove: own?.freeAbove ?? null,
    deliveryNote: (s.delivery_note as string | null) ?? null,
    pickupOn: Boolean(s.pickup_on),
    deliveryBy: isDeliveryBy(s.delivery_by) ? s.delivery_by : "company",
    pickupNote: (s.pickup_note as string | null) ?? null,
    descriptionOn: Boolean(s.description_on),
    lowStockAt: Number(s.low_stock_at ?? 3),
    policyOn: Boolean(s.policy_on),
    policyText: (s.policy_text as string | null) ?? null,
    reviewsOn: Boolean(s.reviews_on),
    reviewsNeedApproval: Boolean(s.reviews_need_approval),
    tvaOn: Boolean(s.tva_on),
    tvaRate: Number(s.tva_rate ?? 11),
    tvaIncluded: s.tva_included !== false,
    tvaOnDelivery: s.tva_on_delivery !== false,
    tvaNumber: (s.tva_number as string | null) ?? null,
    giftWrapOn: Boolean(s.gift_wrap_on),
    giftWrapPrice: Number(s.gift_wrap_price ?? 0),
    giftWrapLabel: (s.gift_wrap_label as Localized | null) ?? null,
    giftMessageOn: Boolean(s.gift_message_on),
    dayChoiceOn: Boolean(s.day_choice_on),
    dayTodayUntil: s.day_today_until === null || s.day_today_until === undefined ? null : Number(s.day_today_until),
    dayMaxAhead: Number(s.day_max_ahead ?? 7),
    landmarkOn: Boolean(s.landmark_on),
    aboutText: (s.about_text as Localized | null) ?? null,
    contactText: (s.contact_text as Localized | null) ?? null,
    whatsappFloatOn: s.whatsapp_float_on !== false,
    lbpOn: Boolean(s.lbp_on),
    lbpRate: num(s.lbp_rate),
    languages: ((s.languages as string[] | null) ?? ["en"]).filter(isLang),
    defaultLanguage: isLang(s.default_language) ? s.default_language : "en",
    invoicePrefix: (p.invoice_prefix as string) ?? "ORD",
    depositOn: Boolean(p.deposit_on),
    depositType: p.deposit_type === "delivery_fee" ? "delivery_fee" : "fixed",
    depositAmount: num(p.deposit_amount),
    depositInstructions: (p.deposit_instructions as string | null) ?? null,
    templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, (p[TEMPLATE_COLUMNS[k]] as string | null) ?? null])) as ShopSettings["templates"],
    whishOn: Boolean(s.whish_on),
    whishName: (s.whish_name as string | null) ?? null,
    whishNumber: (s.whish_number as string | null) ?? null,
    whishNote: (s.whish_note as string | null) ?? null,
    whishMinutes: num(s.whish_minutes) ?? 30,
    whishItemsOnly: s.whish_items_only !== false,
    emailEnabled: Boolean(n.email_enabled),
    orderEmails: (n.order_emails as string[] | null) ?? [],
    labels: labelList,
    presets: ((presets.data ?? []) as { name: string; values: string[] }[]).map((x) => ({ name: x.name, values: x.values })),
  };
}
