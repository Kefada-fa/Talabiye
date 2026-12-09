import { fill, plural, t } from "@/lib/i18n";
import { reviewPhotoUrl } from "@/lib/storefront/photos";

/** What a review card shows (the public view's fields; the thank-you preview passes the same). */
export type ReviewCardData = {
  rating: number;
  name: string | null;
  text: string | null;
  createdAt: string;
  photos: string[];
  reply: string | null;
};

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Beirut" });

/**
 * ONE review: name (or Anonymous) + "✓ Verified order", stars, date, text,
 * photos, the shop's reply. Used by item pages, the shop's Reviews page and the
 * review page's thank-you preview. Customer text is always drawn as text.
 */
export function ReviewCard({ review: r, shopName, card, likedItem = null }: {
  review: ReviewCardData; shopName: string; card: string;
  /** Item pages: the item's name when this review gave it a 👍 (a 👎 shows nothing about likes). */
  likedItem?: string | null;
}) {
  const R = t.reviews;
  return (
    <article className={`flex h-full flex-col gap-3 p-4 ${card}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="font-semibold [overflow-wrap:anywhere]">{r.name ?? R.anonymous}</p>
        <span className="rounded-full bg-sf-positive px-2 py-0.5 text-xs font-semibold text-sf-on-positive">{R.verified}</span>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span role="img" aria-label={fill(R.starsLabel, { n: r.rating })} className="text-base tracking-tight text-sf-accent-text">
          {"★".repeat(r.rating)}
          <span className="text-sf-border">{"★".repeat(5 - r.rating)}</span>
        </span>
        <span className="text-sf-muted">{day.format(new Date(r.createdAt))}</span>
      </p>
      {r.text && <p className="whitespace-pre-line leading-relaxed [overflow-wrap:anywhere]">{r.text}</p>}
      {likedItem && <p className="text-sm font-semibold [overflow-wrap:anywhere]">{fill(R.likedItem, { item: likedItem })}</p>}
      {r.photos.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {r.photos.map((p, i) => (
            <li key={p}>
              <a href={reviewPhotoUrl(p)} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-xl border border-sf-border">
                {/* eslint-disable-next-line @next/next/no-img-element -- a customer photo, opened full size on tap */}
                <img src={reviewPhotoUrl(p)} alt={fill(R.photoAlt, { n: i + 1 })} loading="lazy" className="h-20 w-20 object-cover" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {r.reply && (
        <div className="rounded-xl border border-sf-border bg-sf-bg p-3 text-sm">
          <p className="font-semibold">{fill(R.replyFrom, { shop: shopName })}</p>
          <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{r.reply}</p>
        </div>
      )}
    </article>
  );
}

/** "4.3 ★★★★☆ (3 reviews)": the number, the stars and the count, all visible (shop Reviews page, item pages). */
export function AverageStars({ avg, count }: { avg: number; count: number }) {
  const R = t.reviews;
  const full = Math.round(avg);
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span className="sr-only">{fill(R.averageLabel, { avg: avg.toFixed(1), count: plural(count, R.countPlain) })}</span>
      <span aria-hidden className="text-xl font-semibold tabular-nums">{avg.toFixed(1)}</span>
      <span aria-hidden className="text-lg tracking-tight text-sf-accent-text">
        {"★".repeat(full)}
        <span className="text-sf-border">{"★".repeat(5 - full)}</span>
      </span>
      <span aria-hidden className="text-sf-muted">{plural(count, R.count)}</span>
    </p>
  );
}
