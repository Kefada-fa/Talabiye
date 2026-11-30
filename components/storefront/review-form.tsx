"use client";

import { useId, useState, useTransition } from "react";
import { submitReviewAction } from "@/app/[slug]/review/[token]/actions";
import { fill, t } from "@/lib/i18n";
import { photoUrl } from "@/lib/storefront/photos";

type Item = { productId: string; name: string; optionLabel: string | null; photo: string | null; reviewed: boolean };
const r = () => t.shop.review;

/** One card per item: 1–5 stars + optional text; the name is shared. */
export function ReviewForm({ slug, token, items, card, button }: { slug: string; token: string; items: Item[]; card: string; button: string }) {
  const nameId = useId();
  const [name, setName] = useState("");
  return (
    <div className="flex flex-col gap-5">
      <label htmlFor={nameId} className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">{r().yourName}</span>
        <input id={nameId} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="given-name"
          className="min-h-12 rounded-xl border border-sf-border bg-sf-surface px-4 text-base text-sf-text focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30" />
        <span className="text-xs text-sf-muted">{r().yourNameHint}</span>
      </label>
      {items.map((i) => (
        <ItemReview key={i.productId} slug={slug} token={token} item={i} name={name} card={card} button={button} />
      ))}
    </div>
  );
}

function ItemReview({ slug, token, item, name, card, button }: { slug: string; token: string; item: Item; name: string; card: string; button: string }) {
  const [rating, setRating] = useState(0);
  const [text, setText] = useState("");
  const [done, setDone] = useState<null | "approved" | "pending">(item.reviewed ? "approved" : null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const group = useId();

  function send() {
    setError(null);
    if (rating < 1) return setError(r().chooseRating);
    start(async () => {
      const res = await submitReviewAction(slug, token, item.productId, rating, name, text);
      if (res.ok) setDone(res.status);
      else setError(res.error);
    });
  }

  return (
    <section className={`flex flex-col gap-3 p-4 ${card}`}>
      <div className="flex items-center gap-3">
        {item.photo && (
          // eslint-disable-next-line @next/next/no-img-element -- the order line's photo
          <img src={photoUrl(item.photo)} alt="" className="h-16 w-14 shrink-0 rounded-lg object-cover" />
        )}
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{item.name}</p>
          {item.optionLabel && <p className="text-sm text-sf-muted">{item.optionLabel}</p>}
        </div>
      </div>
      {done ? (
        <p role="status" className="font-semibold text-sf-accent-text">{item.reviewed ? r().done : done === "pending" ? r().thanksPending : r().thanks}</p>
      ) : (
        <>
          <fieldset>
            <legend className="mb-1 text-sm font-semibold">{fill(r().rating, { name: item.name })}</legend>
            {/* Stars as radio buttons: keyboard + screen-reader friendly. */}
            <div className="flex gap-1" role="radiogroup">
              {[1, 2, 3, 4, 5].map((n) => (
                <label key={n} className="cursor-pointer">
                  <input type="radio" name={group} value={n} checked={rating === n} onChange={() => setRating(n)} className="peer sr-only" />
                  <span aria-hidden className={`flex h-11 w-11 items-center justify-center text-3xl peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-sf-accent ${n <= rating ? "text-sf-accent-text" : "text-sf-border"}`}>★</span>
                  <span className="sr-only">{n === 1 ? r().star : fill(r().stars, { n })}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold">{r().text}</span>
            <textarea value={text} maxLength={1000} rows={3} onChange={(e) => setText(e.target.value)}
              className="rounded-xl border border-sf-border bg-sf-surface px-4 py-3 text-base text-sf-text focus:border-sf-accent focus:outline-none focus:ring-2 focus:ring-sf-accent/30" />
          </label>
          {error && <p role="alert" className="w-fit rounded-md bg-red-50 px-2 py-0.5 text-sm text-red-800">{error}</p>}
          <button type="button" onClick={send} disabled={pending} className={`${button} w-fit disabled:opacity-50`}>
            {pending ? r().sending : r().send}
          </button>
        </>
      )}
    </section>
  );
}
