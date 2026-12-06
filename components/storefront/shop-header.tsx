import Link from "next/link";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import type { Lang } from "@/lib/i18n/owner-text";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreShop } from "@/lib/storefront/types";
import { shopCookiePath, shopHref } from "@/lib/storefront/shop-url";
import { shopText, type Reader } from "@/lib/storefront/view";
import { CartLink } from "./cart-link";
import { HeaderName, StickyHeader } from "./header-bits";
import { LanguageSwitcher } from "./language-switcher";
import { ShareButton } from "./share-button";
import { HeaderWhatsApp } from "./floating-whatsapp";

/**
 * The shop's own header, full width, SOLID (theme surface) with a shadow
 * once scrolled: logo + name at the START | language · share (item pages)
 * · cart at the END. Long names wrap to 2 lines; on narrow phones item
 * pages show the logo only (or the name cut with "…" when there's no logo).
 */
export function ShopHeader({ shop, theme, reader }: { shop: StoreShop; theme: ThemeId; reader: Reader }) {
  const skin = SKINS[theme];
  const name = shopText(shop, "name", reader);
  const long = name.length > 18;
  // Keep the theme's border style, never its see-through background.
  const border = theme === "bloom" ? "border-b-2 border-sf-text" : "border-b border-sf-border";
  return (
    <StickyHeader className={border}>
      <div className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-2 md:px-8">
        <Link href={shopHref(shop.base)} aria-label={name} className="flex min-h-11 min-w-0 items-center gap-3">
          {shop.logoUrl ? (
            <FocusedPhoto src={shop.logoUrl} focus={shop.logoFocus} alt="" className="h-10 w-10 shrink-0 rounded-full border border-sf-border" />
          ) : null}
          <HeaderName
            name={name}
            hasLogo={!!shop.logoUrl}
            className={`line-clamp-2 min-w-0 pe-1.5 leading-tight [overflow-wrap:anywhere] ${long ? "text-base md:text-lg" : "text-xl"} ${skin.heading.replace(/\btext-\S+/g, "")}`}
          />
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          {/* Only when the shop offers more than one language. */}
          <LanguageSwitcher cookiePath={shopCookiePath(shop.base)} languages={shop.languages} current={reader.lang as Lang} />
          <ShareButton shopName={name} />
          {theme === "menu" && shop.whatsappFloatOn && shop.whatsappNumber && <HeaderWhatsApp number={shop.whatsappNumber} />}
          <CartLink slug={shop.slug} base={shop.base} />
        </div>
      </div>
    </StickyHeader>
  );
}

export function ShopHeaderSkeleton() {
  return (
    <header className="border-b border-sf-border bg-sf-surface">
      <div className="flex h-16 w-full items-center gap-3 px-4 md:px-8">
        <span className="h-10 w-10 animate-pulse rounded-full bg-sf-border" />
        <span className="h-5 w-40 animate-pulse rounded bg-sf-border" />
      </div>
    </header>
  );
}
