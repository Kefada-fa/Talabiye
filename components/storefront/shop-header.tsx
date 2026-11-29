import Link from "next/link";
import type { Lang } from "@/lib/i18n/owner-text";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreShop } from "@/lib/storefront/types";
import { shopText, type Reader } from "@/lib/storefront/view";
import { CartLink } from "./cart-link";
import { LanguageSwitcher } from "./language-switcher";
import { ShareButton } from "./share-button";

/**
 * The shop's own header, full width: logo + name at the START, language,
 * share (item pages) and cart at the END. Long names wrap to 2 lines and
 * shrink; italic names get room for their last letter (Atelier).
 */
export function ShopHeader({ shop, theme, reader }: { shop: StoreShop; theme: ThemeId; reader: Reader }) {
  const skin = SKINS[theme];
  const name = shopText(shop, "name", reader);
  const long = name.length > 18;
  return (
    <header className={`sticky top-0 z-20 ${skin.header}`}>
      <div className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-2 md:px-8">
        <Link href={`/${shop.slug}`} className="flex min-h-11 min-w-0 items-center gap-3">
          {shop.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- small logo, already resized to 512 px on upload
            <img src={shop.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-full border border-sf-border object-cover" />
          ) : (
            <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sf-accent text-lg font-bold text-sf-on-accent">
              {name.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <span
            className={`line-clamp-2 min-w-0 pe-1.5 leading-tight [overflow-wrap:anywhere] ${long ? "text-base md:text-lg" : "text-xl"} ${skin.heading.replace(/\btext-\S+/g, "")}`}
          >
            {name}
          </span>
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          {/* Hidden while the shop offers only one language. */}
          <LanguageSwitcher slug={shop.slug} languages={shop.languages} current={reader.lang as Lang} />
          <ShareButton shopName={name} />
          <CartLink slug={shop.slug} />
        </div>
      </div>
    </header>
  );
}

export function ShopHeaderSkeleton() {
  return (
    <header className="border-b border-sf-border bg-sf-bg">
      <div className="flex h-16 w-full items-center gap-3 px-4 md:px-8">
        <span className="h-10 w-10 animate-pulse rounded-full bg-sf-border" />
        <span className="h-5 w-40 animate-pulse rounded bg-sf-border" />
      </div>
    </header>
  );
}
