/**
 * Browser-only: shrinks a picture before upload.
 *   - "logo":  fits inside 512 × 512 (keeps its shape)
 *   - "share": cropped to exactly 1200 × 630 (link previews)
 *   - "product": fits inside 1200 × 1200 (product photos)
 *   - "section": fits inside 1600 × 1600 (hero / section / About photos)
 *   - "proof": fits inside 1600 × 1600 (payment screenshots; also takes HEIC
 *     where the browser can open it, e.g. Safari on iPhone)
 * Output: WebP (JPEG if the browser can't make WebP), under 300 KB.
 */
import { t } from "@/lib/i18n";

export const MAX_ASSET_BYTES = 300 * 1024;
const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];
export const ACCEPT_ATTR = ACCEPTED.join(",");
const HEIC = ["image/heic", "image/heif"];
export const PROOF_ACCEPT_ATTR = [...ACCEPTED, ...HEIC, ".heic", ".heif"].join(",");
const isHeic = (f: File) => HEIC.includes(f.type) || /.hei[cf]$/i.test(f.name);
const MAX_INPUT_BYTES = 15 * 1024 * 1024;

export type PreparedImage = {
  blob: Blob;
  ext: "webp" | "jpg";
  type: string;
  url: string;
  sourceWidth: number; // width of the ORIGINAL photo (for "small photo" warnings)
  width: number; // the saved picture's size (hero "Whole photo" uses its shape)
  height: number;
};

export class ImageError extends Error {}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(file: File, kind: "logo" | "share" | "product" | "section" | "proof"): Promise<PreparedImage> {
  const m = t.backoffice.settings.image;
  const heic = kind === "proof" && isHeic(file);
  if (!ACCEPTED.includes(file.type) && !heic) throw new ImageError(kind === "proof" ? t.order.whish.badType : m.badType);
  if (file.size > MAX_INPUT_BYTES) throw new ImageError(m.tooBig);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageError(heic ? t.order.whish.heic : m.cantRead);
  }

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageError(m.cantRead);

  const sourceWidth = bitmap.width;
  if (kind !== "share") {
    const scale = Math.min(1, (kind === "logo" ? 512 : kind === "section" || kind === "proof" ? 1600 : 1200) / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } else {
    // Cover-crop to 1200 × 630 (keep the middle).
    canvas.width = 1200;
    canvas.height = 630;
    const scale = Math.max(1200 / bitmap.width, 630 / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1200, 630);
    ctx.drawImage(bitmap, (1200 - w) / 2, (630 - h) / 2, w, h);
  }
  bitmap.close();

  for (const type of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5, 0.4]) {
      const blob = await toBlob(canvas, type, quality);
      if (!blob || blob.type !== type) break; // this browser can't make this type
      if (blob.size <= MAX_ASSET_BYTES) {
        return { blob, type, ext: type === "image/webp" ? "webp" : "jpg", url: URL.createObjectURL(blob), sourceWidth, width: canvas.width, height: canvas.height };
      }
    }
  }
  throw new ImageError(m.cantShrink);
}
