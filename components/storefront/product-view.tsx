"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useCart } from "@/lib/cart/cart";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import {
  findVariant,
  inStock,
  isAvailable,
  listPrice,
  maxQuantity,
  optionText,
  priceRange,
  unitPrice,
} from "@/lib/storefront/pricing";
import { SKINS } from "@/lib/storefront/skins";
import type { ThemeId } from "@/lib/storefront/themes";
import { MAX_CART_LINES, type StoreOptionType, type StoreProduct } from "@/lib/storefront/types";
import { lbpAmount, videoEmbed } from "@/lib/storefront/view";
import type { Currency } from "@/lib/storefront/currency";
import { CurrencySwitch } from "./currency-switch";
import { SizeGuideLink } from "./size-guide-sheet";
import type { SizeGuide } from "@/lib/storefront/size-guide";
import { PhotoViewer } from "@/components/photo/photo-viewer";
import { flyToCart } from "@/lib/cart/ui";
import { ShopImage } from "./shop-image";
import { Stars } from "./kit";
import { QuantityPicker } from "./quantity-picker";
import { shopCookiePath, shopHref } from "@/lib/storefront/shop-url";
import { choicesTotal, hasChoices, NO_CHOICES, type LineChoices, type StoreAddonGroup, type StoreDealStep } from "@/lib/restaurant/choices";
import type { DishState } from "@/lib/restaurant/dish";
import { availLabel } from "@/lib/restaurant/dish-view";
import type { Reader } from "@/lib/storefront/view";
import { choiceLines, DishChoices, missingChoice, type DealItemInfo } from "./dish-choices";
import { DishBadges } from "./dish-badges";
import { BackInStock } from "./back-in-stock";
import { soldOutChoices } from "@/lib/storefront/back-in-stock";
import { GoesWith, type GoesWithItem } from "./goes-with";

/** Restaurant data for one item page (null on other shops). */
export type DishData = {
  state: DishState;
  groups: StoreAddonGroup[];
  steps: StoreDealStep[];
  dealItems: Record<string, DealItemInfo>;
  goesWith: GoesWithItem[];
  badges: boolean; // the shop shows dish badges
  now: number;
};

type Slide = { kind: "photo"; index: number } | { kind: "video" };

/**
 * The product page's interactive part: gallery (swipe, dots, full-screen
 * pinch zoom, video slide), option picker (colour dots or chips, sold-out
 * values crossed out — product-neutral: the seller's own option names),
 * quantity, "Add to cart", and a sticky add-to-cart bar.
 * Choosing an option value that has its own photo shows that photo.
 */
export function ProductView({
  slug,
  base,
  product,
  name,
  theme,
  lowStockAt,
  maxPieces,
  sizeGuide,
  lbpRate,
  currency,
  rating,
  reader,
  dish = null,
  backInStock = false,
  children,
}: {
  slug: string;
  base: string;
  product: StoreProduct;
  name: string;
  theme: ThemeId;
  lowStockAt: number;
  maxPieces: number; // the shop's "max pieces" setting
  /** The item's size guide (its own or its collection's), next to that option. */
  sizeGuide?: { guide: SizeGuide; option: string | null; photoUrl: string | null } | null;
  lbpRate: number | null;
  currency: Currency; // price display (USD first; LBP = display only)
  rating: { avg: number; count: number } | null;
  reader: Reader;
  /** Restaurant: add-ons, leave-out, note, meal deal steps, badges. */
  dish?: DishData | null;
  /** Step 14.4: the shop takes "Tell me when it's back" requests (never Restaurant mode). */
  backInStock?: boolean;
  children?: React.ReactNode; // description, details… (drawn on the server)
}) {
  const skin = SKINS[theme];
  const { add } = useCart(slug);
  const types = product.optionTypes;
  const hasOptions = types.length > 0;

  // ---- gallery slides: photos + the video at its chosen place
  const slides: Slide[] = product.photos.map((_, index) => ({ kind: "photo", index }));
  if (product.video) slides.splice(Math.min(product.video.position, slides.length), 0, { kind: "video" });
  if (slides.length === 0) slides.push({ kind: "photo", index: -1 });
  const [current, setCurrent] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);

  function goTo(i: number) {
    const box = track.current;
    const el = box?.children[i] as HTMLElement | undefined;
    if (!box || !el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Measured on screen: works left-to-right AND right-to-left, and never
    // scrolls the page itself.
    box.scrollBy({ left: el.getBoundingClientRect().left - box.getBoundingClientRect().left, behavior: reduced ? "auto" : "smooth" });
    setCurrent(i);
  }
  function onScroll() {
    const el = track.current;
    if (!el) return;
    const i = Math.round(Math.abs(el.scrollLeft) / Math.max(1, el.clientWidth));
    if (i !== current) setCurrent(Math.min(slides.length - 1, i));
  }

  // ---- options
  const [chosen, setChosen] = useState<Record<string, string | undefined>>(() =>
    Object.fromEntries(types.filter((tp) => tp.values.length === 1).map((tp) => [tp.id, tp.values[0].id])),
  );
  const [quantity, setQuantity] = useState(1);
  const [message, setMessage] = useState<"added" | "full" | null>(null);

  const variant = hasOptions ? findVariant(product, chosen) : null;
  const allChosen = types.every((tp) => chosen[tp.id]);
  const max = maxQuantity(product, variant, maxPieces);
  const qty = Math.min(quantity, Math.max(1, max));
  const soldOut = !isAvailable(product) || dish?.state === "soldOut";
  const later = dish?.state === "later";
  const comboSoldOut = hasOptions && allChosen && (!variant || !inStock(variant.stock));
  const missing = types.filter((tp) => !chosen[tp.id]).map((tp) => tp.name);

  // ---- restaurant picks (add-ons, leave out, note, meal deal)
  const [picks, setPicks] = useState<LineChoices>(NO_CHOICES);
  const groups = dish?.groups ?? [];
  const steps = dish?.steps ?? [];
  const hasPicker = groups.length > 0 || steps.length > 0 || product.leaveOut.length > 0 || product.kitchenNoteOn;
  const extra = dish ? choicesTotal(groups, steps, picks) : 0;
  const needs = dish && missing.length === 0 ? missingChoice(groups, steps, picks, dish.dealItems, reader, dish.now) : null;
  const canAdd = !soldOut && !later && allChosen && !comboSoldOut && max > 0 && !needs;
  const trackedStock = hasOptions ? (variant?.stock ?? null) : product.stock;
  const waitChoices = backInStock ? soldOutChoices(product) : [];

  const range = priceRange(product);
  const plus = (n: number) => Math.round((n + extra) * 100) / 100;
  const shownUnit = !hasOptions || variant ? plus(unitPrice(product, variant)) : null;
  const shownList = !hasOptions || variant ? plus(listPrice(product, variant)) : null;
  const priceText =
    shownUnit !== null ? formatPrice(shownUnit) : range.min === range.max ? formatPrice(range.min) : fill(t.product.from, { price: formatPrice(range.min) });
  const lbp = lbpAmount(shownUnit ?? range.min, lbpRate);
  const onSale = shownList !== null && shownUnit !== null && shownList > shownUnit;

  function choose(type: StoreOptionType, valueId: string) {
    const next = { ...chosen, [type.id]: valueId };
    setChosen(next);
    // A new option can have less stock: lower the quantity if it's now too high.
    const nextVariant = findVariant(product, next);
    if (nextVariant) setQuantity((q) => Math.max(1, Math.min(q, maxQuantity(product, nextVariant, maxPieces) || 1)));
    setMessage(null);
    const v = type.values.find((x) => x.id === valueId);
    if (v?.photoIndex !== null && v?.photoIndex !== undefined) {
      const slide = slides.findIndex((s) => s.kind === "photo" && s.index === v.photoIndex);
      if (slide >= 0) goTo(slide);
    }
  }
  const valueAvailable = (type: StoreOptionType, valueId: string) => {
    const other = types.find((tp) => tp.id !== type.id);
    const otherValue = other ? chosen[other.id] : undefined;
    return product.variants.some((v) => {
      const mine = type.position === 1 ? v.value1Id : v.value2Id;
      const theirs = type.position === 1 ? v.value2Id : v.value1Id;
      return mine === valueId && (!otherValue || theirs === otherValue) && inStock(v.stock);
    });
  };
  const soldOutEverywhere = (type: StoreOptionType, valueId: string) =>
    !product.variants.some((v) => (type.position === 1 ? v.value1Id : v.value2Id) === valueId && inStock(v.stock));

  const router = useRouter();
  function handleAdd() {
    if (!canAdd) return;
    const ok = add(
      {
        productId: product.id,
        variantId: variant?.id ?? null,
        name: product.name,
        optionText: optionText(product, variant),
        unitPrice: plus(unitPrice(product, variant)),
        listPrice: plus(listPrice(product, variant)),
        maxQuantity: max,
        imageUrl: product.photos[0] ?? null,
        ...(dish && hasChoices(picks)
          ? { choices: picks, choiceLines: choiceLines(groups, steps, product.leaveOut, picks, dish.dealItems, reader) }
          : {}),
      },
      qty,
    );
    setMessage(ok ? "added" : "full");
    if (ok && hasPicker) setPicks(NO_CHOICES);
    // A small copy of the photo flies to the cart (none for reduced motion).
    if (ok) flyToCart((track.current?.children[current] as HTMLElement | undefined) ?? null, product.photos[0] ?? null);
    // Restaurant dishes: like closing a popup — back to the menu once the photo has flown.
    if (ok && dish) window.setTimeout(() => router.push(shopHref(base, "/")), 700);
  }

  // ---- sticky bar: shows when the main button scrolls out of view
  const mainButton = useRef<HTMLDivElement>(null);
  const [sticky, setSticky] = useState(false);
  useEffect(() => {
    const el = mainButton.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSticky(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    // Lifts the floating WhatsApp button above the bar.
    document.documentElement.style.setProperty("--sf-bar", sticky && !soldOut ? "76px" : "0px");
    return () => {
      document.documentElement.style.removeProperty("--sf-bar");
    };
  }, [sticky, soldOut]);

  const buttonLabel =
    missing.length > 0
      ? fill(t.product.choose, { option: missing.join(" & ") })
      : needs
        ? needs
        : dish && shownUnit !== null
          ? fill(product.kind === "deal" ? t.dish.addMeal : t.dish.addToOrder, { price: formatPrice(Math.round(shownUnit * qty * 100) / 100) })
          : t.product.addToCart;
  const chosenText = optionText(product, variant);

  return (
    <div className="grid gap-6 md:grid-cols-2 md:gap-10">
      {/* ---------------- gallery ---------------- */}
      <div className="flex min-w-0 flex-col gap-2 md:sticky md:top-20 md:self-start">
        <div className="relative">
          <div
            ref={track}
            onScroll={onScroll}
            className={`sf-scroller flex overflow-x-auto ${skin.photo}`}
            aria-roledescription="carousel"
            aria-label={fill(t.product.gallery, { name })}
          >
            {slides.map((s, i) => (
              <div key={i} className="w-full shrink-0" aria-roledescription="slide" aria-label={fill(t.product.photoN, { n: i + 1, total: slides.length })}>
                {s.kind === "video" ? (
                  product.video && <VideoSlide video={product.video} fallbackPoster={product.photos[0] ?? null} name={name} />
                ) : s.index < 0 ? (
                  <ShopImage src={null} alt={name} className="aspect-[4/5] w-full" />
                ) : (
                  <button type="button" className="block w-full cursor-zoom-in" onClick={() => setViewer(s.index)} aria-label={fill(t.product.fullScreen, { n: i + 1 })}>
                    <ShopImage
                      src={product.photos[s.index]}
                      focus={product.photoFocus[s.index]}
                      alt={`${name} ${i + 1}`}
                      sizes="(min-width: 768px) 50vw, 100vw"
                      preload={i === 0}
                      className="aspect-[4/5] w-full"
                    />
                  </button>
                )}
              </div>
            ))}
          </div>
          {slides.length > 1 && (
            <>
              <button type="button" aria-label={t.product.prev} onClick={() => goTo(Math.max(0, current - 1))} disabled={current === 0}
                className="absolute start-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-sf-surface/85 text-xl shadow disabled:opacity-0 md:flex rtl:rotate-180">‹</button>
              <button type="button" aria-label={t.product.next} onClick={() => goTo(Math.min(slides.length - 1, current + 1))} disabled={current === slides.length - 1}
                className="absolute end-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-sf-surface/85 text-xl shadow disabled:opacity-0 md:flex rtl:rotate-180">›</button>
            </>
          )}
        </div>
        {slides.length > 1 && (
          <div className="flex justify-center">
            {slides.map((s, i) => (
              <button key={i} type="button" aria-label={s.kind === "video" ? t.product.video : fill(t.product.goTo, { n: i + 1 })} aria-current={i === current} onClick={() => goTo(i)} className="flex h-11 w-7 items-center justify-center">
                <span className={`block rounded-full transition-all ${i === current ? "h-2 w-5 bg-sf-text" : "h-2 w-2 bg-sf-border"}`} />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ---------------- info + buying ---------------- */}
      <div className="flex min-w-0 flex-col gap-5">
        <h1 className={`${skin.heading} text-3xl md:text-4xl`}>{name}</h1>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className={`${lbp ? "sf-cur-usd " : ""}text-2xl font-bold ${onSale ? "text-sf-accent-text" : ""}`}>{priceText}</span>
          {lbp && (
            <span className={`sf-cur-lbp text-2xl font-bold ${onSale ? "text-sf-accent-text" : ""}`}>
              {shownUnit === null && range.min !== range.max ? fill(t.product.from, { price: fill(t.shop.lbp, { amount: lbp }) }) : fill(t.shop.lbp, { amount: lbp })}
            </span>
          )}
          {onSale && (
            <>
              <s className="text-lg text-sf-muted">{formatPrice(shownList)}</s>
              <span className="rounded-full bg-sf-accent px-2.5 py-0.5 text-xs font-bold text-sf-on-accent">{t.product.sale}</span>
            </>
          )}
          {rating && (
            <a href="#reviews" className="inline-flex min-h-11 items-center">
              <Stars avg={rating.avg} count={rating.count} />
            </a>
          )}
          {lbp && <span className="sf-cur-usd basis-full text-sm text-sf-muted">{fill(t.shop.lbp, { amount: lbp })}</span>}
          {lbp && <span className="sf-cur-lbp basis-full text-sm text-sf-muted">{priceText}</span>}
          {lbp && <CurrencySwitch cookiePath={shopCookiePath(base)} current={currency} className="basis-full" />}
        </div>

        {dish?.badges && <DishBadges product={product} facts />}

        {/* No options: the guide sits under the price. */}
        {sizeGuide && types.length === 0 && <SizeGuideLink {...sizeGuide} />}

        {types.map((type) => {
          const dots = type.values.some((v) => v.swatch);
          const chosenValue = type.values.find((v) => v.id === chosen[type.id]);
          return (
            <fieldset key={type.id}>
              {/* The seller's own option name ("Colour", "Size"…) + the chosen value. */}
              <legend className="mb-2 flex w-full flex-wrap items-center justify-between gap-x-3 text-sm font-semibold">
                <span>
                  {type.name}
                  {chosenValue && <span className="font-normal text-sf-muted">: {chosenValue.value}</span>}
                </span>
                {sizeGuide && sizeGuide.option === type.name && <SizeGuideLink {...sizeGuide} />}
              </legend>
              <div className="flex flex-wrap gap-2">
                {type.values.map((v) => {
                  const selected = chosen[type.id] === v.id;
                  const gone = soldOutEverywhere(type, v.id);
                  const dimmed = !selected && !valueAvailable(type, v.id);
                  if (dots && v.swatch) {
                    return (
                      <button
                        key={v.id}
                        type="button"
                        disabled={gone}
                        aria-pressed={selected}
                        aria-label={gone ? `${v.value} — ${t.product.soldOut}` : v.value}
                        title={v.value}
                        onClick={() => choose(type, v.id)}
                        className={`relative flex h-11 w-11 items-center justify-center rounded-full border-2 ${selected ? "border-sf-text" : "border-transparent"} ${gone ? "cursor-not-allowed opacity-50" : dimmed ? "opacity-60" : ""}`}
                      >
                        <span className="h-8 w-8 rounded-full border border-sf-border" style={{ backgroundColor: v.swatch }} />
                        {gone && <span aria-hidden className="absolute h-0.5 w-10 rotate-45 bg-sf-text" />}
                      </button>
                    );
                  }
                  return (
                    <button
                      key={v.id}
                      type="button"
                      disabled={gone}
                      aria-pressed={selected}
                      onClick={() => choose(type, v.id)}
                      className={`${selected ? skin.chipOn : skin.chip} ${gone ? "cursor-not-allowed line-through opacity-50" : dimmed ? "border-dashed opacity-70" : ""}`}
                    >
                      {v.value}
                      {gone && <span className="sr-only"> — {t.product.soldOut}</span>}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        {dish && hasPicker && !soldOut && (
          <DishChoices
            idBase={`dish-${product.id}`}
            groups={groups}
            steps={steps}
            dealItems={dish.dealItems}
            leaveOut={product.leaveOut}
            kitchenNoteOn={product.kitchenNoteOn}
            reader={reader}
            value={picks}
            onChange={(v) => {
              setPicks(v);
              setMessage(null);
            }}
            now={dish.now}
          />
        )}

        {soldOut ? (
          <p className="font-semibold text-sf-accent-text">{dish?.state === "soldOut" && isAvailable(product) ? t.dish.soldOutToday : t.product.outOfStock}</p>
        ) : later ? (
          <p className="font-semibold text-sf-accent-text">{availLabel(product.avail, dish?.now ?? 0)}</p>
        ) : (
          <>
            {comboSoldOut && <p className="text-sm font-semibold text-sf-accent-text">{t.product.combinationSoldOut}</p>}
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-sm font-semibold">{t.product.quantity}</span>
              <QuantityPicker tone="theme" value={missing.length > 0 ? 1 : qty} max={missing.length > 0 ? 1 : Math.max(1, max)} onChange={(n) => { setQuantity(n); setMessage(null); }} />
              {missing.length > 0 && (
                // Options first: the + stays off until the customer chooses (uses the option's own names).
                <span className="text-sm text-sf-muted">{fill(t.product.chooseFirst, { option: missing.join(" & ") })}</span>
              )}
              {trackedStock !== null && trackedStock > 0 && trackedStock <= lowStockAt && (
                <span className="text-sm font-semibold text-sf-accent-text">{fill(t.product.onlyLeft, { count: trackedStock })}</span>
              )}
            </div>
            <div ref={mainButton}>
              <button type="button" onClick={handleAdd} disabled={!canAdd} className={`${skin.button} min-h-12 w-full text-base disabled:opacity-45`}>
                {buttonLabel}
              </button>
            </div>
          </>
        )}
        {backInStock && waitChoices.length > 0 && dish?.state !== "soldOut" && (
          <BackInStock slug={slug} productId={product.id} choices={waitChoices} current={variant?.id ?? null}
            optionNames={types.map((tp) => tp.name)} buttonClass={skin.button} quiet={!soldOut && !comboSoldOut} />
        )}
        <div aria-live="polite" className="min-h-6 text-sm">
          {message === "added" && (
            <p className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">{t.product.added}</span>
              <Link href={shopHref(base, "/cart")} className="inline-flex min-h-11 items-center font-semibold text-sf-accent-text underline underline-offset-4">{t.product.viewCart}</Link>
            </p>
          )}
          {message === "full" && <p className="font-semibold text-sf-accent-text">{fill(t.product.cartFull, { max: MAX_CART_LINES })}</p>}
        </div>

        {dish && dish.goesWith.length > 0 && <GoesWith slug={slug} base={base} items={dish.goesWith} />}

        {children}
      </div>

      {/* ---------------- sticky add-to-cart bar ---------------- */}
      {!soldOut && !later && sticky && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-sf-border bg-sf-bg/95 px-4 py-3 backdrop-blur" style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}>
          <div className="mx-auto flex max-w-[1200px] items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{name}</p>
              <p className="truncate text-xs text-sf-muted">{chosenText ? fill(t.product.stickyChosen, { options: chosenText, price: priceText }) : priceText}</p>
            </div>
            <button type="button" onClick={handleAdd} disabled={!canAdd} className={`${skin.button} shrink-0 disabled:opacity-45`}>
              {missing.length > 0 ? fill(t.product.choose, { option: missing[0] }) : needs ? needs : t.product.stickyAdd}
            </button>
          </div>
        </div>
      )}

      {viewer !== null && (
        <PhotoViewer photos={product.photos.map((url, i) => ({ url, alt: `${name} ${i + 1}` }))} start={viewer} onClose={() => setViewer(null)} />
      )}
    </div>
  );
}

/**
 * The item video as a gallery slide: the poster shows first and nothing
 * loads until tapped (preload="none"). Uploads play muted with a sound
 * button; Instagram / TikTok / YouTube embeds load only on tap.
 */
function VideoSlide({ video, fallbackPoster, name }: { video: NonNullable<StoreProduct["video"]>; fallbackPoster: string | null; name: string }) {
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const ref = useRef<HTMLVideoElement>(null);
  const poster = video.poster ?? fallbackPoster;
  const embed = video.kind === "link" ? videoEmbed(video.src) : null;

  const play = () => {
    ref.current?.play().catch(() => {});
  };

  if (video.kind === "upload") {
    return (
      <div className="relative aspect-[4/5] w-full bg-black">
        <video
          ref={ref}
          src={video.src}
          poster={poster ?? undefined}
          preload="none"
          muted={muted}
          playsInline
          loop
          className="h-full w-full object-cover"
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
          onClick={() => ref.current?.pause()}
        />
        {!playing && <PlayButton onClick={play} label={t.shop.playVideo} />}
        {playing && (
          <button type="button" onClick={() => setMuted(!muted)} aria-label={muted ? t.shop.soundOn : t.shop.soundOff}
            className="absolute bottom-3 end-3 flex h-11 w-11 items-center justify-center rounded-full bg-sf-surface/90 text-sf-text shadow">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
              {muted ? <path d="m17 9 4 6m0-6-4 6" /> : <path d="M17 8a5 5 0 0 1 0 8" />}
            </svg>
          </button>
        )}
      </div>
    );
  }

  // A link: the cover first; the embed loads on tap (or the link opens).
  return (
    <div className="relative aspect-[4/5] w-full bg-black">
      {playing && embed ? (
        <iframe src={embed} title={`${t.product.video}: ${name}`} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen className="h-full w-full border-0" />
      ) : (
        <>
          <ShopImage src={poster} alt={`${t.product.video}: ${name}`} sizes="(min-width: 768px) 50vw, 100vw" className="absolute inset-0 h-full w-full" />
          {embed ? (
            <PlayButton onClick={() => setPlaying(true)} label={t.shop.playVideo} />
          ) : (
            <a href={video.src} target="_blank" rel="noopener noreferrer" aria-label={t.product.openVideo} className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-sf-surface/90 text-sf-text shadow-lg">
                <svg viewBox="0 0 24 24" className="h-7 w-7 translate-x-0.5" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>
              </span>
            </a>
          )}
        </>
      )}
    </div>
  );
}

function PlayButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="absolute inset-0 flex items-center justify-center bg-black/10">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-sf-surface/90 text-sf-text shadow-lg">
        <svg viewBox="0 0 24 24" className="h-7 w-7 translate-x-0.5 rtl:-scale-x-100" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>
      </span>
    </button>
  );
}
