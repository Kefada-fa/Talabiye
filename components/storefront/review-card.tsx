import { fill, t } from "@/lib/i18n";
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
export function ReviewCard({ review: r, shopName, card }: { review: ReviewCardData; shopName: string; card: string }) {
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
