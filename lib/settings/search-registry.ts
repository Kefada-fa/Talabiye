/*
 * Step 14.5: the Settings search list — ONE place.
 *
 * Every entry = a place in Settings people can jump to: a card (SectionCard id) or a field (its `find` name on the
 * TextField / Toggle / Choice / Field in components/backoffice/settings/… and restaurant-settings.tsx).
 * `?find=<id>` on the section page opens the right tab, scrolls there and highlights it (FindHighlighter).
 *   - title: a PATH into en.ts (never hard-coded text) — the words shown and searched.
 *   - kw: extra words people type, English + Arabic (and Lebanese / French where common).
 *   - card: the card to fall back to when the field isn't on screen (e.g. hidden until a switch is on).
 *   - owner: only owners see it (staff can't open it, e.g. the loyalty settings tabs).
 *   - only: "restaurant" (Restaurant mode on) / "shop" (Restaurant mode off). The Restaurant card + its master switch
 *     have no "only": that's where a shop turns Restaurant mode on.
 * tests/settings-search.test.ts checks: every title path exists; every `find="…"` in the files has an entry and every
 * field entry has its `find`; every kit field in those files has a `find` (null = covered by its card).
 */
import { TEMPLATE_KEYS } from "./validate";
import type { SettingsSectionSlug } from "./sections";

export type SearchEntry = {
  id: string;
  section: SettingsSectionSlug;
  title: string;
  kw?: string;
  card?: string;
  owner?: boolean;
  only?: "restaurant" | "shop";
};

const S = "backoffice.settings";
const R = "backoffice.restaurant";
const LY = "backoffice.loyalty";

/** Cards (SectionCard ids). */
const CARDS: SearchEntry[] = [
  { id: "profile", section: "profile", title: `${S}.profile.title`, kw: "shop name logo whatsapp number brand اسم المحل شعار لوغو" },
  { id: "link-preview", section: "link-preview", title: `${S}.linkPreview.title`, kw: "share image og preview google seo صورة المشاركة معاينة" },
  { id: "shop-info", section: "shop-info", title: `${S}.shopInfo.title`, kw: "about contact hours opening social map معلومات ساعات العمل تواصل" },
  { id: "link-bio", section: "link-bio", title: `${S}.linkBio.title`, kw: "instagram bio links linktree رابط البايو" },
  { id: "ordering", section: "ordering", title: `${S}.ordering.title`, kw: "open closed holiday orders الطلبات مسكر مفتوح عطلة" },
  { id: "delivery", section: "delivery", title: `${S}.delivery.title`, kw: "delivery fee shipping areas governorate free delivery company drivers pickup ديليفري توصيل سعر التوصيل مناطق شركة شوفير" },
  { id: "checkout-options", section: "checkout-options", title: `${S}.checkoutOptions.title`, kw: "gift wrap message day landmark هدية تغليف" },
  { id: "whish", section: "deposits", title: `${S}.whish.title`, kw: "whish money payment online pay ويش دفع" },
  { id: "deposits", section: "deposits", title: `${S}.deposits.title`, kw: "deposit advance payment عربون دفعة" },
  { id: "taxes", section: "taxes", title: `${S}.taxes.title`, kw: "tva vat tax ضريبة" },
  { id: "loyalty", section: "loyalty", title: `${LY}.title`, kw: "loyalty stamps points rewards card نقاط مكافآت ولاء بطاقة", owner: true },
  { id: "loyalty-game", section: "loyalty", title: `${LY}.game.title`, kw: "game wheel spin scratch prize لعبة دولاب جوائز", owner: true },
  { id: "theme", section: "theme", title: `${S}.theme.title`, kw: "theme colours colors palette font design ثيم ألوان تصميم" },
  { id: "page-sections", section: "page-sections", title: `${S}.pageSections.title`, kw: "home page banner hero sections slides بانر الصفحة الرئيسية" },
  { id: "filters", section: "filters", title: `${S}.filters.title`, kw: "filters sort size color فلتر" },
  { id: "product-page", section: "product-page", title: `${S}.productPage.title`, kw: "item page stock description صفحة المنتج" },
  { id: "policy", section: "policy", title: `${S}.policy.title`, kw: "policy return exchange terms سياسة ارجاع تبديل" },
  { id: "reviews", section: "reviews", title: `${S}.reviews.title`, kw: "reviews ratings stars تقييم مراجعات" },
  { id: "whatsapp", section: "whatsapp", title: `${S}.templates.title`, kw: "whatsapp messages templates text رسائل واتساب" },
  { id: "notifications", section: "notifications", title: `${S}.notifications.title`, kw: "email alerts new order notification ايميل اشعارات" },
  { id: "invoices", section: "invoices", title: `${S}.invoices.title`, kw: "invoice number prefix فاتورة رقم" },
  { id: "invoice-look", section: "invoices", title: `${S}.invoices.look.title`, kw: "invoice design pdf policy tagline فاتورة" },
  { id: "lists", section: "lists", title: `${S}.lists.title`, kw: "collections categories catalog مجموعات فئات" },
  { id: "option-types", section: "option-types", title: `${S}.presets.title`, kw: "sizes colors options presets مقاسات ألوان خيارات" },
  { id: "restaurant", section: "restaurant", title: `${R}.title`, kw: "restaurant menu kitchen tables مطعم منيو مطبخ طاولات" },
];

/** Fields (`find` names). */
const FIELDS: SearchEntry[] = [
  // Shop profile
  { id: "profile.name", section: "profile", card: "profile", title: `${S}.profile.name`, kw: "shop name اسم المحل" },
  { id: "profile.tagline", section: "profile", card: "profile", title: `${S}.profile.tagline`, kw: "slogan شعار" },
  { id: "profile.address", section: "profile", card: "profile", title: `${S}.profile.address`, kw: "link url subdomain عنوان الرابط" },
  { id: "profile.whatsapp", section: "profile", card: "profile", title: `${S}.profile.whatsapp`, kw: "phone number واتساب رقم" },
  { id: "link-preview.description", section: "link-preview", card: "link-preview", title: `${S}.linkPreview.description`, kw: "seo google وصف" },
  // Shop info
  { id: "info.about", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.about`, kw: "about us من نحن" },
  { id: "info.contact", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.contact`, kw: "contact تواصل" },
  { id: "info.address", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.address`, kw: "location street عنوان موقع" },
  { id: "info.call-number", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.callNumber`, kw: "phone landline call هاتف رقم" },
  { id: "info.maps", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.maps`, kw: "google maps waze directions location خريطة موقع" },
  { id: "info.instagram", section: "shop-info", card: "shop-info", title: `${S}.profile.instagram`, kw: "insta انستغرام" },
  { id: "info.facebook", section: "shop-info", card: "shop-info", title: `${S}.profile.facebook`, kw: "fb فيسبوك" },
  { id: "info.tiktok", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.tiktok`, kw: "tiktok تيك توك" },
  { id: "info.x", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.x`, kw: "twitter x تويتر" },
  { id: "info.whatsapp-float", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.whatsappFloat`, kw: "whatsapp button floating زر واتساب" },
  { id: "info.lbp", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.lbpOn`, kw: "lira lbp dollar currency ليرة عملة دولار" },
  { id: "info.lbp-rate", section: "shop-info", card: "shop-info", title: `${S}.shopInfo.lbpRate`, kw: "exchange rate dollar سعر الصرف دولار" },
  { id: "link-bio.on", section: "link-bio", card: "link-bio", title: `${S}.linkBio.on`, kw: "instagram bio رابط" },
  // Taking orders
  { id: "ordering.open", section: "ordering", card: "ordering", title: `${S}.ordering.open`, kw: "open closed holiday vacation pause مسكر مفتوح عطلة" },
  { id: "ordering.closed-message", section: "ordering", card: "ordering", title: `${S}.ordering.closedMessage`, kw: "closed message holiday رسالة الاغلاق" },
  { id: "ordering.min-order", section: "ordering", card: "ordering", title: `${S}.ordering.minOrder`, kw: "minimum order الحد الأدنى للطلب" },
  { id: "ordering.max-pieces", section: "ordering", card: "ordering", title: `${S}.ordering.maxPieces`, kw: "maximum pieces quantity limit عدد القطع" },
  { id: "ordering.exchange-days", section: "ordering", card: "ordering", title: `${S}.ordering.exchangeDays`, kw: "exchange return days تبديل ارجاع", only: "shop" },
  { id: "ordering.back-in-stock", section: "ordering", card: "ordering", title: `${S}.ordering.backInStock`, kw: "back in stock sold out notify waiting list رجع متوفر نفد خبرني", only: "shop" },
  // Delivery
  { id: "delivery.on", section: "delivery", card: "delivery", title: `${S}.delivery.deliveryOn`, kw: "delivery on off توصيل ديليفري" },
  { id: "delivery.by", section: "delivery", card: "delivery", title: `${S}.delivery.deliveryBy`, kw: "company driver who delivers شركة شوفير" },
  { id: "delivery.note", section: "delivery", card: "delivery", title: `${S}.delivery.deliveryNote`, kw: "delivery note time ملاحظة التوصيل" },
  { id: "pickup.on", section: "delivery", card: "delivery", title: `${S}.delivery.pickupOn`, kw: "pickup collect from shop استلام من المحل" },
  { id: "pickup.note", section: "delivery", card: "delivery", title: `${S}.delivery.pickupNote`, kw: "pickup note address ملاحظة الاستلام" },
  // Checkout options
  { id: "checkout.gift-wrap", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.giftWrapOn`, kw: "gift wrap present تغليف هدية" },
  { id: "checkout.gift-wrap-price", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.giftWrapPrice`, kw: "gift wrap price سعر التغليف" },
  { id: "checkout.gift-wrap-label", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.giftWrapLabel`, kw: "gift wrap name" },
  { id: "checkout.gift-message", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.giftMessageOn`, kw: "gift message card بطاقة هدية رسالة" },
  { id: "checkout.day-choice", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.dayChoiceOn`, kw: "delivery day date schedule يوم التوصيل تاريخ" },
  { id: "checkout.max-ahead", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.maxAhead`, kw: "days ahead أيام" },
  { id: "checkout.landmark", section: "checkout-options", card: "checkout-options", title: `${S}.checkoutOptions.landmarkOn`, kw: "landmark near قرب معلم" },
  // Whish + deposits
  { id: "whish.on", section: "deposits", card: "whish", title: `${S}.whish.on`, kw: "whish money ويش" },
  { id: "whish.name", section: "deposits", card: "whish", title: `${S}.whish.name`, kw: "whish account name اسم" },
  { id: "whish.number", section: "deposits", card: "whish", title: `${S}.whish.number`, kw: "whish number رقم ويش" },
  { id: "whish.items-only", section: "deposits", card: "whish", title: `${S}.whish.itemsOnly`, kw: "delivery fee cash driver سعر التوصيل كاش" },
  { id: "whish.note", section: "deposits", card: "whish", title: `${S}.whish.note`, kw: "whish note instructions ملاحظة" },
  { id: "deposit.on", section: "deposits", card: "deposits", title: `${S}.deposits.on`, kw: "deposit عربون" },
  { id: "deposit.type", section: "deposits", card: "deposits", title: `${S}.deposits.type`, kw: "percent fixed amount نسبة مبلغ" },
  { id: "deposit.amount", section: "deposits", card: "deposits", title: `${S}.deposits.amount`, kw: "deposit amount مبلغ العربون" },
  { id: "deposit.instructions", section: "deposits", card: "deposits", title: `${S}.deposits.instructions`, kw: "how to pay deposit طريقة الدفع" },
  // Taxes
  { id: "taxes.tva", section: "taxes", card: "taxes", title: `${S}.taxes.on`, kw: "tva vat tax ضريبة القيمة المضافة" },
  { id: "taxes.rate", section: "taxes", card: "taxes", title: `${S}.taxes.rate`, kw: "11% rate percent نسبة الضريبة" },
  { id: "taxes.delivery", section: "taxes", card: "taxes", title: `${S}.taxes.delivery`, kw: "tva on delivery ضريبة التوصيل" },
  { id: "taxes.number", section: "taxes", card: "taxes", title: `${S}.taxes.number`, kw: "tva number registration رقم ضريبي" },
  // Loyalty (owners)
  { id: "loyalty.kind", section: "loyalty", card: "loyalty", title: `${LY}.kindLabel`, kw: "stamps points off نقاط طوابع", owner: true },
  { id: "loyalty.stamp-min", section: "loyalty", card: "loyalty", title: `${LY}.stamp.min`, kw: "minimum order stamp حد أدنى", owner: true },
  { id: "loyalty.stamps-per-card", section: "loyalty", card: "loyalty", title: `${LY}.stamp.perCard`, kw: "stamps card بطاقة طوابع", owner: true },
  { id: "loyalty.card-reward-days", section: "loyalty", card: "loyalty", title: `${LY}.stamp.days`, kw: "reward valid days صلاحية المكافأة", owner: true },
  { id: "loyalty.points-rate", section: "loyalty", card: "loyalty", title: `${LY}.points.rate`, kw: "points per dollar نقاط لكل دولار", owner: true },
  { id: "loyalty.expiry", section: "loyalty", card: "loyalty", title: `${LY}.expiry.label`, kw: "points expire انتهاء النقاط", owner: true },
  { id: "game.kind", section: "loyalty", card: "loyalty-game", title: `${LY}.game.kindLabel`, kw: "wheel scratch game دولاب لعبة", owner: true },
  { id: "game.min", section: "loyalty", card: "loyalty-game", title: `${LY}.game.min`, kw: "game minimum order حد أدنى", owner: true },
  { id: "game.days", section: "loyalty", card: "loyalty-game", title: `${LY}.game.days`, kw: "days to play أيام اللعب", owner: true },
  { id: "game.budget", section: "loyalty", card: "loyalty-game", title: `${LY}.game.budget`, kw: "monthly budget prizes ميزانية", owner: true },
  { id: "game.prize-days", section: "loyalty", card: "loyalty-game", title: `${LY}.game.prizeDays`, kw: "prize valid days صلاحية الجائزة", owner: true },
  { id: "game.prize-min", section: "loyalty", card: "loyalty-game", title: `${LY}.game.prizeMin`, kw: "prize minimum order", owner: true },
  // Theme
  { id: "theme.custom-mode", section: "theme", card: "theme", title: `${S}.theme.customMode`, kw: "dark light mode فاتح غامق" },
  // Item page, policy, reviews
  { id: "product-page.description", section: "product-page", card: "product-page", title: `${S}.productPage.descriptionOn`, kw: "description وصف" },
  { id: "product-page.low-stock", section: "product-page", card: "product-page", title: `${S}.productPage.lowStock`, kw: "only left low stock باقي قطع" },
  { id: "policy.on", section: "policy", card: "policy", title: `${S}.policy.on`, kw: "accept policy checkbox موافقة" },
  { id: "policy.text", section: "policy", card: "policy", title: `${S}.policy.text`, kw: "return exchange policy text سياسة" },
  { id: "reviews.on", section: "reviews", card: "reviews", title: `${S}.reviews.on`, kw: "reviews تقييمات" },
  { id: "reviews.approval", section: "reviews", card: "reviews", title: `${S}.reviews.approval`, kw: "approve check before showing موافقة" },
  // Messages, notifications, invoices
  { id: "notifications.email", section: "notifications", card: "notifications", title: `${S}.notifications.on`, kw: "new order email alert ايميل طلب جديد" },
  { id: "invoice.tagline", section: "invoices", card: "invoice-look", title: `${S}.invoices.look.tagline`, kw: "invoice tagline" },
  { id: "invoice.policy", section: "invoices", card: "invoice-look", title: `${S}.invoices.look.policy`, kw: "invoice return policy سياسة الفاتورة" },
  { id: "invoice.codes", section: "invoices", card: "invoice-look", title: `${S}.invoices.look.codes`, kw: "item codes sku رموز" },
  { id: "invoice.prefix", section: "invoices", card: "invoices", title: `${S}.invoices.prefix`, kw: "invoice number prefix KF رقم الفاتورة" },
  // Restaurant mode
  { id: "restaurant.master", section: "restaurant", card: "restaurant", title: `${R}.master`, kw: "restaurant mode food cafe مطعم" },
  { id: "restaurant.addons", section: "restaurant", card: "restaurant", title: `${R}.sw.addons`, kw: "add-ons extras إضافات", only: "restaurant" },
  { id: "restaurant.badges", section: "restaurant", card: "restaurant", title: `${R}.sw.badges`, kw: "spicy vegan badges حار نباتي", only: "restaurant" },
  { id: "restaurant.deals", section: "restaurant", card: "restaurant", title: `${R}.sw.deals`, kw: "meal deals combo وجبة", only: "restaurant" },
  { id: "restaurant.hours-ordering", section: "restaurant", card: "restaurant", title: `${R}.sw.hoursOrdering`, kw: "opening hours orders ساعات", only: "restaurant" },
  { id: "restaurant.closed-mode", section: "restaurant", card: "restaurant", title: `${R}.sw.closedMode`, kw: "closed orders later مسكر", only: "restaurant" },
  { id: "restaurant.later", section: "restaurant", card: "restaurant", title: `${R}.sw.later`, kw: "schedule order later slots طلب لاحقاً", only: "restaurant" },
  { id: "restaurant.dine-in", section: "restaurant", card: "restaurant", title: `${R}.sw.dineIn`, kw: "dine in table qr طاولة", only: "restaurant" },
  { id: "restaurant.dine-in-no-qr", section: "restaurant", card: "restaurant", title: `${R}.sw.dineInNoQr`, kw: "table number without qr رقم الطاولة", only: "restaurant" },
  { id: "restaurant.table-ok-first", section: "restaurant", card: "restaurant", title: "backoffice.tables.settings.okFirst", kw: "approve first round table موافقة", only: "restaurant" },
  { id: "restaurant.kitchen-screen", section: "restaurant", card: "restaurant", title: `${R}.sw.kitchenScreen`, kw: "kitchen screen شاشة المطبخ", only: "restaurant" },
  { id: "restaurant.kitchen-sound", section: "restaurant", card: "restaurant", title: `${R}.sw.kitchenSound`, kw: "sound bell صوت", only: "restaurant" },
  { id: "restaurant.kitchen-print", section: "restaurant", card: "restaurant", title: `${R}.sw.kitchenPrint`, kw: "print ticket طباعة", only: "restaurant" },
  { id: "restaurant.book-button", section: "restaurant", card: "restaurant", title: `${R}.sw.bookButton`, kw: "book a table reservation حجز طاولة", only: "restaurant" },
  { id: "restaurant.upsells", section: "restaurant", card: "restaurant", title: `${R}.sw.upsells`, kw: "upsell suggestions complete your meal اقتراحات", only: "restaurant" },
];

/** The WhatsApp messages: one field per template (`find={\`whatsapp.${key}\`}` in order-sections.tsx). */
const TEMPLATES: SearchEntry[] = TEMPLATE_KEYS.map((k) => ({
  id: `whatsapp.${k}`, section: "whatsapp", card: "whatsapp", title: `${S}.templates.${k}`, kw: "whatsapp message text رسالة واتساب",
}));

export const SEARCH_ENTRIES: SearchEntry[] = [...CARDS, ...FIELDS, ...TEMPLATES];
/** Field names written as a template in the source (checked by the test with TEMPLATE_KEYS). */
export const DYNAMIC_FINDS = ["whatsapp."];

export function findEntry(id: string): SearchEntry | null {
  return SEARCH_ENTRIES.find((e) => e.id === id) ?? null;
}
