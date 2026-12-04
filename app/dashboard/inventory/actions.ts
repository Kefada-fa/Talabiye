"use server";

import { cleanSizeGuide, readSizeGuide, sizeGuideProblems } from "@/lib/storefront/size-guide";
import { refresh } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { PRODUCT_PHOTOS_BUCKET, SHOP_MEDIA_BUCKET } from "@/lib/storefront/photos";
import { ITEM_VIDEO, isVideoLink } from "@/lib/storefront/safety";
import { validatePayload } from "@/lib/inventory/form";
import type { ActionResult } from "@/lib/inventory/types";
import type { PhotoFocus } from "@/components/photo/focused-photo";

/*
 * Every action finds the CURRENT shop on the server (never trusts a shop id
 * from the browser), checks membership (owners for delete / costs), checks
 * the input, and works with the user's own session — the database (RLS,
 * functions, checks) blocks the rest a second time.
 */
const f = t.backoffice.inventory.form;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Member = { supabase: Awaited<ReturnType<typeof createClient>>; shopId: string; isOwner: boolean };

async function requireMember(): Promise<Member | null> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  return { supabase: await createClient(), shopId: ctx.current.id, isOwner: ctx.current.role === "owner" };
}

const fail = (error: string): ActionResult<never> => ({ ok: false, error });

/** Friendly text for a database error. */
function dbError(error: { code?: string; message: string }): ActionResult<never> {
  console.error("[inventory]", error.code, error.message);
  if (error.code === "42501") return fail(/owner/i.test(error.message) ? f.errors.notOwner : f.errors.generic);
  if (/products_shop_code_key/.test(error.message)) return fail(f.errors.codeTaken);
  if (/products_sale_price_check/.test(error.message)) return fail(f.errors.salePrice);
  if (error.code === "P0002") return fail(f.errors.notFound);
  // Our own function messages are written for people.
  if (!/violates|duplicate key|syntax|invalid input/i.test(error.message)) return fail(error.message);
  return fail(f.errors.generic);
}

/** Is this product in the current shop? */
async function ownProduct(m: Member, productId: string): Promise<boolean> {
  if (typeof productId !== "string" || !UUID_RE.test(productId)) return false;
  const { data } = await m.supabase.from("products").select("id").eq("id", productId).eq("shop_id", m.shopId).maybeSingle();
  return !!data;
}

// ------------------------------------------------------------- save item
export async function saveItemAction(
  productId: string | null,
  payload: Record<string, unknown>,
): Promise<ActionResult<{ productId: string; valueIds: Record<string, string> }>> {
  const m = await requireMember();
  if (!m) return fail(f.errors.generic);
  if (productId !== null && (typeof productId !== "string" || !UUID_RE.test(productId))) return fail(f.errors.notFound);

  const data = { ...(payload ?? {}) };
  if (!m.isOwner) delete data.cost; // staff never touch costs (the database refuses too)
  if (productId === null && data.id !== undefined && (typeof data.id !== "string" || !UUID_RE.test(data.id))) return fail(f.errors.generic);
  const problem = validatePayload(data);
  if (problem) return fail(problem);
  // The "New" badge mode is its own column (members may change it).
  const newMode = data.new_mode;
  delete data.new_mode;
  if (newMode !== undefined && newMode !== "auto" && newMode !== "on" && newMode !== "off") return fail(f.errors.generic);

  const { data: res, error } = await m.supabase.rpc("save_product", {
    p_shop_id: m.shopId,
    p_product_id: productId,
    p_data: data,
  });
  if (error) return dbError(error);
  const r = res as { product_id: string; value_ids: Record<string, string> };
  if (newMode !== undefined) {
    const { error: nmError } = await m.supabase.from("products").update({ new_mode: newMode }).eq("id", r.product_id);
    if (nmError) return dbError(nmError);
  }
  refresh();
  return { ok: true, productId: r.product_id, valueIds: r.value_ids ?? {} };
}

// ------------------------------------------------------------ size guide
/** The item's own size guide (members, like the rest of the item). null = none
 *  (the item then shows its collection's guide, if any). */
export async function setItemSizeGuideAction(productId: string, raw: unknown): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  const guide = cleanSizeGuide(readSizeGuide(raw));
  const folder = `${m.shopId}/${productId}`;
  const problem = sizeGuideProblems(guide, folder)[0];
  if (problem) return fail(problem);
  const { data: before } = await m.supabase.from("products").select("size_guide").eq("id", productId).maybeSingle();
  const { error } = await m.supabase.from("products").update({ size_guide: guide }).eq("id", productId);
  if (error) return dbError(error);
  // A replaced / removed guide photo is deleted (it's only used here).
  const old = readSizeGuide((before as { size_guide?: unknown } | null)?.size_guide);
  if (old?.kind === "photo" && old.photo !== (guide?.kind === "photo" ? guide.photo : null) && old.photo.startsWith(`${folder}/sizeguide-`)) {
    await m.supabase.storage.from("product-photos").remove([old.photo]);
  }
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------ visibility
export async function setVisibilityAction(productId: string, visible: boolean): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  const { error } = await m.supabase.from("products").update({ is_active: visible === true }).eq("id", productId);
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------- delete
/** Owners only. Order lines keep their copies (name, price, photo). */
export async function deleteItemAction(productId: string): Promise<ActionResult> {
  const m = await requireMember();
  if (!m) return fail(f.errors.generic);
  if (!m.isOwner) return fail(f.errors.notOwner);
  if (!(await ownProduct(m, productId))) return fail(f.errors.notFound);

  // Delete the files FIRST: the storage rules only allow it while the item
  // still exists. Photos that past orders still show are kept.
  const { data: photos } = await m.supabase.from("product_photos").select("storage_path").eq("product_id", productId);
  const paths = (photos ?? []).map((p) => p.storage_path as string).filter((p) => !/^https?:\/\//.test(p));
  if (paths.length > 0) {
    const { data: used } = await m.supabase.from("order_items").select("photo").in("photo", paths);
    const keep = new Set((used ?? []).map((u) => u.photo as string));
    const remove = paths.filter((p) => !keep.has(p));
    if (remove.length > 0) {
      const { error: rmError } = await m.supabase.storage.from(PRODUCT_PHOTOS_BUCKET).remove(remove);
      if (rmError) console.error("[inventory] could not delete photo files:", rmError.message);
    }
  }

  // Its video + cover too (also only while the item exists).
  const { data: vid } = await m.supabase.from("products").select("video_path, video_poster").eq("id", productId).maybeSingle();
  const media = [vid?.video_path, vid?.video_poster].filter((x): x is string => !!x);
  if (media.length > 0) await m.supabase.storage.from(SHOP_MEDIA_BUCKET).remove(media);

  const { data: deleted, error } = await m.supabase.from("products").delete().eq("id", productId).select("id");
  if (error) return dbError(error);
  if (!deleted || deleted.length === 0) return fail(f.errors.notOwner);
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------ quick stock
export async function changeStockAction(
  productId: string,
  variantId: string | null,
  delta: number | null,
  set: number | null,
): Promise<ActionResult<{ stock: number }>> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  if (variantId !== null && !UUID_RE.test(String(variantId))) return fail(f.errors.notFound);
  const okNum = (n: unknown) => n === null || (Number.isInteger(n) && Math.abs(n as number) <= 1000000);
  if (!okNum(delta) || !okNum(set) || (delta === null) === (set === null)) return fail(f.errors.stock);

  const { data, error } = await m.supabase.rpc("change_stock", {
    p_product_id: productId,
    p_variant_id: variantId,
    p_delta: delta,
    p_set: set,
  });
  if (error) return dbError(error);
  return { ok: true, stock: Number(data) };
}

// ----------------------------------------------------------------- photos
/** Focus 0–100 %, zoom 1–3 (the database checks the same limits). */
function validFocus(f: unknown): f is PhotoFocus {
  if (!f || typeof f !== "object") return false;
  const { x, y, zoom } = f as Record<string, unknown>;
  const n = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  return n(x, 0, 100) && n(y, 0, 100) && n(zoom, 1, 3);
}
const focusColumns = (f: PhotoFocus) => ({
  focus_x: Math.round(f.x * 100) / 100,
  focus_y: Math.round(f.y * 100) / 100,
  zoom: Math.round(f.zoom * 1000) / 1000,
});

/** Saves photo rows for files the browser just uploaded (in order), with
 *  each photo's position on cards (optional; default = center, 100%). */
export async function addPhotosAction(
  productId: string,
  paths: string[],
  focuses?: (PhotoFocus | null)[],
): Promise<ActionResult<{ photos: { id: string; path: string }[] }>> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  const re = new RegExp(`^${m.shopId}/${productId}/[A-Za-z0-9-]{1,64}\\.(webp|jpg|png)$`);
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 50 || !paths.every((p) => typeof p === "string" && re.test(p))) {
    return fail(f.errors.generic);
  }
  const { data: last } = await m.supabase
    .from("product_photos")
    .select("position")
    .eq("product_id", productId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (focuses !== undefined && (!Array.isArray(focuses) || focuses.length !== paths.length || !focuses.every((f) => f === null || validFocus(f)))) {
    return fail(f.errors.generic);
  }
  let position = Number(last?.position ?? -1);
  const rows = paths.map((path, i) => ({
    shop_id: m.shopId,
    product_id: productId,
    storage_path: path,
    position: ++position,
    ...(focuses?.[i] ? focusColumns(focuses[i] as PhotoFocus) : {}),
  }));
  const { data, error } = await m.supabase.from("product_photos").insert(rows).select("id, storage_path");
  if (error) return dbError(error); // e.g. "An item can have at most 10 photos"
  refresh();
  return { ok: true, photos: (data ?? []).map((r) => ({ id: r.id as string, path: r.storage_path as string })) };
}

/** Removes a photo (row + file, unless a past order still shows it). */
export async function removePhotoAction(photoId: string): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !UUID_RE.test(String(photoId))) return fail(f.errors.notFound);
  const { data: photo } = await m.supabase
    .from("product_photos")
    .select("id, storage_path")
    .eq("id", photoId)
    .eq("shop_id", m.shopId)
    .maybeSingle();
  if (!photo) return fail(f.errors.notFound);
  const { error } = await m.supabase.from("product_photos").delete().eq("id", photoId);
  if (error) return dbError(error);
  const path = photo.storage_path as string;
  if (!/^https?:\/\//.test(path)) {
    const { data: used } = await m.supabase.from("order_items").select("id").eq("photo", path).limit(1);
    if (!used || used.length === 0) await m.supabase.storage.from(PRODUCT_PHOTOS_BUCKET).remove([path]);
  }
  refresh();
  return { ok: true };
}

/** What shows of a photo on 4:5 cards (members; the file is never changed). */
export async function setPhotoFocusAction(photoId: string, focus: PhotoFocus): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !UUID_RE.test(String(photoId))) return fail(f.errors.notFound);
  if (!validFocus(focus)) return fail(f.errors.generic);
  const { data, error } = await m.supabase
    .from("product_photos")
    .update(focusColumns(focus))
    .eq("id", photoId)
    .eq("shop_id", m.shopId)
    .select("id");
  if (error) return dbError(error);
  if (!data || data.length === 0) return fail(f.errors.notFound);
  refresh();
  return { ok: true };
}

/** New order of an item's photos (the first one is the main photo). */
export async function reorderPhotosAction(productId: string, ids: string[]): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  const { data: current } = await m.supabase.from("product_photos").select("id").eq("product_id", productId);
  const known = new Set((current ?? []).map((r) => r.id as string));
  if (!Array.isArray(ids) || ids.length !== known.size || !ids.every((id) => known.has(id))) return fail(f.errors.generic);
  for (const [i, id] of ids.entries()) {
    const { error } = await m.supabase.from("product_photos").update({ position: i }).eq("id", id);
    if (error) return dbError(error);
  }
  refresh();
  return { ok: true };
}

/** Links option values to photos (after new photos were uploaded). */
export async function setValuePhotosAction(productId: string, links: Record<string, string | null>): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  if (!links || typeof links !== "object" || !Object.entries(links).every(([k, v]) => UUID_RE.test(k) && (v === null || UUID_RE.test(v)))) {
    return fail(f.errors.generic);
  }
  const { error } = await m.supabase.rpc("set_value_photos", { p_product_id: productId, p_links: links });
  if (error) return dbError(error);
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------------ video
const vx = t.backoffice.inventory.video.errors;

export type VideoInput =
  | { kind: "link"; url: string; position: number }
  | { kind: "upload"; path: string; poster: string | null; duration: number; position: number };

/** Saves the item's video (upload already in shop-media, or a link). Members. */
export async function setProductVideoAction(productId: string, video: VideoInput): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  if (!video || typeof video !== "object") return fail(vx.failed);
  const position = Number(video.position);
  if (!Number.isInteger(position) || position < 0 || position > 10) return fail(vx.failed);

  const folder = `${m.shopId}/items/${productId}`;
  const fileRe = (ext: string) => new RegExp(`^${folder}/[A-Za-z0-9-]{1,64}\\.(${ext})$`);
  let row: Record<string, unknown>;

  if (video.kind === "link") {
    if (typeof video.url !== "string" || !isVideoLink(video.url.trim())) return fail(vx.link);
    row = { video_kind: "link", video_url: video.url.trim(), video_path: null, video_poster: null, video_duration: null };
  } else if (video.kind === "upload") {
    if (typeof video.path !== "string" || !fileRe("mp4|mov|webm").test(video.path)) return fail(vx.failed);
    if (video.poster !== null && (typeof video.poster !== "string" || !fileRe("jpg|webp|png").test(video.poster))) return fail(vx.failed);
    const d = Number(video.duration);
    if (!Number.isFinite(d) || d <= 0 || d > ITEM_VIDEO.maxSeconds + 0.5) return fail(vx.long);
    // The real file size, from storage (never trust the browser).
    const name = video.path.split("/").pop() as string;
    const { data: files } = await m.supabase.storage.from(SHOP_MEDIA_BUCKET).list(folder, { search: name });
    const size = Number((files ?? []).find((x) => x.name === name)?.metadata?.size ?? NaN);
    if (!Number.isFinite(size)) return fail(vx.failed);
    if (size > ITEM_VIDEO.maxBytes) {
      await m.supabase.storage.from(SHOP_MEDIA_BUCKET).remove([video.path]);
      return fail(vx.size);
    }
    row = { video_kind: "upload", video_path: video.path, video_poster: video.poster, video_duration: Math.round(d * 100) / 100, video_url: null };
  } else {
    return fail(vx.failed);
  }

  const { data: before } = await m.supabase.from("products").select("video_path, video_poster").eq("id", productId).maybeSingle();
  const { error } = await m.supabase.from("products").update({ ...row, video_position: position }).eq("id", productId);
  if (error) return dbError(error);

  // Remove the old files that are not used anymore.
  const old = [before?.video_path, before?.video_poster].filter((x): x is string => !!x && x !== row.video_path && x !== row.video_poster);
  if (old.length > 0) await m.supabase.storage.from(SHOP_MEDIA_BUCKET).remove(old);
  refresh();
  return { ok: true };
}

/** Removes the item's video (and its files). Members. */
export async function removeProductVideoAction(productId: string): Promise<ActionResult> {
  const m = await requireMember();
  if (!m || !(await ownProduct(m, productId))) return fail(f.errors.notFound);
  const { data: before } = await m.supabase.from("products").select("video_path, video_poster").eq("id", productId).maybeSingle();
  const { error } = await m.supabase
    .from("products")
    .update({ video_kind: null, video_path: null, video_url: null, video_poster: null, video_duration: null })
    .eq("id", productId);
  if (error) return dbError(error);
  const files = [before?.video_path, before?.video_poster].filter((x): x is string => !!x);
  if (files.length > 0) await m.supabase.storage.from(SHOP_MEDIA_BUCKET).remove(files);
  refresh();
  return { ok: true };
}
