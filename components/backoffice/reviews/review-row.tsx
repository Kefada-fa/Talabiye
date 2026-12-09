"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { decideReviewAction, removeReviewPhotosAction, replyReviewAction } from "@/app/dashboard/reviews/actions";
import { fill, t } from "@/lib/i18n";
import { reviewPhotoUrl } from "@/lib/storefront/photos";
import { REVIEW_MAX_REPLY } from "@/lib/reviews/review";
import type { BoReview, ReviewStatus } from "@/lib/reviews/owner-data";

const R = t.backoffice.reviews;
const day = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone: "Asia/Beirut" });
const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold";

/**
 * One review in the back office: what the customer sent (with their REAL name —
 * the shop shows "Rami K." or Anonymous) + (owners) Show / Hide / Reply / Remove
 * photos. The card updates at once after each save (local state), then the page
 * refreshes in the background (counts, tabs).
 */
export function ReviewRow({ review: r, owner, orderLabel }: { review: BoReview; owner: boolean; orderLabel: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [status, setStatus] = useState<ReviewStatus>(r.status);
  const [savedReply, setSavedReply] = useState<string | null>(r.reply);
  const [photos, setPhotos] = useState<string[]>(r.photos);
  const [replying, setReplying] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reply, setReply] = useState(r.reply ?? "");
  const replyId = useId();
  const askId = useId();

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, after: () => void) =>
    start(async () => {
      setMsg(null);
      const res = await fn();
      if (!res.ok) return setMsg({ ok: false, text: res.error });
      after();
      setMsg({ ok: true, text: R.saved });
      router.refresh();
    });

  const shown = r.name ?? t.reviews.anonymous;
  const who = r.customerName && r.customerName !== r.name ? fill(R.shownAs, { name: r.customerName, shown }) : shown;
  const chip = status === "approved" ? "bg-status-paid-bg text-status-paid-fg" : status === "hidden" ? "bg-status-cancelled-bg text-status-cancelled-fg" : "bg-bo-attention-bg text-status-unconfirmed-fg";
  return (
    <article className="flex h-full flex-col gap-3 rounded-bo-card border border-bo-border bg-bo-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span role="img" aria-label={fill(t.reviews.starsLabel, { n: r.stars })} className="text-lg tracking-tight text-bo-accent">
          {"★".repeat(r.stars)}<span className="text-bo-border">{"★".repeat(5 - r.stars)}</span>
        </span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip}`}>{R.status[status]}</span>
        <span className="ms-auto text-sm text-bo-muted">{day.format(Date.parse(r.createdAt))}</span>
      </div>
      <p className="text-sm">
        <span className="font-semibold [overflow-wrap:anywhere]">{who}</span>
        {" · "}
        <Link href={`/dashboard/invoices/${r.orderId}`} className="font-semibold text-bo-accent underline">{orderLabel}</Link>
      </p>
      {r.text && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{r.text}</p>}
      {(r.liked.length > 0 || r.disliked.length > 0) && (
        <div className="flex flex-col gap-0.5 text-sm">
          {r.liked.length > 0 && <p>{fill(R.liked, { items: r.liked.join(", ") })}</p>}
          {r.disliked.length > 0 && <p>{fill(R.disliked, { items: r.disliked.join(", ") })}</p>}
        </div>
      )}
      {photos.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {photos.map((p, i) => (
            <li key={p}>
              <a href={reviewPhotoUrl(p)} target="_blank" rel="noopener noreferrer" aria-label={fill(R.openPhoto, { n: i + 1 })}
                className="block overflow-hidden rounded-xl border border-bo-border">
                {/* eslint-disable-next-line @next/next/no-img-element -- a customer photo */}
                <img src={reviewPhotoUrl(p)} alt="" className="h-20 w-20 object-cover" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {savedReply && !replying && (
        <div className="rounded-xl bg-bo-page p-3 text-sm">
          <p className="font-semibold">{R.yourReply}</p>
          <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{savedReply}</p>
        </div>
      )}

      {owner && replying && (
        <div className="flex flex-col gap-2">
          <label htmlFor={replyId} className="text-sm font-semibold">{R.replyLabel}</label>
          <textarea id={replyId} value={reply} maxLength={REVIEW_MAX_REPLY} rows={3} onChange={(e) => setReply(e.target.value)}
            className="rounded-xl border border-bo-border bg-white px-3 py-2 text-base" />
          <p className="text-xs text-bo-muted">{R.replyHint}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} className={`${btn} bg-bo-accent text-white`}
              onClick={() => run(() => replyReviewAction(r.id, reply), () => { setSavedReply(reply.trim() || null); setReplying(false); })}>
              {pending ? R.saving : R.saveReply}
            </button>
            {savedReply && (
              <button type="button" disabled={pending} className={`${btn} border border-bo-border`}
                onClick={() => run(() => replyReviewAction(r.id, ""), () => { setSavedReply(null); setReply(""); setReplying(false); })}>
                {R.removeReply}
              </button>
            )}
            <button type="button" className={`${btn} border border-bo-border`} onClick={() => { setReply(savedReply ?? ""); setReplying(false); }}>{R.cancel}</button>
          </div>
        </div>
      )}

      {/* Remove photos: asked IN the page (no browser pop-up). */}
      {owner && asking && (
        <div role="group" aria-labelledby={askId} className="flex flex-col gap-2 rounded-xl border border-bo-border bg-bo-page p-3">
          <p id={askId} tabIndex={-1} ref={(el) => el?.focus()} className="text-sm font-semibold outline-none">{fill(R.removePhotosQ, { n: photos.length })}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} className={`${btn} bg-status-refused-fg text-white`}
              onClick={() => run(() => removeReviewPhotosAction(r.id), () => { setPhotos([]); setAsking(false); })}>
              {R.removePhotosYes}
            </button>
            <button type="button" className={`${btn} border border-bo-border`} onClick={() => setAsking(false)}>{R.keep}</button>
          </div>
        </div>
      )}

      {owner && !replying && !asking && (
        <div className="mt-auto flex flex-wrap gap-2 pt-1">
          {status !== "approved" && (
            <button type="button" disabled={pending} className={`${btn} bg-bo-accent text-white`}
              onClick={() => run(() => decideReviewAction(r.id, "approved"), () => setStatus("approved"))}>{R.show}</button>
          )}
          {status !== "hidden" && (
            <button type="button" disabled={pending} className={`${btn} border border-bo-border`}
              onClick={() => run(() => decideReviewAction(r.id, "hidden"), () => setStatus("hidden"))}>{R.hide}</button>
          )}
          <button type="button" className={`${btn} border border-bo-border`} onClick={() => { setReply(savedReply ?? ""); setReplying(true); }}>
            {savedReply ? R.editReply : R.reply}
          </button>
          {photos.length > 0 && (
            <button type="button" className={`${btn} border border-bo-border`} onClick={() => setAsking(true)}>{R.removePhotos}</button>
          )}
        </div>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "" : "text-status-refused-fg"}`}>{msg.text}</p>}
    </article>
  );
}
