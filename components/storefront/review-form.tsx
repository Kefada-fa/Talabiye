"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { sendReviewAction } from "@/app/[slug]/review/[token]/actions";
import { fill, plural, t } from "@/lib/i18n";
import { photoUrl } from "@/lib/storefront/photos";
import { ImageError, prepareImage, PROOF_ACCEPT_ATTR, type PreparedImage } from "@/lib/settings/image";
import { firstNameOf, REVIEW_MAX_PHOTOS, REVIEW_MAX_TEXT } from "@/lib/reviews/review";
import type { ReviewItem, SentReview } from "@/lib/storefront/review-order";
import { ReviewCard } from "@/components/storefront/review-card";

const F = () => t.reviews.form;
type Thumb = "up" | "down";

/**
 * The review page (design D5·4): big 1–5 star buttons with a word under each,
 * optional thumbs per item, optional text, up to 3 photos, "Show my name as
 * Rami K. / Anonymous", Send. Afterwards: the thank-you screen with a preview.
 */
export function ReviewForm({ slug, token, items, nameShort, needApproval, shopName, homeHref, card, button }: {
  slug: string; token: string; items: ReviewItem[]; nameShort: string | null; needApproval: boolean;
  shopName: string; homeHref: string; card: string; button: string;
}) {
  const [stars, setStars] = useState(0);
  const [thumbs, setThumbs] = useState<Record<string, Thumb>>({});
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<PreparedImage[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [showName, setShowName] = useState(nameShort !== null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentReview | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const textId = useId();
  const starsId = useId();
  const words = F().words;

  // Free the photo previews when leaving.
  const urls = useRef<string[]>([]);
  useEffect(() => {
    urls.current = photos.map((p) => p.url);
  }, [photos]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  if (sent) return <ThankYou review={sent} firstName={firstNameOf(nameShort)} shopName={shopName} homeHref={homeHref} card={card} button={button} />;

  async function addPhotos(list: FileList | null) {
    if (!list) return;
    setError(null);
    setPreparing(true);
    try {
      const next = [...photos];
      for (const file of Array.from(list)) {
        if (next.length >= REVIEW_MAX_PHOTOS) break;
        next.push(await prepareImage(file, "proof"));
      }
      setPhotos(next);
    } catch (e) {
      setError(e instanceof ImageError ? e.message : F().photoBad);
    } finally {
      setPreparing(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function send() {
    setError(null);
    if (stars < 1) return setError(F().chooseStars);
    const fd = new FormData();
    fd.set("stars", String(stars));
    fd.set("text", text);
    fd.set("show_name", showName ? "1" : "0");
    fd.set("thumbs", JSON.stringify(thumbs));
    photos.forEach((p, i) => fd.append("photo", new File([p.blob], `photo-${i + 1}.${p.ext}`, { type: p.type })));
    start(async () => {
      const r = await sendReviewAction(slug, token, fd);
      if (r.ok) setSent(r.review);
      else setError(r.error);
    });
  }

  const chip = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border px-4 text-sm font-semibold";
  return (
    <div className="flex flex-col gap-6">
      {/* 1. Stars */}
      <section className={`flex flex-col gap-3 p-4 ${card}`}>
        <h2 id={starsId} className="font-semibold">{F().starsQ}</h2>
        <div role="radiogroup" aria-labelledby={starsId} className="grid grid-cols-5 gap-1.5">
          {[1, 2, 3, 4, 5].map((n) => {
            const on = n <= stars;
            return (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={stars === n}
                aria-label={plural(n, F().starButton, { word: words[n - 1] })}
                onClick={() => setStars(n)}
                className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-2xl border px-1 py-2 ${stars === n ? "border-sf-accent bg-sf-bg" : "border-sf-border"}`}
              >
                <span aria-hidden className={`text-3xl leading-none ${on ? "text-sf-accent-text" : "text-sf-border"}`}>★</span>
                <span aria-hidden className={`text-[11px] leading-tight sm:text-xs ${stars === n ? "font-semibold" : "text-sf-muted"}`}>{words[n - 1]}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Thumbs per item (optional) */}
      {items.length > 0 && (
        <section className={`flex flex-col gap-3 p-4 ${card}`}>
          <h2 className="font-semibold">{F().itemsQ}</h2>
          <ul className="flex flex-col gap-3">
            {items.map((i) => {
              const set = (v: Thumb) => setThumbs((th) => {
                const next = { ...th };
                if (next[i.productId] === v) delete next[i.productId];
                else next[i.productId] = v;
                return next;
              });
              const v = thumbs[i.productId];
              return (
                <li key={i.productId} className="flex flex-wrap items-center gap-3">
                  {i.photo && (
                    // eslint-disable-next-line @next/next/no-img-element -- the order line's photo
                    <img src={photoUrl(i.photo)} alt="" className="h-14 w-12 shrink-0 rounded-lg object-cover" />
                  )}
                  <div className="me-auto min-w-0">
                    <p className="font-semibold [overflow-wrap:anywhere]">{i.name}</p>
                    {i.optionLabel && <p className="text-sm text-sf-muted">{i.optionLabel}</p>}
                  </div>
                  <div className="flex gap-2">
                    <button type="button" aria-pressed={v === "up"} aria-label={fill(F().up, { name: i.name })} onClick={() => set("up")}
                      className={`${chip} ${v === "up" ? "border-sf-positive bg-sf-positive text-sf-on-positive" : "border-sf-border"}`}>
                      <span aria-hidden>👍</span>
                    </button>
                    <button type="button" aria-pressed={v === "down"} aria-label={fill(F().down, { name: i.name })} onClick={() => set("down")}
                      className={`${chip} ${v === "down" ? "border-sf-text bg-sf-text text-sf-bg" : "border-sf-border"}`}>
                      <span aria-hidden>👎</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* 3. Text + photos */}
      <section className={`flex flex-col gap-4 p-4 ${card}`}>
        <label htmlFor={textId} className="flex flex-col gap-1.5">
          <span className="font-semibold">{F().textLabel}</span>
          <textarea id={textId} value={text} maxLength={REVIEW_MAX_TEXT} rows={4} onChange={(e) => setText(e.target.value)}
            className="rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-base text-sf-text focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30" />
          <span className="self-end text-xs text-sf-muted">{fill(F().textCount, { n: text.length })}</span>
        </label>
        <div className="flex flex-col gap-2">
          <p className="font-semibold">{F().photosLabel}</p>
          <ul className="flex flex-wrap gap-2">
            {photos.map((p, i) => (
              <li key={p.url} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (object URL) */}
                <img src={p.url} alt="" className="h-20 w-20 rounded-xl border border-sf-border object-cover" />
                <button type="button" aria-label={fill(F().removePhoto, { n: i + 1 })}
                  onClick={() => { URL.revokeObjectURL(p.url); setPhotos((ps) => ps.filter((x) => x !== p)); }}
                  className="absolute -end-2 -top-2 flex h-11 w-11 items-center justify-center">
                  <span aria-hidden className="flex h-7 w-7 items-center justify-center rounded-full bg-sf-text text-sm text-sf-bg">×</span>
                </button>
              </li>
            ))}
            {photos.length < REVIEW_MAX_PHOTOS && (
              <li>
                <label className={`flex h-20 w-20 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-sf-border text-center text-xs ${preparing ? "opacity-60" : ""}`}>
                  <span aria-hidden className="text-2xl leading-none">+</span>
                  <span>{preparing ? F().preparing : F().addPhoto}</span>
                  <input ref={fileRef} type="file" accept={PROOF_ACCEPT_ATTR} multiple disabled={preparing} className="sr-only"
                    onChange={(e) => addPhotos(e.target.files)} />
                </label>
              </li>
            )}
          </ul>
        </div>
      </section>

      {/* 4. Name */}
      {nameShort && (
        <fieldset className={`flex flex-col gap-2 p-4 ${card}`}>
          {/* "Show my name as" is said once (the legend); each radio is named by its own text. */}
          <legend className="mb-1 font-semibold">{F().nameQ}</legend>
          <div className="flex flex-wrap gap-2">
            {[{ on: true, label: nameShort, value: "name" }, { on: false, label: t.reviews.anonymous, value: "anonymous" }].map((o) => (
              <label key={o.value} className={`${chip} cursor-pointer ${showName === o.on ? "border-sf-accent bg-sf-bg" : "border-sf-border"}`}>
                <input type="radio" name="show-name" value={o.value} aria-label={o.label} checked={showName === o.on} onChange={() => setShowName(o.on)} className="h-4 w-4 accent-[var(--sf-accent)]" />
                <span aria-hidden className="[overflow-wrap:anywhere]">{o.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {/* 5. Send */}
      <div className="flex flex-col gap-2">
        {error && <p role="alert" className="sf-notice">{error}</p>}
        <button type="button" onClick={send} disabled={pending || preparing} className={`min-h-12 w-full px-6 font-semibold ${button}`}>
          {pending ? F().sending : F().send}
        </button>
        <p className="text-center text-sm text-sf-muted">{needApproval ? F().noteCheck : F().noteNoCheck}</p>
      </div>
    </div>
  );
}

/** "Thank you" + how the review looks (or will look once the shop approves it). */
export function ThankYou({ review, firstName, shopName, homeHref, card, button }: {
  review: SentReview; firstName: string | null; shopName: string; homeHref: string; card: string; button: string;
}) {
  const line = review.status === "approved" ? F().thanksLive : review.status === "hidden" ? fill(F().thanksHidden, { shop: shopName }) : F().thanksPending;
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="flex flex-col gap-4">
      <h2 ref={ref} tabIndex={-1} className="text-xl font-semibold outline-none">{firstName ? fill(F().thanksName, { name: firstName }) : F().thanks}</h2>
      <p role="status">{line}</p>
      {review.status !== "hidden" && <ReviewCard review={review} shopName={shopName} card={card} />}
      <Link href={homeHref} className={`inline-flex min-h-12 items-center justify-center px-6 font-semibold ${button}`}>{F().back}</Link>
    </div>
  );
}
