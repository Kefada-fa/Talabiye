import Link from "next/link";
import type { Lang } from "@/lib/i18n/owner-text";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreShop } from "@/lib/storefront/types";
import { shopText, type Reader } from "@/lib/storefront/view";
import { CartLink } from "./cart-link";
import { LanguageSwitcher } from "./language-switcher";

/** The shop's own name + logo (not the platform's), language + cart, in the theme. */
export function ShopHeader({ shop, theme, reader }: { shop: StoreShop; theme: ThemeId; reader: Reader }) {
  const skin = SKINS[theme];
  const name = shopText(shop, "name", reader);
  return (
    <header className={`sticky top-0 z-20 ${skin.header}`}>
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4">
        <Link href={`/${shop.slug}`} className="flex min-h-11 min-w-0 items-center gap-3">
          {shop.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- small logo, already resized to 512 px on upload
            <img src={shop.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-full border border-sf-border object-cover" />
          ) : (
            <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sf-accent text-lg font-bold text-sf-on-accent">
              {name.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <span className={`truncate text-xl leading-none ${skin.heading.replace(/text-\S+/g, "")}`}>{name}</span>
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          {/* Hidden while the shop offers only one language. */}
          <LanguageSwitcher slug={shop.slug} languages={shop.languages} current={reader.lang as Lang} />
          <CartLink slug={shop.slug} />
        </div>
      </div>
    </header>
  );
}

export function ShopHeaderSkeleton() {
  return (
    <header className="border-b border-sf-border bg-sf-bg">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-4">
        <span className="h-10 w-10 animate-pulse rounded-full bg-sf-border" />
        <span className="h-5 w-40 animate-pulse rounded bg-sf-border" />
      </div>
    </header>
  );
}
