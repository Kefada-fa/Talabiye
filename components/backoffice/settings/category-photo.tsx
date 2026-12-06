"use client";

import { useId, useState } from "react";
import { saveCategoryPhotoAction } from "@/app/dashboard/settings/actions";
import { t } from "@/lib/i18n";
import { randomId } from "@/lib/random-id";
import { ACCEPT_ATTR, ImageError, prepareImage } from "@/lib/settings/image";
import type { SaveResult } from "@/lib/settings/types";
import { createClient } from "@/lib/supabase/client";
import { SHOP_ASSETS_BUCKET, shopAssetUrl } from "@/lib/storefront/photos";
import { secondaryButton } from "./kit";

const l = t.backoffice.settings.lists;

/**
 * A category's small round cover photo (Menu theme: before the name on the
 * category card). Same rules as the shop's other pictures: resized in the
 * browser (max 512 px), uploaded with the owner's own login into
 * shop-assets/<shop>/category-…, old file removed on replace.
 */
export function CategoryPhoto({
  shopId,
  labelId,
  name,
  path,
  disabled,
  run,
}: {
  shopId: string;
  labelId: string;
  name: string;
  path: string | null;
  disabled: boolean;
  run: (action: () => Promise<SaveResult>) => void;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const url = shopAssetUrl(path);

  async function upload(file: File): Promise<SaveResult> {
    let img;
    try {
      img = await prepareImage(file, "logo");
    } catch (e) {
      return { ok: false, error: e instanceof ImageError ? e.message : t.backoffice.settings.image.uploadFailed };
    }
    const newPath = `${shopId}/category-${randomId()}.${img.ext}`;
    const supabase = createClient();
    const { error: upErr } = await supabase.storage
      .from(SHOP_ASSETS_BUCKET)
      .upload(newPath, img.blob, { contentType: img.type, cacheControl: "31536000", upsert: false });
    if (upErr) return { ok: false, error: t.backoffice.settings.image.uploadFailed };
    const res = await saveCategoryPhotoAction(labelId, newPath);
    if (!res.ok) await supabase.storage.from(SHOP_ASSETS_BUCKET).remove([newPath]);
    return res;
  }

  return (
    <div className="flex items-center gap-2">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- tiny preview of the owner's own picture
        <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-full border border-bo-border object-cover" />
      ) : (
        <span aria-hidden className="h-10 w-10 shrink-0 rounded-full border border-dashed border-bo-border" />
      )}
      <label htmlFor={id} className={`${secondaryButton} cursor-pointer ${disabled ? "pointer-events-none opacity-50" : ""}`}>
        {url ? l.photoChange : l.photoAdd}
        <span className="sr-only"> {name}</span>
      </label>
      <input
        id={id}
        type="file"
        accept={ACCEPT_ATTR}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setError(null);
          run(async () => {
            const res = await upload(file);
            if (!res.ok) setError(res.error ?? t.backoffice.settings.image.uploadFailed);
            return res;
          });
        }}
      />
      {url && (
        <button type="button" className={secondaryButton} disabled={disabled} onClick={() => run(() => saveCategoryPhotoAction(labelId, null))}>
          {l.photoRemove}
        </button>
      )}
      {error && <p role="alert" className="text-sm font-medium text-status-refused-fg">{error}</p>}
    </div>
  );
}
