/**
 * Settings validation — the SAME rules run in the browser (instant
 * feedback) and in the server actions (the real check). The database has
 * its own checks too (see migration 20261128160000_settings_page.sql).
 *
 * Every validator returns { value, errors }: `value` is the cleaned data
 * ready to save, `errors` maps a field name to a message (empty = OK).
 */
import { fill, t } from "@/lib/i18n";
import { normalizeLebaneseCallNumber, normalizeLebanesePhone } from "@/lib/phone";
import { isDirectionsLink } from "@/lib/storefront/directions";
import { hoursProblems, parseHours, type Hours } from "@/lib/storefront/hours";
import { isShopType } from "@/lib/storefront/shopTypes";
import { isLang, type Localized } from "@/lib/i18n/owner-text";
import { hasHtmlTag, isSafeLink } from "@/lib/storefront/safety";

const s = t.backoffice.settings;
export type FieldErrors = Record<string, string>;
type Result<T> = { value: T; errors: FieldErrors };

// ---------------------------------------------------------------- helpers
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const bool = (v: unknown): boolean => v === true;
/** Trimmed text, or null when empty. */
const optText = (v: unknown): string | null => str(v).trim() || null;

function maxLen(errors: FieldErrors, field: string, value: string | null, max: number) {
  if (value && value.length > max) errors[field] = fill(s.errors.tooLong, { max });
}

/** "15", "15.5", "15.50" → 15.5; "" → null; anything else → NaN. */
export function parseMoney(input: unknown): number | null {
  const text = typeof input === "number" ? String(input) : str(input).trim().replace(",", ".");
  if (text === "") return null;
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) return NaN;
  return Number(text);
}

function money(
  errors: FieldErrors,
  field: string,
  input: unknown,
  { min, max, required }: { min: number; max: number; required: boolean },
): number | null {
  const n = parseMoney(input);
  if (n === null) {
    if (required) errors[field] = s.errors.required;
    return null;
  }
  if (Number.isNaN(n)) errors[field] = s.errors.money;
  else if (n < min || n > max) errors[field] = fill(s.errors.moneyRange, { min, max });
  return Number.isNaN(n) ? null : n;
}

function wholeNumber(errors: FieldErrors, field: string, input: unknown, min: number, max: number): number {
  const text = typeof input === "number" ? String(input) : str(input).trim();
  const n = /^\d{1,4}$/.test(text) ? Number(text) : NaN;
  if (Number.isNaN(n) || n < min || n > max) errors[field] = fill(s.errors.wholeNumber, { min, max });
  return Number.isNaN(n) ? min : n;
}

export const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const INSTAGRAM_RE = /^[A-Za-z0-9._]{1,30}$/;
export const FACEBOOK_RE = /^https:\/\/(www\.|m\.|web\.)?(facebook\.com|fb\.com)\/\S{1,170}$/;
export const PREFIX_RE = /^[A-Z0-9]{2,5}$/;

/** "@kefada.lb" or "https://instagram.com/kefada.lb/" → "kefada.lb". */
export function cleanInstagram(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
    .replace(/^@/, "")
    .replace(/[/?#].*$/, "");
}

/** "facebook.com/page" → "https://facebook.com/page". */
export function cleanFacebook(input: string): string {
  const v = input.trim();
  if (!v) return "";
  if (/^http:\/\//i.test(v)) return "https://" + v.slice(7);
  if (/^(www\.|m\.|web\.)?(facebook\.com|fb\.com)\//i.test(v)) return "https://" + v;
  return v;
}

// ---------------------------------------------------------------- sections
export type ProfileInput = {
  name: string;
  tagline: string;
  heroText: string;
  whatsapp: string;
};
export type ProfileValue = {
  name: string;
  tagline: string | null;
  hero_text: string | null;
  whatsapp_number: string | null;
};

export function validateProfile(input: Partial<ProfileInput>): Result<ProfileValue> {
  const errors: FieldErrors = {};
  const name = str(input.name).trim();
  if (name.length < 1 || name.length > 100) errors.name = s.profile.errors.name;
  const tagline = optText(input.tagline);
  maxLen(errors, "tagline", tagline, 80);
  const hero = optText(input.heroText);
  maxLen(errors, "heroText", hero, 300);

  let whatsapp: string | null = null;
  if (str(input.whatsapp).trim()) {
    whatsapp = normalizeLebanesePhone(str(input.whatsapp));
    if (!whatsapp) errors.whatsapp = s.profile.errors.whatsapp;
  }

  return {
    value: {
      name,
      tagline,
      hero_text: hero,
      whatsapp_number: whatsapp,
    },
    errors,
  };
}

export function validateLinkPreview(input: { description?: string }): Result<{ description: string | null }> {
  const errors: FieldErrors = {};
  const description = optText(input.description);
  maxLen(errors, "description", description, 160);
  return { value: { description }, errors };
}

export type OrderingInput = { acceptingOrders: boolean; closedMessage: string; minOrder: string; maxPieces: string; exchangeDays?: string; backInStockOn?: boolean };
export function validateOrdering(input: Partial<OrderingInput>) {
  const errors: FieldErrors = {};
  const closed = optText(input.closedMessage);
  maxLen(errors, "closedMessage", closed, 200);
  const min = money(errors, "minOrder", input.minOrder, { min: 0.01, max: 100000, required: false });
  const maxPieces = wholeNumber(errors, "maxPieces", input.maxPieces, 1, 50);
  // Exchange days: empty = no limit (left out = unchanged).
  const ex = input.exchangeDays === undefined ? undefined : str(input.exchangeDays).trim() === "" ? null : wholeNumber(errors, "exchangeDays", input.exchangeDays, 1, 365);
  return {
    value: { accepting_orders: bool(input.acceptingOrders), closed_message: closed, min_order_amount: min, max_pieces: maxPieces, ...(ex === undefined ? {} : { exchange_days: ex }),
             ...(input.backInStockOn === undefined ? {} : { back_in_stock_on: bool(input.backInStockOn) }) },
    errors,
  };
}

/** One own delivery area as the form edits it (English name; texts for numbers). */
export type AreaInput = { id: string | null; name: string; fee: string; minOrder: string; freeOver: string; extraMinutes: string; visible: boolean };
export const AREAS_MAX = 50;
export const AREA_NAME_MAX = 40;

export type DeliveryInput = {
  deliveryOn: boolean;
  /** Where the shop delivers: by governorate (fixed / per governorate) or its own areas. */
  where: "lebanon" | "areas";
  areas: AreaInput[];
  areasWhatsappOn: boolean;
  mode: "fixed" | "governorate";
  fixedFee: string;
  fees: Record<string, string>;
  freeOn: boolean;
  freeAbove: string;
  deliveryNote: string;
  pickupOn: boolean;
  pickupNote: string;
  /** Who delivers: the list fields are the OWN drivers' list, checked only for "own". */
  deliveryBy?: "company" | "own" | "both";
  /** Customers see the own list (own drivers, or no Main company yet): its fields are checked + saved. */
  ownList?: boolean;
  /** Company price lists only: the fee the company keeps for a returned parcel. */
  returnFee?: string;
};
export function validateDelivery(input: Partial<DeliveryInput>, governorates: string[]) {
  const errors: FieldErrors = {};
  const deliveryOn = bool(input.deliveryOn);
  const pickupOn = bool(input.pickupOn);
  if (!deliveryOn && !pickupOn) errors.form = s.delivery.errors.bothOff;
  const own = input.where === "areas";
  const mode = own ? "areas" : input.mode === "governorate" ? "governorate" : "fixed";
  // The price fields here are the own drivers' list: checked when the shop delivers itself.
  const checkList = deliveryOn && (input.ownList ?? (input.deliveryBy ?? "own") === "own");

  const fixed = money(errors, "fixedFee", input.fixedFee, { min: 0, max: 1000, required: checkList && mode === "fixed" });

  // Own areas: name, fee, optional minimum / free over / extra minutes.
  const list = Array.isArray(input.areas) ? input.areas.slice(0, AREAS_MAX + 1) : [];
  if (list.length > AREAS_MAX) errors.areas = fill(s.delivery.errors.areasMax, { max: AREAS_MAX });
  const areas = list.slice(0, AREAS_MAX).map((a, i) => {
    const name = str(a?.name).trim();
    if (!name) errors[`area:${i}:name`] = s.delivery.errors.areaName;
    else if (name.length > AREA_NAME_MAX) errors[`area:${i}:name`] = fill(s.errors.tooLong, { max: AREA_NAME_MAX });
    else if (/<\s*\/?\s*[A-Za-z!]/.test(name)) errors[`area:${i}:name`] = s.delivery.errors.areaHtml;
    const fee = money(errors, `area:${i}:fee`, a?.fee, { min: 0, max: 1000, required: true });
    const minOrder = money(errors, `area:${i}:minOrder`, a?.minOrder, { min: 0.01, max: 100000, required: false });
    const freeOver = money(errors, `area:${i}:freeOver`, a?.freeOver, { min: 0.01, max: 100000, required: false });
    const extraText = str(a?.extraMinutes).trim();
    const extra = extraText === "" ? 0 : wholeNumber(errors, `area:${i}:extraMinutes`, extraText, 0, 180);
    return {
      id: typeof a?.id === "string" && /^[0-9a-f-]{36}$/i.test(a.id) ? a.id : null,
      name: { en: name },
      fee: fee ?? 0,
      min_order: minOrder,
      free_over: freeOver,
      extra_minutes: extra,
      visible: a?.visible !== false,
    };
  });
  if (checkList && own && !areas.some((a) => a.visible) && !errors.areas) errors.areas = s.delivery.errors.noArea;
  const fees: Record<string, number | null> = {};
  for (const g of governorates) {
    const n = parseMoney(input.fees?.[g] ?? "");
    if (n !== null && (Number.isNaN(n) || n > 1000)) errors[`fee:${g}`] = s.delivery.errors.fee;
    fees[g] = n === null || Number.isNaN(n) ? null : n;
  }
  if (checkList && !own && mode === "governorate" && Object.values(fees).every((f) => f === null) && !Object.keys(errors).some((k) => k.startsWith("fee:"))) {
    errors.fees = s.delivery.errors.noGovFee;
  }

  const freeOn = bool(input.freeOn);
  const freeAbove = money(errors, "freeAbove", input.freeAbove, { min: 0.01, max: 100000, required: freeOn });
  if (freeOn && freeAbove === null && !errors.freeAbove) errors.freeAbove = s.delivery.errors.freeAbove;

  const deliveryNote = optText(input.deliveryNote);
  maxLen(errors, "deliveryNote", deliveryNote, 160);
  const pickupNote = optText(input.pickupNote);
  maxLen(errors, "pickupNote", pickupNote, 160);

  return {
    value: {
      p_delivery_on: deliveryOn,
      p_delivery_mode: mode,
      p_delivery_fixed: fixed ?? 0,
      p_fees: fees,
      p_free_delivery_on: freeOn,
      p_free_delivery_above: freeAbove,
      p_delivery_note: deliveryNote,
      p_pickup_on: pickupOn,
      p_pickup_note: pickupNote,
      p_areas: areas,
      p_areas_whatsapp_on: input.areasWhatsappOn !== false,
    },
    errors,
  };
}

/** One price list (a company's, or the own drivers'): the data for price_list_save. */
export function validatePriceList(input: Partial<DeliveryInput>, governorates: string[], company: boolean) {
  const r = validateDelivery({ ...input, deliveryOn: true, pickupOn: true, deliveryBy: "own", ownList: true }, governorates);
  const errors: FieldErrors = { ...r.errors };
  delete errors.form;
  delete errors.deliveryNote;
  delete errors.pickupNote;
  const returnFee = company ? money(errors, "returnFee", input.returnFee, { min: 0, max: 1000, required: false }) : null;
  return {
    value: {
      mode: r.value.p_delivery_mode,
      fixed_fee: r.value.p_delivery_fixed,
      fees: r.value.p_fees,
      free_on: r.value.p_free_delivery_on,
      free_above: r.value.p_free_delivery_above,
      areas: r.value.p_areas,
      return_fee: returnFee,
    },
    errors,
  };
}

export function validateProductPage(input: { descriptionOn?: boolean; lowStockAt?: string }) {
  const errors: FieldErrors = {};
  const low = wholeNumber(errors, "lowStockAt", input.lowStockAt, 0, 99);
  return { value: { description_on: bool(input.descriptionOn), low_stock_at: low }, errors };
}

export function validatePolicy(input: { policyOn?: boolean; policyText?: string }) {
  const errors: FieldErrors = {};
  const text = optText(input.policyText);
  maxLen(errors, "policyText", text, 1000);
  if (bool(input.policyOn) && !text) errors.policyText = s.policy.errors.text;
  return { value: { policy_on: bool(input.policyOn), policy_text: text }, errors };
}

export function validateReviews(input: { reviewsOn?: boolean; needApproval?: boolean }) {
  return {
    value: { reviews_on: bool(input.reviewsOn), reviews_need_approval: bool(input.needApproval) },
    errors: {} as FieldErrors,
  };
}

export type DepositInput = { depositOn: boolean; type: "fixed" | "delivery_fee"; amount: string; instructions: string };
export function validateDeposits(input: Partial<DepositInput>) {
  const errors: FieldErrors = {};
  const on = bool(input.depositOn);
  const type = input.type === "delivery_fee" ? "delivery_fee" : "fixed";
  const amount = money(errors, "amount", input.amount, { min: 0.01, max: 10000, required: on && type === "fixed" });
  if (errors.amount) errors.amount = s.deposits.errors.amount;
  const instructions = optText(input.instructions);
  maxLen(errors, "instructions", instructions, 300);
  if (on && !instructions) errors.instructions = s.deposits.errors.instructions;
  return {
    value: { deposit_on: on, deposit_type: type, deposit_amount: amount, deposit_instructions: instructions },
    errors,
  };
}

export type WhishInput = { whishOn: boolean; name: string; number: string; note: string; minutes: number | string; itemsOnly: boolean };
export const WHISH_MINUTES = [15, 20, 30, 45, 60, 90, 120] as const;
export function validateWhish(input: Partial<WhishInput>) {
  const errors: FieldErrors = {};
  const on = bool(input.whishOn);
  const name = optText(input.name);
  const note = optText(input.note);
  const rawNumber = str(input.number).trim();
  const number = rawNumber ? normalizeLebanesePhone(rawNumber) : null;
  const minutes = Number(input.minutes);
  if (name && (name.length > 60 || hasHtmlTag(name))) errors.name = s.whish.errors.name;
  if (on && !name) errors.name = s.whish.errors.name;
  if ((rawNumber && !number) || (on && !number)) errors.number = s.whish.errors.number;
  maxLen(errors, "note", note, 300);
  if (note && hasHtmlTag(note)) errors.note = s.errors.html;
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 120) errors.minutes = s.whish.errors.minutes;
  return {
    value: { whish_on: on, whish_name: name, whish_number: number, whish_note: note, whish_minutes: minutes, whish_items_only: input.itemsOnly === undefined ? true : bool(input.itemsOnly) },
    errors,
  };
}

export type TemplateKey = "confirm" | "deposit" | "whish" | "onway_own" | "onway_company" | "review";
export const TEMPLATE_KEYS: TemplateKey[] = ["confirm", "deposit", "whish", "onway_own", "onway_company", "review"];
/** Template → its column in shop_private_settings (null there = the default text). */
export const TEMPLATE_COLUMNS: Record<TemplateKey, string> = {
  confirm: "wa_confirm_template",
  deposit: "wa_deposit_template",
  whish: "wa_whish_template",
  onway_own: "wa_onway_template",
  onway_company: "wa_onway_company_template",
  review: "wa_review_template",
};
export function validateTemplates(input: Partial<Record<TemplateKey, string>>) {
  const errors: FieldErrors = {};
  const out: Record<string, string | null> = {};
  for (const key of TEMPLATE_KEYS) {
    const text = str(input[key]).replace(/\r\n/g, "\n").trim();
    if (!text) errors[key] = s.templates.empty;
    maxLen(errors, key, text, 1000);
    // Same as the default → store nothing (null = default, so later
    // improvements to the default text reach this shop too).
    out[key] = text === s.templates.defaults[key] ? null : text || null;
  }
  return {
    value: Object.fromEntries(TEMPLATE_KEYS.map((k) => [TEMPLATE_COLUMNS[k], out[k]])) as Record<string, string | null>,
    errors,
  };
}

export function validateEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email);
}

export function validateNotifications(input: { emailEnabled?: boolean; emails?: unknown }) {
  const errors: FieldErrors = {};
  const emails = Array.isArray(input.emails) ? input.emails.map((e) => str(e).trim()).filter(Boolean) : [];
  if (emails.length > 3) errors.emails = s.notifications.errors.max;
  else if (emails.some((e) => !validateEmail(e))) errors.emails = s.notifications.errors.email;
  else if (new Set(emails.map((e) => e.toLowerCase())).size !== emails.length) errors.emails = s.notifications.errors.duplicate;
  else if (bool(input.emailEnabled) && emails.length === 0) errors.emails = s.notifications.errors.needOne;
  return { value: { email_enabled: bool(input.emailEnabled), order_emails: emails }, errors };
}

export function validatePrefix(input: { prefix?: string }) {
  const errors: FieldErrors = {};
  const prefix = str(input.prefix).trim().toUpperCase();
  if (!PREFIX_RE.test(prefix)) errors.prefix = s.invoices.errors.prefix;
  return { value: { invoice_prefix: prefix }, errors };
}

/** Settings → Invoices → "Your invoice" (Step 13): tagline (= shops.tagline), policy (English edited; others kept), codes. */
export function validateInvoiceLook(input: { tagline?: string; policy?: Localized | null; showCodes?: boolean }) {
  const errors: FieldErrors = {};
  const L = s.invoices.look.errors;
  const tagline = optText(input.tagline);
  if (tagline && tagline.length > 80) errors.tagline = L.tagline;
  const raw = input.policy && typeof input.policy === "object" ? input.policy : null;
  const policy: Localized = {};
  for (const k of ["en", "ar", "fr"] as const) {
    const v = raw && typeof raw[k] === "string" ? raw[k]!.trim() : "";
    if (!v) continue;
    if (v.length > 1200 || hasHtmlTag(v)) errors.policy = L.policy;
    policy[k] = v;
  }
  return {
    value: { tagline, invoice_policy: Object.keys(policy).length > 0 ? policy : null, invoice_show_codes: input.showCodes !== false },
    errors,
  };
}

export function validateLabelName(name: string, others: string[]): string | null {
  const v = name.trim();
  if (v.length < 1 || v.length > 50) return s.lists.errors.name;
  if (others.some((o) => o.toLowerCase() === v.toLowerCase())) return s.lists.errors.duplicate;
  return null;
}

export type PresetInput = { name: string; values: string[] };
export function validatePresets(input: unknown) {
  const errors: FieldErrors = {};
  const list: PresetInput[] = Array.isArray(input)
    ? input.slice(0, 31).map((p) => ({
        name: str((p as PresetInput)?.name).trim(),
        values: Array.isArray((p as PresetInput)?.values) ? (p as PresetInput).values.map((v) => str(v).trim()) : [],
      }))
    : [];
  if (list.length > 30) errors.form = s.presets.errors.tooMany;
  const names = new Set<string>();
  list.forEach((p, i) => {
    if (p.name.length < 1 || p.name.length > 50) errors[`name:${i}`] = s.presets.errors.name;
    else if (names.has(p.name.toLowerCase())) errors[`name:${i}`] = s.presets.errors.duplicateName;
    names.add(p.name.toLowerCase());
    if (p.values.length === 0) errors[`values:${i}`] = s.presets.errors.noValues;
    else if (p.values.length > 50) errors[`values:${i}`] = s.presets.errors.tooManyValues;
    else if (p.values.some((v) => v.length < 1 || v.length > 50)) errors[`values:${i}`] = s.presets.errors.value;
    else if (new Set(p.values.map((v) => v.toLowerCase())).size !== p.values.length)
      errors[`values:${i}`] = s.presets.errors.duplicateValue;
  });
  return { value: list, errors };
}

export function validatePasswordChange(input: { current?: string; next?: string; repeat?: string }) {
  const errors: FieldErrors = {};
  const a = s.account.errors;
  const current = str(input.current);
  const next = str(input.next);
  if (!current) errors.current = s.errors.required;
  if (next.length < 8) errors.next = a.short;
  else if (next.length > 72) errors.next = fill(s.errors.tooLong, { max: 72 });
  else if (next === current) errors.next = a.same;
  if (str(input.repeat) !== next) errors.repeat = a.mismatch;
  return { value: { current, next }, errors };
}

// ---------------------------------------------------- Step 10.1 settings
/** A per-language text field, checked (all languages; forms edit English). */
function localizedField(errors: FieldErrors, field: string, input: unknown, max: number): Localized | null {
  const obj = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: Localized = {};
  for (const lang of ["en", "ar", "fr"] as const) {
    const text = typeof obj[lang] === "string" ? (obj[lang] as string).trim() : "";
    if (!text) continue;
    if (text.length > max) errors[field] = fill(s.errors.tooLong, { max });
    else if (hasHtmlTag(text)) errors[field] = s.errors.html;
    out[lang] = text;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export type CheckoutOptionsInput = {
  giftWrapOn: boolean;
  giftWrapPrice: string;
  giftWrapLabel: Localized | null;
  giftMessageOn: boolean;
  dayChoiceOn: boolean;
  dayTodayUntil: string; // "none" or "0".."24"
  dayMaxAhead: string;
  landmarkOn: boolean;
};
export function validateCheckoutOptions(input: Partial<CheckoutOptionsInput>) {
  const errors: FieldErrors = {};
  const price = money(errors, "giftWrapPrice", input.giftWrapPrice, { min: 0, max: 1000, required: bool(input.giftWrapOn) });
  const label = localizedField(errors, "giftWrapLabel", input.giftWrapLabel, 40);
  const until = str(input.dayTodayUntil) === "none" ? null : wholeNumber(errors, "dayTodayUntil", input.dayTodayUntil, 0, 24);
  const maxAhead = wholeNumber(errors, "dayMaxAhead", input.dayMaxAhead, 1, 60);
  return {
    value: {
      gift_wrap_on: bool(input.giftWrapOn),
      gift_wrap_price: price ?? 0,
      gift_wrap_label: label,
      gift_message_on: bool(input.giftMessageOn),
      day_choice_on: bool(input.dayChoiceOn),
      day_today_until: until,
      day_max_ahead: maxAhead,
      landmark_on: bool(input.landmarkOn),
    },
    errors,
  };
}

export type TaxesInput = { tvaOn: boolean; tvaRate: string; tvaIncluded: boolean; tvaOnDelivery: boolean; tvaNumber: string };
/** Settings → Taxes (owners). Rate 0–30 %, TVA number up to 40 characters, no HTML. */
export function validateTaxes(input: Partial<TaxesInput>) {
  const errors: FieldErrors = {};
  const raw = str(input.tvaRate).replace(",", ".").replace("%", "").trim();
  const rate = Number(raw);
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(raw) || rate < 0 || rate > 30) errors.tvaRate = t.backoffice.settings.taxes.rateError;
  const number = str(input.tvaNumber).trim();
  if (number.length > 40 || /<\/?[a-z!]/i.test(number)) errors.tvaNumber = t.backoffice.settings.taxes.numberError;
  return {
    value: {
      tva_on: bool(input.tvaOn),
      tva_rate: errors.tvaRate ? 11 : rate,
      tva_included: input.tvaIncluded !== false,
      tva_on_delivery: input.tvaOnDelivery !== false,
      tva_number: number || null,
    },
    errors,
  };
}

export type ShopInfoInput = {
  aboutText: Localized | null;
  contactText: Localized | null;
  whatsappFloatOn: boolean;
  lbpOn: boolean;
  lbpRate: string;
  languages: string[];
  defaultLanguage: string;
  mapsUrl: string;
  shopType: string;
  callNumber: string;
  tiktok: string;
  xHandle: string;
  addressText: Localized | null;
  hours: Hours;
  instagram: string;
  facebook: string;
};
export function validateShopInfo(input: Partial<ShopInfoInput>) {
  const errors: FieldErrors = {};
  const about = localizedField(errors, "aboutText", input.aboutText, 2000);
  const contact = localizedField(errors, "contactText", input.contactText, 1000);
  const lbpOn = bool(input.lbpOn);
  const rateText = str(input.lbpRate).trim().replace(/[ ,]/g, "");
  let rate: number | null = null;
  if (rateText) {
    rate = /^\d{1,8}(\.\d{1,2})?$/.test(rateText) ? Number(rateText) : NaN;
    if (Number.isNaN(rate) || rate <= 0 || rate > 10000000) {
      errors.lbpRate = s.shopInfo.errors.rate;
      rate = null;
    }
  } else if (lbpOn) {
    errors.lbpRate = s.shopInfo.errors.rate;
  }
  const maps = str(input.mapsUrl).trim() || null;
  if (maps && (!isDirectionsLink(maps) || !isSafeLink(maps))) errors.mapsUrl = s.shopInfo.errors.maps;
  const shopType = isShopType(input.shopType) ? input.shopType : null;
  if (!shopType) errors.shopType = s.shopInfo.errors.shopType;
  let callNumber: string | null = null;
  if (str(input.callNumber).trim()) {
    callNumber = normalizeLebaneseCallNumber(str(input.callNumber));
    if (!callNumber) errors.callNumber = s.shopInfo.errors.callNumber;
  }
  // Social links (all four live here, Step 10.4)
  const instagram = cleanInstagram(str(input.instagram)) || null;
  if (instagram && !INSTAGRAM_RE.test(instagram)) errors.instagram = s.profile.errors.instagram;
  const facebook = cleanFacebook(str(input.facebook)) || null;
  if (facebook && !FACEBOOK_RE.test(facebook)) errors.facebook = s.profile.errors.facebook;
  const tiktok = str(input.tiktok).trim().replace(/^@/, "") || null;
  if (tiktok && !/^[A-Za-z0-9._]{2,24}$/.test(tiktok)) errors.tiktok = s.shopInfo.errors.tiktok;
  const xHandle = str(input.xHandle).trim().replace(/^@/, "") || null;
  if (xHandle && !/^[A-Za-z0-9_]{1,15}$/.test(xHandle)) errors.xHandle = s.shopInfo.errors.x;
  const address = localizedField(errors, "addressText", input.addressText, 300);
  const hoursIn: Hours = input.hours && typeof input.hours === "object" ? input.hours : {};
  const hp = hoursProblems(hoursIn);
  for (const [day, p] of Object.entries(hp)) errors[`hours.${day}`] = p === "same" ? s.shopInfo.errors.hoursSame : p === "order" ? s.shopInfo.errors.hoursOrder : s.shopInfo.errors.hoursTime;
  const hours = Object.keys(hp).length ? null : parseHours(hoursIn);
  const langs = Array.isArray(input.languages) ? [...new Set(input.languages.filter(isLang))] : [];
  if (langs.length === 0) errors.languages = s.shopInfo.errors.languages;
  const def = isLang(input.defaultLanguage) && langs.includes(input.defaultLanguage) ? input.defaultLanguage : null;
  if (!def) errors.defaultLanguage = s.shopInfo.errors.defaultLanguage;
  return {
    value: {
      about_text: about,
      contact_text: contact,
      whatsapp_float_on: bool(input.whatsappFloatOn),
      lbp_on: lbpOn,
      lbp_rate: rate,
      maps_url: errors.mapsUrl ? null : maps,
      shop_type: shopType ?? "other",
      call_number: callNumber,
      instagram,
      facebook,
      tiktok,
      x_handle: xHandle,
      address_text: address,
      hours,
      languages: (["en", "ar", "fr"] as const).filter((l) => langs.includes(l)), // always en, ar, fr order
      default_language: def ?? "en",
    },
    errors,
  };
}

export const hasErrors = (e: FieldErrors) => Object.keys(e).length > 0;
