"use server";

import { validatePartners, type PartnerKind } from "@/lib/orders/partners";
import { isDeliveryBy } from "@/lib/orders/stages";
import { linkBioProblems, readLinkBio } from "@/lib/storefront/link-bio";
import { cleanSizeGuide, readSizeGuide, sizeGuideProblems } from "@/lib/storefront/size-guide";
import { readFocus } from "@/lib/storefront/section-types";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { refresh } from "next/cache";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { SHOP_ASSETS_BUCKET } from "@/lib/storefront/photos";
import type { SaveResult } from "@/lib/settings/types";
import {
  hasErrors,
  validateDelivery,
  validatePriceList,
  validateDeposits,
  validateWhish,
  validateLabelName,
  validateLinkPreview,
  validateNotifications,
  validateOrdering,
  validatePasswordChange,
  validatePolicy,
  validatePrefix,
  validateInvoiceLook,
  validatePresets,
  validateProductPage,
  validateProfile,
  validateReviews,
  validateTemplates,
  validateCheckoutOptions,
  validateTaxes,
  validateShopInfo,
  type FieldErrors,
} from "@/lib/settings/validate";

/*
 * Every action here:
 *   1. finds the logged-in user's CURRENT shop on the server (never trusts
 *      a shop id sent by the browser) and refuses if they're not its OWNER;
 *   2. validates the input with the same rules as the form;
 *   3. saves with the user's own session — the database (RLS + checks)
 *      blocks non-owners and bad values a second time.
 */

const s = t.backoffice.settings;
type Owner = { supabase: Awaited<ReturnType<typeof createClient>>; shopId: string };

async function requireOwner(): Promise<Owner | null> {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return null;
  return { supabase: await createClient(), shopId: ctx.current.id };
}

const NOT_OWNER: SaveResult = { ok: false, error: s.errors.notOwner };
const invalid = (fieldErrors: FieldErrors): SaveResult => ({
  ok: false,
  error: fieldErrors.form ?? s.errors.fixFields,
  fieldErrors,
});

/** Friendly text for a database error (our own function messages are friendly). */
function dbError(error: { code?: string; message: string }): SaveResult {
  console.error("[settings]", error.code, error.message);
  if (error.code === "42501") return NOT_OWNER;
  const own = error.code === "23514" || error.code === "23505" || error.code === "22023";
  if (own && !/violates|duplicate key/i.test(error.message)) return { ok: false, error: error.message };
  return { ok: false, error: s.errors.generic };
}

async function updateTable(
  table: "shops" | "shop_private_settings" | "shop_notification_settings",
  values: Record<string, unknown>,
): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { supabase, shopId } = owner;
  const query = supabase.from(table).update(values);
  const { data, error } = await (table === "shops" ? query.eq("id", shopId) : query.eq("shop_id", shopId)).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER; // RLS changed nothing
  refresh();
  return { ok: true };
}

function validated<T extends Record<string, unknown>>(r: { value: T; errors: FieldErrors }) {
  return hasErrors(r.errors) ? null : r.value;
}

// ------------------------------------------------------------- sections
export async function saveProfileAction(input: unknown): Promise<SaveResult> {
  const r = validateProfile((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveLinkPreviewAction(input: unknown): Promise<SaveResult> {
  const r = validateLinkPreview((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveOrderingAction(input: unknown): Promise<SaveResult> {
  const r = validateOrdering((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveProductPageAction(input: unknown): Promise<SaveResult> {
  const r = validateProductPage((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function savePolicyAction(input: unknown): Promise<SaveResult> {
  const r = validatePolicy((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveReviewsAction(input: unknown): Promise<SaveResult> {
  const r = validateReviews((input ?? {}) as never);
  return updateTable("shops", r.value);
}

export async function saveDepositsAction(input: unknown): Promise<SaveResult> {
  const r = validateDeposits((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shop_private_settings", v) : invalid(r.errors);
}

/** Settings → Delivery: the delivery companies or the drivers (whole list, in order). */
export async function savePartnersAction(kind: PartnerKind, rows: unknown): Promise<SaveResult> {
  if (kind !== "company" && kind !== "driver") return { ok: false, error: s.errors.generic };
  const r = validatePartners(kind, rows);
  if ("error" in r) return { ok: false, error: r.error };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { error } = await owner.supabase.rpc("save_delivery_partners", { p_shop_id: owner.shopId, p_kind: kind, p_list: r.value });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

export async function saveWhishAction(input: unknown): Promise<SaveResult> {
  const r = validateWhish((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveTemplatesAction(input: unknown): Promise<SaveResult> {
  const r = validateTemplates((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shop_private_settings", v) : invalid(r.errors);
}

export async function savePrefixAction(input: unknown): Promise<SaveResult> {
  const r = validatePrefix((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shop_private_settings", v) : invalid(r.errors);
}

/** Settings → Invoices → "Your invoice" (right invoice_settings_edit: today owners, like the rest of Settings). */
export async function saveInvoiceLookAction(input: unknown): Promise<SaveResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "invoice_settings_edit")) return NOT_OWNER;
  const r = validateInvoiceLook((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveNotificationsAction(input: unknown): Promise<SaveResult> {
  const r = validateNotifications((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shop_notification_settings", v) : invalid(r.errors);
}

export async function saveDeliveryAction(input: unknown): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  return saveDeliveryBasics(owner, input);
}

/**
 * Settings → Delivery, ONE "Save changes": who delivers + own fees + notes + pickup, and (only when
 * changed) the companies' and drivers' details. Everything is checked before anything is saved.
 */
export async function saveDeliveryPageAction(input: unknown): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const x = (input ?? {}) as { companies?: unknown; drivers?: unknown };
  const companies = x.companies == null ? null : validatePartners("company", x.companies);
  const drivers = x.drivers == null ? null : validatePartners("driver", x.drivers);
  if (companies && "error" in companies) return { ok: false, error: companies.error };
  if (drivers && "error" in drivers) return { ok: false, error: drivers.error };
  for (const [kind, r] of [["company", companies], ["driver", drivers]] as const) {
    if (!r) continue;
    const { error } = await owner.supabase.rpc("save_delivery_partners", { p_shop_id: owner.shopId, p_kind: kind, p_list: r.value });
    if (error) return dbError(error);
  }
  return saveDeliveryBasics(owner, input);
}

/**
 * "Add a company" / "Add a driver" (its own small form, saved at once): added to the list AS SAVED
 * (other unsaved edits on the page stay unsaved). A hidden one with the same name comes back. A new
 * company's price list starts as a copy of what customers pay now (database trigger).
 */
export async function addPartnerAction(kind: PartnerKind, row: unknown): Promise<SaveResult & { id?: string }> {
  if (kind !== "company" && kind !== "driver") return { ok: false, error: s.errors.generic };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const table = kind === "company" ? "delivery_companies" : "delivery_drivers";
  const { data: saved } = await owner.supabase.from(table).select("id, name, phone, note, active").eq("shop_id", owner.shopId).order("position");
  const list: { id: string | null; name: string; phone: string; note: string; active: boolean }[] = ((saved ?? []) as { id: string; name: string; phone: string | null; note: string | null; active: boolean }[])
    .map((p) => ({ id: p.id, name: p.name, phone: p.phone ?? "", note: p.note ?? "", active: p.active }));
  const add = (row ?? {}) as { name?: unknown; phone?: unknown; note?: unknown };
  const name = typeof add.name === "string" ? add.name.trim() : "";
  const fresh = { id: null as string | null, name, phone: typeof add.phone === "string" ? add.phone : "", note: typeof add.note === "string" ? add.note : "", active: true };
  const same = list.findIndex((p) => p.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (same >= 0 && list[same].active) return { ok: false, error: t.backoffice.live.partners.duplicate };
  if (same >= 0) list[same] = { ...fresh, id: list[same].id };
  else list.push(fresh);
  const r = validatePartners(kind, list);
  if ("error" in r) return { ok: false, error: r.error };
  const { error } = await owner.supabase.rpc("save_delivery_partners", { p_shop_id: owner.shopId, p_kind: kind, p_list: r.value });
  if (error) return dbError(error);
  const { data: made } = await owner.supabase.from(table).select("id").eq("shop_id", owner.shopId).eq("name", name).maybeSingle();
  refresh();
  return { ok: true, id: (made as { id?: string } | null)?.id };
}

async function saveDeliveryBasics(owner: Owner, input: unknown): Promise<SaveResult> {
  const { supabase, shopId } = owner;
  const by = (input as { deliveryBy?: unknown } | null)?.deliveryBy;
  const deliveryBy = isDeliveryBy(by) ? by : "company";
  // Customers see the OWN price list (own drivers, or no Main company yet): the fields are that list —
  // checked + saved first (the basics check the list customers see). Worked out here, never from the browser.
  const { data: shopRow } = await supabase.from("shops").select("main_company_id").eq("id", shopId).maybeSingle();
  const ownList = deliveryBy === "own" || !(shopRow as { main_company_id?: string | null } | null)?.main_company_id;
  const { data: govs } = await supabase.from("lebanon_governorates").select("name");
  const r = validateDelivery({ ...((input ?? {}) as object), ownList } as never, (govs ?? []).map((g) => g.name as string));
  if (hasErrors(r.errors)) return invalid(r.errors);
  if (ownList && r.value.p_delivery_on) {
    const { data: own } = await supabase.from("delivery_price_lists").select("id").eq("shop_id", shopId).is("company_id", null).maybeSingle();
    if (own) {
      const p = await keepAreaNames(supabase, shopId, {
        mode: r.value.p_delivery_mode, fixed_fee: r.value.p_delivery_fixed, fees: r.value.p_fees,
        free_on: r.value.p_free_delivery_on, free_above: r.value.p_free_delivery_above, areas: r.value.p_areas, return_fee: null,
      });
      const { error } = await supabase.rpc("price_list_save", { p_shop_id: shopId, p_list_id: own.id, p_data: p });
      if (error) return dbError(error);
    }
  }
  const { error } = await supabase.rpc("save_delivery_basics", {
    p_shop_id: shopId, p_delivery_on: r.value.p_delivery_on, p_delivery_by: deliveryBy, p_delivery_note: r.value.p_delivery_note,
    p_pickup_on: r.value.p_pickup_on, p_pickup_note: r.value.p_pickup_note, p_areas_whatsapp_on: r.value.p_areas_whatsapp_on,
  });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

/** Area names: English edited here; the other languages already saved are kept. */
async function keepAreaNames<T extends { areas: { id: string | null; name: Record<string, string> }[] }>(
  supabase: Awaited<ReturnType<typeof createClient>>, shopId: string, data: T,
): Promise<T> {
  const { data: saved } = await supabase.from("shop_delivery_areas").select("id, name").eq("shop_id", shopId);
  const names = new Map(((saved ?? []) as { id: string; name: Record<string, string> }[]).map((a) => [a.id, a.name]));
  return { ...data, areas: data.areas.map((a) => ({ ...a, name: { ...(a.id ? names.get(a.id) : undefined), ...a.name } })) };
}

/** One delivery company's price list (its fee IS what customers pay when it is the Main company). */
export async function savePriceListAction(listId: string, input: unknown): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { supabase, shopId } = owner;
  if (!/^[0-9a-f-]{36}$/i.test(listId)) return { ok: false, error: s.errors.generic };
  const { data: list } = await supabase.from("delivery_price_lists").select("id, company_id").eq("id", listId).eq("shop_id", shopId).maybeSingle();
  if (!list) return { ok: false, error: s.errors.generic };
  const { data: govs } = await supabase.from("lebanon_governorates").select("name");
  const r = validatePriceList((input ?? {}) as never, (govs ?? []).map((g) => g.name as string), list.company_id !== null);
  if (hasErrors(r.errors)) return invalid(r.errors);
  const p = await keepAreaNames(supabase, shopId, r.value);
  const { error } = await supabase.rpc("price_list_save", { p_shop_id: shopId, p_list_id: listId, p_data: p });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

/** The Main company: its price list is what customers see at checkout. */
export async function setMainCompanyAction(companyId: string): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) return { ok: false, error: s.errors.generic };
  const { error } = await owner.supabase.rpc("set_main_company", { p_shop_id: owner.shopId, p_company_id: companyId });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

export async function saveCheckoutOptionsAction(input: unknown): Promise<SaveResult> {
  const r = validateCheckoutOptions((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveTaxesAction(input: unknown): Promise<SaveResult> {
  const r = validateTaxes((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

export async function saveShopInfoAction(input: unknown): Promise<SaveResult> {
  const r = validateShopInfo((input ?? {}) as never);
  const v = validated(r);
  return v ? updateTable("shops", v) : invalid(r.errors);
}

// ------------------------------------------------------- category cover photo
/** A category's small round photo (Menu cards). The browser uploaded it already; owners only. */
export async function saveCategoryPhotoAction(labelId: unknown, path: string | null): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { supabase, shopId } = owner;
  if (typeof labelId !== "string" || !/^[0-9a-f-]{36}$/i.test(labelId)) return { ok: false, error: s.errors.generic };
  const re = new RegExp(`^${shopId}/category-[A-Za-z0-9-]{1,64}\\.(webp|jpg|png)$`);
  if (path !== null && (typeof path !== "string" || !re.test(path))) return { ok: false, error: s.errors.generic };
  const { data: before } = await supabase.from("shop_catalog_labels").select("photo_path").eq("id", labelId).eq("shop_id", shopId).maybeSingle();
  const oldPath = (before as { photo_path?: string | null } | null)?.photo_path ?? null;
  const { data, error } = await supabase
    .from("shop_catalog_labels")
    .update({ photo_path: path, photo_focus: null })
    .eq("id", labelId)
    .eq("shop_id", shopId)
    .eq("kind", "category")
    .select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER;
  if (oldPath && oldPath !== path) {
    const { error: rmError } = await supabase.storage.from(SHOP_ASSETS_BUCKET).remove([oldPath]);
    if (rmError) console.error("[settings] could not remove old category photo:", rmError.message);
  }
  refresh();
  return { ok: true };
}

// ------------------------------------------------------- logo + share image
const ASSET_FIELDS = { logo: "logo_path", share: "share_image_path", about: "about_photo_path" } as const;

/** Saves the path of a picture the browser just uploaded (or null = remove). */
export async function saveShopImageAction(kind: "logo" | "share" | "about", path: string | null): Promise<SaveResult> {
  if (kind !== "logo" && kind !== "share" && kind !== "about") return { ok: false, error: s.errors.generic };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { supabase, shopId } = owner;

  // Only a file in THIS shop's folder, with a name we create.
  const re = new RegExp(`^${shopId}/${kind}-[A-Za-z0-9-]{1,64}\\.(webp|jpg|png)$`);
  if (path !== null && (typeof path !== "string" || !re.test(path))) return { ok: false, error: s.errors.generic };

  const field = ASSET_FIELDS[kind];
  const { data: before } = await supabase.from("shops").select(field).eq("id", shopId).maybeSingle();
  const oldPath = (before as Record<string, string | null> | null)?.[field] ?? null;

  const { data, error } = await supabase.from("shops").update({ [field]: path }).eq("id", shopId).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER;

  // Remove the old file (storage rules: only owners of this shop can).
  if (oldPath && oldPath !== path) {
    const { error: rmError } = await supabase.storage.from(SHOP_ASSETS_BUCKET).remove([oldPath]);
    if (rmError) console.error("[settings] could not remove old picture:", rmError.message);
  }
  refresh();
  return { ok: true };
}

/** "Adjust" of the logo / About photo (what part shows; the file is never cut). Owners only. */
export async function saveImageFocusAction(kind: "logo" | "about", focus: unknown): Promise<SaveResult> {
  if (kind !== "logo" && kind !== "about") return { ok: false, error: s.errors.generic };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const f = readFocus(focus); // numbers only, kept in range
  const field = kind === "logo" ? "logo_focus" : "about_photo_focus";
  const { data, error } = await owner.supabase.from("shops").update({ [field]: f }).eq("id", owner.shopId).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER;
  refresh();
  return { ok: true };
}

/** A collection's size guide (owners; Settings → Lists). Items of the
 *  collection show it unless they have their own. */
export async function setCollectionGuideAction(labelId: string, raw: unknown): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  if (typeof labelId !== "string" || !/^[0-9a-f-]{36}$/i.test(labelId)) return { ok: false, error: s.errors.generic };
  const { data: label } = await owner.supabase
    .from("shop_catalog_labels")
    .select("id, kind, size_guide")
    .eq("id", labelId)
    .eq("shop_id", owner.shopId)
    .maybeSingle();
  if (!label || label.kind !== "collection") return { ok: false, error: s.errors.generic };
  const guide = cleanSizeGuide(readSizeGuide(raw));
  const problem = sizeGuideProblems(guide, owner.shopId)[0];
  if (problem) return { ok: false, error: problem };
  const { data, error } = await owner.supabase.from("shop_catalog_labels").update({ size_guide: guide }).eq("id", labelId).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER;
  const old = readSizeGuide(label.size_guide);
  if (old?.kind === "photo" && old.photo !== (guide?.kind === "photo" ? guide.photo : null) && old.photo.startsWith(`${owner.shopId}/sizeguide-`)) {
    await owner.supabase.storage.from(SHOP_ASSETS_BUCKET).remove([old.photo]);
  }
  refresh();
  return { ok: true };
}

/** Settings → Shop info → Link in bio (owners). */
export async function saveLinkBioAction(raw: unknown): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const bio = readLinkBio(raw);
  const problems = linkBioProblems(bio, s.linkBio.errors);
  if (problems.length) return { ok: false, error: problems.join(" ") };
  const { data, error } = await owner.supabase.from("shops").update({ link_bio: bio }).eq("id", owner.shopId).select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return NOT_OWNER;
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------ catalog lists
async function labelsOf(owner: Owner, kind: string) {
  const { data } = await owner.supabase
    .from("shop_catalog_labels")
    .select("id, name, position")
    .eq("shop_id", owner.shopId)
    .eq("kind", kind)
    .order("position");
  return (data ?? []) as { id: string; name: string; position: number }[];
}

export async function addLabelAction(kind: "collection" | "category", name: string): Promise<SaveResult> {
  if (kind !== "collection" && kind !== "category") return { ok: false, error: s.errors.generic };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const existing = await labelsOf(owner, kind);
  const problem = validateLabelName(String(name ?? ""), existing.map((l) => l.name));
  if (problem) return { ok: false, error: problem };

  const position = existing.reduce((max, l) => Math.max(max, l.position), 0) + 1;
  const { error } = await owner.supabase
    .from("shop_catalog_labels")
    .insert({ shop_id: owner.shopId, kind, name: String(name).trim(), position });
  if (error) return error.code === "23505" ? { ok: false, error: s.lists.errors.duplicate } : dbError(error);
  refresh();
  return { ok: true };
}

export async function renameLabelAction(id: string, name: string): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const problem = validateLabelName(String(name ?? ""), []);
  if (problem) return { ok: false, error: problem };
  // The function re-checks that this label belongs to a shop the user owns.
  const { data, error } = await owner.supabase.rpc("rename_catalog_label", { p_label_id: id, p_new_name: name });
  if (error) return error.code === "23505" ? { ok: false, error: s.lists.errors.duplicate } : dbError(error);
  refresh();
  const count = Number(data ?? 0);
  return { ok: true, message: count === 1 ? s.lists.renamedOne : fill(s.lists.renamed, { count }) };
}

export async function deleteLabelAction(id: string): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { error } = await owner.supabase.rpc("delete_catalog_label", { p_label_id: id });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

/** New order of one list: `ids` must be exactly that list's labels. */
export async function reorderLabelsAction(kind: "collection" | "category", ids: string[]): Promise<SaveResult> {
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const existing = await labelsOf(owner, kind);
  const known = new Set(existing.map((l) => l.id));
  if (!Array.isArray(ids) || ids.length !== known.size || !ids.every((id) => known.has(id))) {
    return { ok: false, error: s.errors.generic };
  }
  for (const [i, id] of ids.entries()) {
    const { error } = await owner.supabase.from("shop_catalog_labels").update({ position: i + 1 }).eq("id", id);
    if (error) return dbError(error);
  }
  refresh();
  return { ok: true };
}

export async function savePresetsAction(input: unknown): Promise<SaveResult> {
  const r = validatePresets(input);
  if (hasErrors(r.errors)) return invalid(r.errors);
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { error } = await owner.supabase.rpc("save_option_presets", { p_shop_id: owner.shopId, p_presets: r.value });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------- my account
/** Any member: change your own password (the current one is checked). */
export async function changePasswordAction(input: unknown): Promise<SaveResult> {
  const r = validatePasswordChange((input ?? {}) as never);
  if (hasErrors(r.errors)) return invalid(r.errors);

  const ctx = await getDashboardContext();
  if (!ctx.user.email) return { ok: false, error: s.errors.generic };

  // Check the current password with a separate client that keeps no
  // session (it doesn't touch the login cookies), then end that session.
  const { url, publishableKey } = getSupabaseEnv();
  const checker = createPlainClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error: signInError } = await checker.auth.signInWithPassword({ email: ctx.user.email, password: r.value.current });
  if (signInError) {
    const tooMany = signInError.status === 429 || /rate limit/i.test(signInError.message);
    return { ok: false, error: tooMany ? s.account.errors.tooMany : undefined, fieldErrors: tooMany ? {} : { current: s.account.errors.current } };
  }
  await checker.auth.signOut({ scope: "local" });

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: r.value.next });
  if (error) {
    if (error.code === "same_password") return { ok: false, fieldErrors: { next: s.account.errors.same } };
    if (error.code === "weak_password") return { ok: false, fieldErrors: { next: s.account.errors.short } };
    console.error("[settings] password:", error.message);
    return { ok: false, error: s.errors.generic };
  }
  return { ok: true };
}
