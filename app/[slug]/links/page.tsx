import { waLink } from "@/lib/whatsapp";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getProducts, getShopBySlug } from "@/lib/storefront/data";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { isOnSale } from "@/lib/storefront/pricing";
import { bioButtonUsable, type BioButton } from "@/lib/storefront/link-bio";
import { isExternal, pageHref, shopDescription, shopText, targetHref, txt } from "@/lib/storefront/view";
import type { StoreShop } from "@/lib/storefront/types";
import { FocusedPhoto } from "@/components/photo/focused-photo";

export async function generateMetadata({ params }: PageProps<"/[slug]/links">): Promise<Metadata> {
  const shop = await getShopBySlug((await params).slug);
  return shop ? { title: fill(t.shop.linkBio.title, { shop: shop.name }), description: shopDescription(shop) } : { title: t.shop.notFoundTitle };
}

/**
 * <shop>/links — "link in bio" for Instagram / TikTok: logo, tagline and
 * big buttons (Settings → Shop info → Link in bio). Buttons with nowhere
 * to go (no WhatsApp number, no item on sale…) are skipped.
 */
export default function LinksPage({ params }: PageProps<"/[slug]/links">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Links params={params} />
    </Suspense>
  );
}

function hrefOf(b: BioButton, shop: StoreShop): string | null {
  switch (b.kind) {
    case "shop": return pageHref(shop.base, "home");
    case "new": return pageHref(shop.base, "new");
    case "sale": return pageHref(shop.base, "sale");
    case "whatsapp": return shop.whatsappNumber ? waLink(shop.whatsappNumber) : null;
    case "instagram": return shop.instagram ? `https://instagram.com/${shop.instagram}` : null;
    case "tiktok": return shop.tiktok ? `https://www.tiktok.com/@${shop.tiktok}` : null;
    case "facebook": return shop.facebook;
    case "custom": return b.target ? targetHref(shop.base, b.target) : null;
  }
}

async function Links({ params }: { params: PageProps<"/[slug]/links">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  if (!shop.linkBio.on) notFound();
  const products = await getProducts(shop.id);
  const skin = SKINS[theme];
  const can = { ...shop, hasNew: products.some((p) => p.isNew), hasSale: products.some(isOnSale) };
  const buttons = shop.linkBio.buttons
    .filter((b) => bioButtonUsable(b, can))
    .map((b) => ({ label: txt(b.label, reader) || t.shop.linkBio.buttons[b.kind], href: hrefOf(b, shop) }))
    .filter((b): b is { label: string; href: string } => !!b.href);
  const name = shopText(shop, "name", reader);
  const tagline = shopText(shop, "tagline", reader);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 px-4 pb-24 pt-10 text-center">
      {shop.logoUrl && <FocusedPhoto src={shop.logoUrl} focus={shop.logoFocus} alt="" className="h-24 w-24 rounded-full border border-sf-border" />}
      <div className="flex flex-col gap-2">
        <h1 className={skin.heading}>{name}</h1>
        {tagline && <p className="text-sf-muted">{tagline}</p>}
      </div>
      <ul className="flex w-full flex-col gap-3">
        {buttons.map((b, i) => (
          <li key={i}>
            {isExternal(b.href) ? (
              <a href={b.href} target="_blank" rel="noopener noreferrer" className={`${i === 0 ? skin.button : skin.ghost} min-h-14 w-full text-base`}>
                {b.label}
              </a>
            ) : (
              <Link href={b.href} className={`${i === 0 ? skin.button : skin.ghost} min-h-14 w-full text-base`}>
                {b.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
