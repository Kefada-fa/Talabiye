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
import { t } from "@/lib/i18n";

/**
 * The shop's own header, full width, SOLID (theme surface) with a shadow
 * once scrolled: logo + name at the START | language · share (item pages)
 * · cart at the END. Long names wrap to 2 lines; on narrow phones item
 * pages show the logo only (or the name cut with "…" when there's no logo).
 */
export function ShopHeader({ shop, theme, reader, rewards = false }: { shop: StoreShop; theme: ThemeId; reader: Reader; rewards?: boolean }) {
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
          {/* Loyalty on: "Rewards" opens My account (sign in with the email + a code). */}
          {rewards && (
            <Link href={shopHref(shop.base, "/account")} aria-label={t.account.button}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-sf-border bg-sf-surface px-3 text-sm font-semibold text-sf-text hover:border-sf-text">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                <path d="M20 12v9H4v-9M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="hidden sm:inline">{t.account.button}</span>
            </Link>
          )}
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
