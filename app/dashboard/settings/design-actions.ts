"use server";

import { refresh } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { validateTheme, type ThemeInput } from "@/lib/settings/theme";
import type { SaveResult } from "@/lib/settings/types";
import { hasErrors } from "@/lib/settings/validate";
import { SHOP_ASSETS_BUCKET, SHOP_MEDIA_BUCKET } from "@/lib/storefront/photos";
import {
  checkSections,
  isSectionType,
  MAX_SECTIONS,
  normalizeContent,
  productIdsUsed,
  type AnySection,
  type SectionError,
} from "@/lib/storefront/section-types";
import { createClient } from "@/lib/supabase/server";
import { MAX_FILTERS, parseFilters } from "@/lib/storefront/filters";

/*
 * Theme & colours + Page sections. Like every settings action:
 *   1. the shop is the user's CURRENT shop, found on the server, and the
 *      user must be its OWNER (staff can only look);
 *   2. the same checks as the form;
 *   3. saved with the user's own session — the database checks again
 *      (RLS owners only, theme_settings shape, save_shop_sections rules).
 */
const s = t.backoffice.settings;
const NOT_OWNER = { ok: false as const, error: s.errors.notOwner };

async function requireOwner() {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return null;
  return { supabase: await createClient(), shopId: ctx.current.id, slug: ctx.current.slug };
}

function friendly(error: { code?: string; message: string }): string {
  console.error("[design]", error.code, error.message);
  if (error.code === "42501") return s.errors.notOwner;
  if ((error.code === "23514" || error.code === "54000") && !/violates/i.test(error.message)) return error.message;
  return s.errors.generic;
}

// ------------------------------------------------------------ theme
export async function saveThemeAction(input: Partial<ThemeInput>): Promise<SaveResult> {
  const r = validateTheme(input ?? {});
  if (hasErrors(r.errors)) return { ok: false, error: s.errors.fixFields, fieldErrors: r.errors };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { data, error } = await owner.supabase
    .from("shops")
    .update({ theme: r.value.theme, theme_settings: r.value.theme_settings })
    .eq("id", owner.shopId)
    .select("id");
  if (error) return { ok: false, error: friendly(error) };
  if (!data?.length) return NOT_OWNER;
  refresh();
  return { ok: true };
}

/** "Try on my shop": a private 30-minute link (only this owner can open it). */
export async function startThemePreviewAction(
  input: Partial<ThemeInput>,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const r = validateTheme(input ?? {});
  if (hasErrors(r.errors)) return { ok: false, error: s.errors.fixFields };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { data, error } = await owner.supabase.rpc("create_theme_preview", {
    p_shop_id: owner.shopId,
    p_theme: r.value.theme,
    p_settings: r.value.theme_settings,
  });
  if (error || typeof data !== "string") return { ok: false, error: error ? friendly(error) : s.theme.errors.tryFailed };
  return { ok: true, url: `/${owner.slug}/try/${data}` };
}

// ---------------------------------------------------------- filters
/** Settings → Filters: which filters the shop page shows, in order. */
export async function saveFiltersAction(raw: unknown): Promise<SaveResult> {
  if (!Array.isArray(raw) || raw.length > MAX_FILTERS) return { ok: false, error: s.filters.tooMany.replace("{max}", String(MAX_FILTERS)) };
  const list = parseFilters(raw);
  if (list.length !== raw.length) return { ok: false, error: s.errors.generic }; // broken or duplicate entry
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { data, error } = await owner.supabase.from("shops").update({ filters: list }).eq("id", owner.shopId).select("id");
  if (error) return { ok: false, error: friendly(error) };
  if (!data?.length) return NOT_OWNER;
  refresh();
  return { ok: true };
}

// --------------------------------------------------------- sections
export type SectionsResult = { ok: true } | { ok: false; error: string; sectionErrors?: SectionError[] };

/** Every uploaded file a list of sections uses (photos + hero videos). */
function filesOf(list: unknown): { photos: Set<string>; videos: Set<string> } {
  const photos = new Set<string>();
  const videos = new Set<string>();
  const walk = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    for (const [k, v] of Object.entries(x)) {
      if (typeof v === "string" && /photo$/i.test(k)) photos.add(v);
      else if (typeof v === "string" && /video$/i.test(k)) videos.add(v);
      else walk(v);
    }
  };
  walk(list);
  return { photos, videos };
}

export async function saveSectionsAction(raw: unknown): Promise<SectionsResult> {
  const e = t.backoffice.shopPage.errors;
  if (!Array.isArray(raw) || raw.length > MAX_SECTIONS) return { ok: false, error: e.fix };
  const owner = await requireOwner();
  if (!owner) return NOT_OWNER;
  const { supabase, shopId } = owner;

  // Exact shape only (unknown keys dropped), then the same checks as the form.
  const list: AnySection[] = [];
  for (const x of raw) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (!isSectionType(o.type) || typeof o.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(o.id)) return { ok: false, error: e.fix };
    list.push({ id: o.id, type: o.type, visible: o.visible !== false, content: normalizeContent(o.type, o.content) } as AnySection);
  }
  const used = productIdsUsed(list);
  let own = new Set<string>();
  if (used.length) {
    const { data, error } = await supabase.from("products").select("id").eq("shop_id", shopId).in("id", used.filter((id) => /^[0-9a-f-]{36}$/i.test(id)));
    if (error) return { ok: false, error: friendly(error) };
    own = new Set((data ?? []).map((p) => p.id as string));
  }
  const sectionErrors = checkSections(list, own);
  if (sectionErrors.length) return { ok: false, error: e.fix, sectionErrors };

  const before = await supabase.from("shops").select("sections").eq("id", shopId).maybeSingle();
  const { error } = await supabase.rpc("save_shop_sections", { p_shop_id: shopId, p_sections: list });
  if (error) return { ok: false, error: friendly(error) };

  await cleanUpFiles(supabase, shopId, before.data?.sections ?? null, list);
  refresh();
  return { ok: true };
}

/**
 * Deletes section photos / hero videos nobody uses any more: the ones the
 * old page used and the new one doesn't, plus leftovers older than 30
 * minutes (uploads that were never saved). Best effort: a failure here
 * never fails the save.
 */
async function cleanUpFiles(supabase: Awaited<ReturnType<typeof createClient>>, shopId: string, before: unknown, after: AnySection[]) {
  try {
    const now = filesOf(after);
    const old = filesOf(before);
    const cutoff = Date.now() - 30 * 60 * 1000;

    const assets = await supabase.storage.from(SHOP_ASSETS_BUCKET).list(shopId, { limit: 1000, search: "section-" });
    const photoGone = (assets.data ?? [])
      .map((f) => ({ path: `${shopId}/${f.name}`, at: Date.parse(f.created_at ?? "") || 0 }))
      .filter((f) => /\/section-/.test(f.path) && !now.photos.has(f.path) && (old.photos.has(f.path) || f.at < cutoff))
      .map((f) => f.path);
    if (photoGone.length) await supabase.storage.from(SHOP_ASSETS_BUCKET).remove(photoGone);

    const media = await supabase.storage.from(SHOP_MEDIA_BUCKET).list(`${shopId}/hero`, { limit: 1000 });
    const videoGone = (media.data ?? [])
      .map((f) => ({ path: `${shopId}/hero/${f.name}`, at: Date.parse(f.created_at ?? "") || 0 }))
      .filter((f) => !now.videos.has(f.path) && (old.videos.has(f.path) || f.at < cutoff))
      .map((f) => f.path);
    if (videoGone.length) await supabase.storage.from(SHOP_MEDIA_BUCKET).remove(videoGone);
  } catch (err) {
    console.error("[design] clean-up:", err);
  }
}
