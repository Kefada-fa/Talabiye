import Link from "next/link";
import { fill, t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { shopAssetUrl, mediaUrl } from "@/lib/storefront/photos";
import type { AnySection, LinkTarget, Section, TrustBadge } from "@/lib/storefront/section-types";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import type { StoreProduct, StoreReview, StoreShop } from "@/lib/storefront/types";
import { deliversEverywhere, isExternal, productText, rowProducts, targetHref, txt, type Reader } from "@/lib/storefront/view";
import type { DeliveryArea } from "@/lib/storefront/types";
import { ProductCard, SectionTitle, Stars, type CardData } from "./kit";
import { ShopImage } from "./shop-image";
import { HeroVideo } from "./hero-video";
import { Countdown, UntilEnd } from "./countdown";
import { ShadeFinder, type Shade } from "./shade-finder";

/** Everything a section may need to draw itself. */
export type PageCtx = {
  shop: StoreShop;
  theme: ThemeId;
  reader: Reader;
  products: StoreProduct[];
  bestIds: string[];
  reviews: StoreReview[];
  areas: DeliveryArea[];
  card: (p: StoreProduct) => CardData;
};

const Wrap = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div className={`mx-auto w-full max-w-6xl px-4 ${className}`}>{children}</div>
);

/** A link (internal = next/link, https = new tab) or plain content. */
function Go({ to, slug, className, children, label }: { to: LinkTarget; slug: string; className?: string; children: React.ReactNode; label?: string }) {
  const href = targetHref(slug, to);
  if (!href) return <div className={className}>{children}</div>;
  return isExternal(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} aria-label={label}>
      {children}
    </a>
  ) : (
    <Link href={href} className={className} aria-label={label}>
      {children}
    </Link>
  );
}

const photoOf = (path: string | null) => shopAssetUrl(path);

// ------------------------------------------------------------------ 1
function Announcement({ s, ctx }: { s: Section<"announcement">; ctx: PageCtx }) {
  const texts = s.content.texts.map((x) => txt(x, ctx.reader)).filter(Boolean);
  const time = { slow: "48s", normal: "30s", fast: "18s" }[s.content.speed];
  const line = (hidden: boolean) => (
    <ul aria-hidden={hidden || undefined} className="flex shrink-0 items-center">
      {texts.map((x, i) => (
        <li key={i} className="flex items-center gap-6 px-6 whitespace-nowrap">
          <span>{x}</span>
          <span aria-hidden className="opacity-60">✦</span>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="sf-marquee-wrap overflow-hidden bg-sf-accent py-2.5 text-sm font-semibold text-sf-on-accent">
      {/* Two copies → a seamless loop. Reduced motion: it simply stands still. */}
      <div className="sf-marquee flex w-max" style={{ ["--sf-marquee-time" as string]: time }}>
        {line(false)}
        {line(true)}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 2
function Highlights({ s, ctx }: { s: Section<"highlights">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const items = s.content.items.filter((i) => i.photo);
  return (
    <Wrap>
      <ul className="sf-scroller -mx-4 scroll-px-4 flex gap-4 overflow-x-auto px-4 pb-1">
        {items.map((i, n) => {
          const title = txt(i.title, ctx.reader);
          return (
            <li key={n} className="w-20 shrink-0">
              <Go to={i.target} slug={ctx.shop.slug} className="flex flex-col items-center gap-1.5 text-center" label={title || undefined}>
                <span className={`block ${skin.circle}`}>
                  <ShopImage src={photoOf(i.photo)} alt="" sizes="80px" className="h-[68px] w-[68px] rounded-full border-2 border-sf-bg" />
                </span>
                {title && <span className="line-clamp-2 text-xs font-medium leading-tight">{title}</span>}
              </Go>
            </li>
          );
        })}
      </ul>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 3
function Hero({ s, ctx }: { s: Section<"hero">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const c = s.content;
  const label = txt(c.label, ctx.reader);
  const headline = txt(c.headline, ctx.reader);
  const button = txt(c.button, ctx.reader);
  const href = targetHref(ctx.shop.slug, c.target);
  const media = (cls: string) => (
    <div className={`relative overflow-hidden ${cls}`}>
      <ShopImage src={photoOf(c.photo)} alt={headline} sizes="100vw" preload className="absolute inset-0 h-full w-full" />
      {c.video && <HeroVideo src={mediaUrl(c.video)} poster={photoOf(c.photo)} />}
    </div>
  );
  // Empty text → no text box at all (never an empty card).
  const hasText = !!(label || headline || (button && href));
  const text = !hasText ? null : (
    <div className="flex flex-col items-start gap-4">
      {label && <p className={skin.eyebrow}>{label}</p>}
      {headline && <h1 className={skin.display}>{headline}</h1>}
      {button && href && (
        <Go to={c.target} slug={ctx.shop.slug} className={ctx.theme === "atelier" ? skin.ghost : skin.button}>
          {button}
        </Go>
      )}
    </div>
  );

  if (ctx.theme === "glow") {
    return (
      <Wrap>
        <div className={`relative overflow-hidden ${skin.hero}`}>
          {media("aspect-[4/5] w-full sm:aspect-[16/8]")}
          {text && (
            <div className="absolute inset-x-3 bottom-3 rounded-3xl border border-sf-border/60 bg-sf-surface/75 p-5 backdrop-blur-md sm:inset-x-auto sm:bottom-6 sm:start-6 sm:max-w-md">
              {text}
            </div>
          )}
        </div>
      </Wrap>
    );
  }
  if (ctx.theme === "pulse") {
    return (
      <div className="sf-grid-lines border-y border-sf-border">
        <Wrap className="grid items-center gap-6 py-8 md:grid-cols-2 md:py-14">
          {text}
          {media(`aspect-square w-full ${skin.hero} border border-sf-accent shadow-[0_0_40px_-12px_var(--sf-accent)]`)}
        </Wrap>
      </div>
    );
  }
  if (ctx.theme === "atelier") {
    return (
      <div className="flex flex-col gap-6">
        {media("aspect-[4/5] w-full sm:aspect-[21/9]")}
        {text && <Wrap>{text}</Wrap>}
      </div>
    );
  }
  // Menu + Bloom: framed photo, text under it.
  return (
    <Wrap className="flex flex-col gap-5">
      {media(`aspect-[4/3] w-full sm:aspect-[21/9] ${skin.hero}`)}
      {text}
    </Wrap>
  );
}

// ------------------------------------------------------------------ 4
function CategoryTiles({ s, ctx }: { s: Section<"category_tiles">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const tiles = s.content.tiles.filter((i) => i.photo);
  const bento = ctx.theme === "atelier" && tiles.length >= 3;
  return (
    <Wrap className="flex flex-col gap-5">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.shopByCategory} />
      <ul className={`grid grid-cols-2 gap-3 ${tiles.length >= 3 ? "md:grid-cols-3" : ""}`}>
        {tiles.map((i, n) => {
          const label = txt(i.label, ctx.reader) || i.target.collection || i.target.category || "";
          return (
            <li key={n} className={bento && n === 0 ? "col-span-2 md:col-span-1 md:row-span-2" : ""}>
              <Go to={i.target} slug={ctx.shop.slug} className={`group relative block h-full overflow-hidden ${skin.card}`}>
                <ShopImage
                  src={photoOf(i.photo)}
                  alt=""
                  sizes="(min-width: 768px) 33vw, 50vw"
                  className={`${bento && n === 0 ? "aspect-[4/3] md:aspect-auto md:h-full" : "aspect-[4/5]"} w-full ${skin.photo} transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transition-none`}
                />
                {label && (
                  <span className="absolute inset-x-2 bottom-2 rounded-full bg-sf-surface/90 px-3 py-1.5 text-center text-sm font-semibold backdrop-blur">
                    {label}
                  </span>
                )}
              </Go>
            </li>
          );
        })}
      </ul>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 5
function ProductRow({ s, ctx }: { s: Section<"product_row">; ctx: PageCtx }) {
  const c = s.content;
  const items = rowProducts(c, ctx.products, ctx.bestIds);
  if (items.length === 0) return null;
  const title =
    txt(c.title, ctx.reader) ||
    (c.source === "bestsellers" ? t.shop.defaults.bestSellers : c.source === "collection" && c.collection ? c.collection : t.shop.defaults.newArrivals);
  const best = new Set(ctx.bestIds);
  return (
    <Wrap className="flex flex-col gap-5">
      <SectionTitle theme={ctx.theme} title={title} />
      {c.layout === "scroll" ? (
        <ul className="sf-scroller -mx-4 scroll-px-4 flex gap-3 overflow-x-auto px-4 pb-2">
          {items.map((p) => (
            <li key={p.id} className="w-[46%] shrink-0 sm:w-[31%] lg:w-[23%]">
              <ProductCard product={p} data={{ ...ctx.card(p), bestseller: c.source === "bestsellers" && best.has(p.id) }} sizes="(min-width: 1024px) 23vw, (min-width: 640px) 31vw, 46vw" />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((p) => (
            <li key={p.id}>
              <ProductCard product={p} data={ctx.card(p)} />
            </li>
          ))}
        </ul>
      )}
    </Wrap>
  );
}

// ------------------------------------------------------------------ 6
function Lookbook({ s, ctx }: { s: Section<"lookbook">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const items = s.content.items.filter((i) => i.photo);
  return (
    <Wrap className="flex flex-col gap-5">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.lookbook} />
      <ul className="sf-scroller -mx-4 scroll-px-4 flex gap-3 overflow-x-auto px-4 pb-2">
        {items.map((i, n) => {
          const title = txt(i.title, ctx.reader);
          return (
            <li key={n} className="w-[72%] shrink-0 sm:w-[40%] lg:w-[30%]">
              <Go to={i.target} slug={ctx.shop.slug} className="group relative block overflow-hidden">
                <ShopImage src={photoOf(i.photo)} alt={title} sizes="(min-width: 1024px) 30vw, 72vw" className={`aspect-[3/4] w-full ${skin.photo}`} />
                {title && (
                  <span className={`absolute bottom-3 start-3 max-w-[85%] bg-sf-surface/90 px-3 py-1.5 text-sm ${ctx.theme === "atelier" ? "font-sf-heading italic" : "rounded-full font-semibold"}`}>
                    {title}
                  </span>
                )}
              </Go>
            </li>
          );
        })}
      </ul>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 7
function PromoBanner({ s, ctx }: { s: Section<"promo_banner">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const c = s.content;
  const text = txt(c.text, ctx.reader);
  const button = txt(c.button, ctx.reader);
  const href = targetHref(ctx.shop.slug, c.target);
  return (
    <Wrap>
      <div className={`grid items-center overflow-hidden ${skin.card} ${c.photo ? "sm:grid-cols-2" : ""} ${ctx.theme === "pulse" ? "border-sf-accent shadow-[0_0_30px_-10px_var(--sf-accent)]" : ""}`}>
        {c.photo && <ShopImage src={photoOf(c.photo)} alt="" sizes="(min-width: 640px) 50vw, 100vw" className="aspect-[16/10] w-full sm:aspect-auto sm:h-full sm:min-h-60" />}
        <div className="flex flex-col items-start gap-4 p-6 md:p-10">
          <p className={`${skin.heading} text-2xl md:text-3xl`}>{text}</p>
          {button && href && (
            <Go to={c.target} slug={ctx.shop.slug} className={skin.button}>
              {button}
            </Go>
          )}
        </div>
      </div>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 8
function Occasions({ s, ctx }: { s: Section<"occasions">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const chips = s.content.chips.filter((c) => txt(c.label, ctx.reader) && targetHref(ctx.shop.slug, c.target));
  return (
    <Wrap className="flex flex-col gap-4">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.occasions} />
      <ul className="flex flex-wrap gap-2">
        {chips.map((c, n) => (
          <li key={n}>
            <Go to={c.target} slug={ctx.shop.slug} className={n % 3 === 0 ? skin.chipOn : skin.chip}>
              {txt(c.label, ctx.reader)}
            </Go>
          </li>
        ))}
      </ul>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 9
function ShadeFinderSection({ s, ctx }: { s: Section<"shade_finder">; ctx: PageCtx }) {
  const name = s.content.option_name;
  const shades = new Map<string, Shade>();
  for (const p of ctx.products) {
    for (const type of p.optionTypes) {
      if (type.name.trim() !== name) continue;
      for (const v of type.values) {
        if (!v.swatch) continue;
        const key = v.value.trim().toLowerCase();
        const shade = shades.get(key) ?? { name: v.value.trim(), swatch: v.swatch, productIds: [] };
        if (!shade.productIds.includes(p.id)) shade.productIds.push(p.id);
        shades.set(key, shade);
      }
    }
  }
  const list = [...shades.values()];
  const ids = new Set(list.flatMap((x) => x.productIds));
  const items = ctx.products.filter((p) => ids.has(p.id));
  return (
    <Wrap className="flex flex-col gap-5">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.shadeFinder} />
      <ShadeFinder shades={list} products={items} cards={Object.fromEntries(items.map((p) => [p.id, ctx.card(p)]))} theme={ctx.theme} />
    </Wrap>
  );
}

// ------------------------------------------------------------------ 10
function FlashDeal({ s, ctx }: { s: Section<"flash_deal">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const p = ctx.products.find((x) => x.id === s.content.product_id);
  if (!p || p.salePrice === null || !p.saleEndsAt) return null;
  const name = productText(p, "name", ctx.reader);
  return (
    <Wrap>
      <UntilEnd endsAt={p.saleEndsAt}>
        <div className={`grid overflow-hidden sm:grid-cols-2 ${skin.card} ${ctx.theme === "pulse" ? "border-sf-accent shadow-[0_0_36px_-10px_var(--sf-accent)]" : ""}`}>
          <Link href={`/${ctx.shop.slug}/p/${p.id}`} className="block">
            <ShopImage src={p.photos[0] ?? null} focus={p.photoFocus[0]} alt={name} sizes="(min-width: 640px) 50vw, 100vw" className="aspect-[4/5] w-full sm:aspect-square" />
          </Link>
          <div className="flex flex-col justify-center gap-4 p-6 md:p-10">
            <p className={skin.eyebrow}>
              <span aria-hidden className="sf-pulse-dot me-1.5 inline-block h-2 w-2 rounded-full bg-sf-accent align-middle" />
              {txt(s.content.title, ctx.reader) || t.shop.defaults.flashDeal}
            </p>
            <p className={`${skin.heading} text-2xl md:text-3xl`}>{name}</p>
            <p className="flex items-baseline gap-3">
              <span className="text-3xl font-bold text-sf-accent-text">{formatPrice(p.salePrice)}</span>
              <s className="text-lg text-sf-muted">{formatPrice(p.price)}</s>
            </p>
            {/* live countdown (the whole deal hides itself when it ends) */}
            <Countdown endsAt={p.saleEndsAt} />
            <Link href={`/${ctx.shop.slug}/p/${p.id}`} className={`${skin.button} w-fit`}>
              {t.shop.viewItem}
            </Link>
          </div>
        </div>
      </UntilEnd>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 11
function Steps({ s, ctx }: { s: Section<"steps">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const steps = s.content.steps.map((x) => txt(x, ctx.reader)).filter(Boolean);
  return (
    <Wrap className="flex flex-col gap-5">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.steps} />
      <ol className="grid gap-3 sm:grid-cols-3">
        {steps.map((x, i) => (
          <li key={i} className={`flex items-start gap-3 p-4 ${skin.card}`}>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sf-accent font-bold text-sf-on-accent">{i + 1}</span>
            <span className="pt-1.5 text-sm leading-relaxed">{x}</span>
          </li>
        ))}
      </ol>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 12
const BADGE_ICON: Record<TrustBadge, string> = {
  cod: "M3 7h18v10H3zM7 12h.01M17 12h.01M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
  all_governorates: "M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11Zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  exchange: "M4 9h13l-3-3M20 15H7l3 3",
  warranty: "M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Zm-3 9 2 2 4-4",
  original: "M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9L12 3Z",
  gift_wrap: "M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-2-3-5-3-5-1s3 1 5 1Zm0 0c2-3 5-3 5-1s-3 1-5 1Z",
};

function TrustBadges({ s, ctx }: { s: Section<"trust_badges">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const everywhere = deliversEverywhere(ctx.shop, ctx.areas);
  const badges = s.content.badges.filter((b) => (b !== "all_governorates" || everywhere) && (b !== "gift_wrap" || ctx.shop.giftWrapOn));
  const own = s.content.custom.map((x) => txt(x, ctx.reader)).filter(Boolean);
  return (
    <Wrap>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {badges.map((b) => (
          <li key={b} className={`flex items-center gap-3 p-3 ${skin.card}`}>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sf-accent-2 text-sf-on-accent-2">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d={BADGE_ICON[b]} />
              </svg>
            </span>
            <span className="text-sm font-semibold leading-tight">{t.shop.badges[b]}</span>
          </li>
        ))}
        {own.map((x, i) => (
          <li key={`own-${i}`} className={`flex items-center gap-3 p-3 ${skin.card}`}>
            <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sf-accent-2 text-lg text-sf-on-accent-2">✓</span>
            <span className="text-sm font-semibold leading-tight">{x}</span>
          </li>
        ))}
      </ul>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 13
function ReviewHighlight({ s, ctx }: { s: Section<"review_highlight">; ctx: PageCtx }) {
  const skin = SKINS[ctx.theme];
  const r = ctx.reviews.find((x) => x.id === s.content.review_id);
  if (!r) return null;
  const p = ctx.products.find((x) => x.id === r.productId);
  return (
    <Wrap>
      <figure className={`mx-auto flex max-w-2xl flex-col items-center gap-4 p-8 text-center ${skin.card}`}>
        <Stars avg={r.rating} count={1} size="md" />
        {r.text && <blockquote className={`${skin.heading} text-xl leading-snug md:text-2xl`}>“{r.text}”</blockquote>}
        <figcaption className="text-sm text-sf-muted">
          {fill(t.shop.reviewBy, { name: r.name })}
          {p && (
            <>
              {" · "}
              <Link href={`/${ctx.shop.slug}/p/${p.id}`} className="inline-flex min-h-11 items-center font-semibold text-sf-accent-text underline">
                {productText(p, "name", ctx.reader)}
              </Link>
            </>
          )}
        </figcaption>
      </figure>
    </Wrap>
  );
}

// ------------------------------------------------------------------ 14 + 15
function About({ s, ctx }: { s: Section<"about">; ctx: PageCtx }) {
  const text = txt(ctx.shop.aboutText, ctx.reader);
  return (
    <Wrap className="flex max-w-3xl flex-col gap-3">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.about} />
      <p className="whitespace-pre-line leading-relaxed text-sf-text/90">{text}</p>
    </Wrap>
  );
}

export function ContactButtons({ shop, theme, call = false }: { shop: StoreShop; theme: ThemeId; call?: boolean }) {
  const skin = SKINS[theme];
  const wa = shop.whatsappNumber?.replace(/\D/g, "");
  const links = [
    call && shop.whatsappNumber && { href: `tel:${shop.whatsappNumber}`, label: t.shop.call, ext: false },
    shop.mapsUrl && { href: shop.mapsUrl, label: t.shop.directions, ext: true },
    wa && { href: `https://wa.me/${wa}`, label: t.shop.whatsapp, ext: true },
    shop.instagram && { href: `https://instagram.com/${shop.instagram}`, label: t.shop.instagram, ext: true },
    shop.facebook && { href: shop.facebook, label: t.shop.facebook, ext: true },
  ].filter(Boolean) as { href: string; label: string; ext: boolean }[];
  if (links.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {links.map((l, i) => (
        <li key={l.label}>
          <a href={l.href} {...(l.ext ? { target: "_blank", rel: "noopener noreferrer" } : {})} className={i === 0 ? skin.button : skin.ghost}>
            {l.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Contact({ s, ctx }: { s: Section<"contact">; ctx: PageCtx }) {
  const text = txt(ctx.shop.contactText, ctx.reader);
  return (
    <Wrap className="flex max-w-3xl flex-col gap-4">
      <SectionTitle theme={ctx.theme} title={txt(s.content.title, ctx.reader) || t.shop.defaults.contact} />
      {text && <p className="whitespace-pre-line leading-relaxed">{text}</p>}
      <ContactButtons shop={ctx.shop} theme={ctx.theme} call />
    </Wrap>
  );
}

// ------------------------------------------------------------------ 16
function FooterLinks({ s, ctx }: { s: Section<"footer_links">; ctx: PageCtx }) {
  const links = s.content.links.filter((l) => txt(l.label, ctx.reader) && l.link);
  return (
    <div className="border-t border-sf-border bg-sf-surface">
      <Wrap className="py-6">
        <nav aria-label={t.shop.footerLinks}>
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {links.map((l, i) => (
              <li key={i}>
                <Go to={{ to: "link", link: l.link }} slug={ctx.shop.slug} className="inline-flex min-h-11 items-center text-sm font-medium hover:underline">
                  {txt(l.label, ctx.reader)}
                </Go>
              </li>
            ))}
          </ul>
        </nav>
      </Wrap>
    </div>
  );
}

/** Draws one section (only "live" ones are passed in). */
export function RenderSection({ section, ctx }: { section: AnySection; ctx: PageCtx }) {
  switch (section.type) {
    case "announcement": return <Announcement s={section} ctx={ctx} />;
    case "highlights": return <Highlights s={section} ctx={ctx} />;
    case "hero": return <Hero s={section} ctx={ctx} />;
    case "category_tiles": return <CategoryTiles s={section} ctx={ctx} />;
    case "product_row": return <ProductRow s={section} ctx={ctx} />;
    case "lookbook": return <Lookbook s={section} ctx={ctx} />;
    case "promo_banner": return <PromoBanner s={section} ctx={ctx} />;
    case "occasions": return <Occasions s={section} ctx={ctx} />;
    case "shade_finder": return <ShadeFinderSection s={section} ctx={ctx} />;
    case "flash_deal": return <FlashDeal s={section} ctx={ctx} />;
    case "steps": return <Steps s={section} ctx={ctx} />;
    case "trust_badges": return <TrustBadges s={section} ctx={ctx} />;
    case "review_highlight": return <ReviewHighlight s={section} ctx={ctx} />;
    case "about": return <About s={section} ctx={ctx} />;
    case "contact": return <Contact s={section} ctx={ctx} />;
    case "footer_links": return <FooterLinks s={section} ctx={ctx} />;
  }
}
