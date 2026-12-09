import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getOwnerReviews, REVIEW_STATUSES, type ReviewStatus } from "@/lib/reviews/owner-data";
import { Card } from "@/components/backoffice/ui";
import { ReviewRow } from "@/components/backoffice/reviews/review-row";

const R = t.backoffice.reviews;

export const metadata: Metadata = { title: R.title };

/** Reviews (members read; OWNERS show / hide / reply). ?tab=pending|approved|hidden */
export default function ReviewsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  return (
    <div className="flex flex-col gap-4">
      {/* Always shown (PageTitle hides on phones). */}
      <div>
        <h1 className="font-bo-heading text-2xl font-semibold tracking-tight md:text-3xl">{R.title}</h1>
        <p className="mt-1 text-bo-muted">{R.intro}</p>
      </div>
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <List searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function List({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const tab = (REVIEW_STATUSES as string[]).includes((await searchParams).tab ?? "") ? ((await searchParams).tab as ReviewStatus) : "pending";
  const supabase = await createClient();
  const [{ list, counts }, shop] = await Promise.all([
    getOwnerReviews(ctx.current.id, tab),
    supabase.from("shops").select("reviews_on").eq("id", ctx.current.id).maybeSingle(),
  ]);
  const owner = ctx.current.role === "owner";
  return (
    <>
      {shop.data && !shop.data.reviews_on && (
        <Card>
          <p>{R.off}</p>
          <Link href="/dashboard/settings/reviews" className="mt-2 inline-flex min-h-11 items-center font-semibold text-bo-accent">{R.offLink}</Link>
        </Card>
      )}
      <nav aria-label={R.title} className="flex flex-wrap gap-2">
        {REVIEW_STATUSES.map((s) => (
          <Link
            key={s}
            href={`/dashboard/reviews?tab=${s}`}
            aria-current={s === tab ? "page" : undefined}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${s === tab ? "border-bo-accent bg-bo-accent text-white" : "border-bo-border bg-bo-card"}`}
          >
            {R.tabs[s]}
            <span className={`rounded-full px-2 text-xs ${s === tab ? "bg-white/20" : "bg-bo-page"}`}>{counts[s]}</span>
          </Link>
        ))}
      </nav>
      {!owner && <p className="text-sm text-bo-muted">{R.ownerOnly}</p>}
      {list.length === 0 ? (
        <Card>
          <p className="text-bo-muted">{R.none[tab]}</p>
          {tab === "pending" && <p className="mt-2 text-sm text-bo-muted">{R.howToAsk}</p>}
        </Card>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {list.map((r) => (
            <li key={r.id}>
              <ReviewRow review={r} owner={owner} orderLabel={fill(R.order, { number: r.orderNumber })} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
