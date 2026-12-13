import { waLink } from "@/lib/whatsapp";
import Link from "next/link";
import { FocusedPhoto } from "@/components/photo/focused-photo";
import { brand } from "@/config/brand";
import { fill, t } from "@/lib/i18n";
import { formatIntlPhone } from "@/lib/phone";
import type { SectionContent } from "@/lib/storefront/section-types";
import type { DeliveryArea, StoreShop } from "@/lib/storefront/types";
import { deliversEverywhere, isExternal, shopText, targetHref, txt, type Reader } from "@/lib/storefront/view";
import { shopHref } from "@/lib/storefront/shop-url";
import { FooterLanguages } from "./language-switcher";
import { CurrencySwitch } from "./currency-switch";
import type { Currency } from "@/lib/storefront/currency";
import { shopCookiePath } from "@/lib/storefront/shop-url";

/** Social profiles that are filled in (Instagram, Facebook, TikTok, X, WhatsApp). */
export function socialLinks(shop: StoreShop): { key: "instagram" | "facebook" | "tiktok" | "x" | "whatsapp"; href: string }[] {
  const out: { key: "instagram" | "facebook" | "tiktok" | "x" | "whatsapp"; href: string }[] = [];
  if (shop.instagram) out.push({ key: "instagram", href: `https://instagram.com/${shop.instagram}` });
  if (shop.facebook) out.push({ key: "facebook", href: shop.facebook });
  if (shop.tiktok) out.push({ key: "tiktok", href: `https://www.tiktok.com/@${shop.tiktok}` });
  if (shop.xHandle) out.push({ key: "x", href: `https://x.com/${shop.xHandle}` });
  if (shop.whatsappNumber) out.push({ key: "whatsapp", href: waLink(shop.whatsappNumber) });
  return out;
}

const ICON: Record<"instagram" | "facebook" | "tiktok" | "x" | "whatsapp", React.ReactNode> = {
  instagram: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="17.3" cy="6.7" r="1.2" fill="currentColor" />
    </>
  ),
  facebook: <path fill="currentColor" d="M14 8h3V4h-3a4 4 0 0 0-4 4v2H8v4h2v8h4v-8h3l1-4h-4V8.5c0-.3.2-.5.5-.5Z" />,
  tiktok: <path fill="currentColor" d="M16.6 3c.3 2.2 1.7 3.6 3.9 3.8v3.3a7.4 7.4 0 0 1-3.8-1.1v6.3a5.7 5.7 0 1 1-5.7-5.7l.6.1v3.4a2.3 2.3 0 1 0 1.7 2.2V3h3.3Z" />,
  x: <path fill="currentColor" d="M17.8 3h3.1l-6.8 7.8L22 21h-6.3l-4.9-6.4L5.2 21H2.1l7.3-8.3L1.8 3h6.4l4.4 5.9L17.8 3Zm-1.1 16.2h1.7L7.4 4.7H5.6l11.1 14.5Z" />,
  whatsapp: <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.4.8 3.2.6a2.8 2.8 0 0 0 1.8-1.3 2.3 2.3 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />,
};

export function SocialIcons({ shop, name, className = "" }: { shop: StoreShop; name: string; className?: string }) {
  const links = socialLinks(shop);
  if (!links.length) return null;
  return (
    <ul className={`flex flex-wrap gap-2 ${className}`}>
      {links.map((l) => (
        <li key={l.key}>
          <a
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={fill(t.shop.social[l.key], { shop: name })}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-sf-border text-sf-text transition-colors hover:border-sf-text"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>{ICON[l.key]}</svg>
          </a>
        </li>
      ))}
    </ul>
  );
}

const thisYear = () => new Date().getFullYear();
const hasText = (v: { [k: string]: string | undefined } | null) => !!v && Object.values(v).some((x) => !!x?.trim());

/**
 * The shop footer — always LAST on every shop page: logo/name, WhatsApp
 * number, delivery areas, social icons, About / Contact / Policy pages, the
 * owner's own footer links, © year + name, "Powered by" (plan-dependent later).
 * Opening hours and directions are on the Contact page only.
 */
export function ShopFooter({
  shop,
  reader,
  areas,
  links,
  sectionId,
  currency,
  table = false,
  book = null,
}: {
  book?: React.ReactNode; // "Book a table" (restaurant shops with the switch on)
  table?: boolean; // table mode: how to pay at the table instead of delivery areas
  currency: Currency;
  shop: StoreShop;
  reader: Reader;
  areas: DeliveryArea[];
  links: SectionContent["footer_links"]["links"];
  sectionId?: string; // the Footer links section ("See it on my shop")
}) {
  const f = t.shop.footer;
  const name = shopText(shop, "name", reader);
  const delivery = table
    ? t.payment.dine_in.cod
    : !shop.deliveryOn
    ? f.pickupOnly
    : deliversEverywhere(shop, areas)
      ? f.deliversAll
      : fill(f.deliversTo, { areas: areas.filter((a) => a.fee !== null).map((a) => a.governorate).join(", ") });
  const pages = [
    (hasText(shop.aboutText) || shop.aboutPhotoUrl) && { href: shopHref(shop.base, "/about"), label: f.about },
    { href: shopHref(shop.base, "/contact"), label: f.contact },
    shop.policyOn && shop.policyText?.trim() && { href: shopHref(shop.base, "/policy"), label: f.policy },
    shop.reviewsOn && { href: shopHref(shop.base, "/reviews"), label: f.reviews },
    { href: shopHref(shop.base, "/account"), label: t.account.footer },
  ].filter(Boolean) as { href: string; label: string }[];
  const own = links
    .map((l) => ({ label: txt(l.label, reader), href: targetHref(shop.base, l.target) }))
    .filter((l): l is { label: string; href: string } => !!l.label && !!l.href);

  return (
    <footer id="shop-footer" data-section-id={sectionId} className="mt-auto scroll-mt-24 border-t border-sf-border bg-sf-surface text-sf-text">
      <div className="mx-auto grid w-full max-w-[1200px] gap-8 px-4 py-10 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="flex min-w-0 flex-col gap-3">
          <Link href={shopHref(shop.base)} className="flex min-h-11 w-fit items-center gap-3">
            {shop.logoUrl ? (
              <FocusedPhoto src={shop.logoUrl} focus={shop.logoFocus} alt="" className="h-10 w-10 shrink-0 rounded-full border border-sf-border" />
            ) : null}
            <span className="font-sf-heading text-lg font-semibold [overflow-wrap:anywhere]">{name}</span>
          </Link>
          {shopText(shop, "tagline", reader) && <p className="-mt-2 text-sm text-sf-muted">{shopText(shop, "tagline", reader)}</p>}
          {shop.whatsappNumber && (
            <a href={waLink(shop.whatsappNumber)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 w-fit items-center text-sm font-semibold" dir="ltr">
              {formatIntlPhone(shop.whatsappNumber)}
            </a>
          )}
          {delivery && <p className="text-sm text-sf-muted">{delivery}</p>}
          {book}
          <SocialIcons shop={shop} name={name} />
          <FooterLanguages cookiePath={shopCookiePath(shop.base)} languages={shop.languages} current={reader.lang} />
          {shop.lbpRate ? <CurrencySwitch cookiePath={shopCookiePath(shop.base)} current={currency} /> : null}
        </div>
        <nav aria-label={f.nav} className="min-w-0">
          <ul className="flex flex-col">
            {pages.map((p) => (
              <li key={p.href}>
                <Link href={p.href} className="inline-flex min-h-11 items-center text-sm font-medium hover:underline">{p.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        {own.length > 0 && (
          <nav aria-label={t.shop.footerLinks} className="min-w-0">
            <ul className="flex flex-col">
              {own.map((l, i) => (
                <li key={i}>
                  {isExternal(l.href) ? (
                    <a href={l.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-medium hover:underline">{l.label}</a>
                  ) : (
                    <Link href={l.href} className="inline-flex min-h-11 items-center text-sm font-medium hover:underline">{l.label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      <div className="border-t border-sf-border">
        {/* Extra bottom room: the floating WhatsApp button never covers this text. */}
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-2 px-4 pt-4 text-xs text-sf-muted"
          style={{ paddingBottom: "calc(7rem + var(--sf-bar, 0px) + env(safe-area-inset-bottom, 0px))" }}>
          <span>{fill(f.rights, { year: thisYear(), shop: name })}</span>
          <span>{fill(t.common.poweredBy, { brand: brand.name })}</span>
        </div>
      </div>
    </footer>
  );
}
