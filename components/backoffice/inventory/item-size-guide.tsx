"use client";

import { setItemSizeGuideAction } from "@/app/dashboard/inventory/actions";
import { t } from "@/lib/i18n";
import { photoUrl } from "@/lib/storefront/photos";
import type { SizeGuide } from "@/lib/storefront/size-guide";
import { Card } from "@/components/backoffice/ui";
import { SizeGuideEditor } from "@/components/backoffice/size-guide-editor";

/** "Size guide (optional)" card on the item page (saves on its own). */
export function ItemSizeGuide({ shopId, productId, initial, options }: { shopId: string; productId: string; initial: SizeGuide | null; options: string[] }) {
  const g = t.backoffice.sizeGuide;
  return (
    <Card>
      <h2 className="mb-3 font-bo-heading text-lg font-semibold">{g.title}</h2>
      <SizeGuideEditor
        initial={initial}
        options={options}
        folder={`${shopId}/${productId}`}
        bucket="product-photos"
        photoUrl={photoUrl}
        hint={g.itemHint}
        onSave={async (guide) => {
          const r = await setItemSizeGuideAction(productId, guide);
          return r.ok ? { ok: true } : { ok: false, error: r.error || g.errors.generic };
        }}
      />
    </Card>
  );
}
