import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { plural, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getStockWaits, type WaitGroup } from "@/lib/stock/waits-data";
import { photoUrl } from "@/lib/storefront/photos";
import { shopUrl } from "@/lib/storefront/shop-url";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { BackGroup } from "@/components/backoffice/back-in-stock/wait-list";

export const metadata: Metadata = { title: t.backoffice.backInStock.title };
const B = t.backoffice.backInStock;

/** Step 14.4: who is waiting for what — items back in stock first (tell them), then the ones still sold out. */
export default function BackInStockPage() {
  return (
    <div className="flex flex-col gap-4">
      <PageTitle title={B.title} subtitle={B.intro} />
      <Suspense fallback={<div className="h-40 animate-pulse rounded-bo-card bg-bo-card" />}>
        <Content />
      </Suspense>
    </div>
  );
}

async function Content() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  if (!can(ctx.current.role, "back_in_stock_view")) return <Card><p className="text-bo-muted">{B.error}</p></Card>;
  const data = await getStockWaits(ctx.current.id);
  if (!data) return <Card><p className="text-bo-muted">{B.error}</p></Card>;
  if (!data.on) {
    return (
      <Card>
        <p className="text-bo-muted">{B.off}</p>
        <Link href="/dashboard/settings/ordering" className="mt-2 inline-flex min-h-11 items-center font-semibold text-bo-accent underline underline-offset-4">{B.settings}</Link>
      </Card>
    );
  }
  const back = data.groups.filter((g) => g.back);
  const waiting = data.groups.filter((g) => !g.back);
  if (data.groups.length === 0) return <Card><p className="text-bo-muted">{B.none}</p></Card>;
  const slug = ctx.current.slug;
  return (
    <>
      {back.length > 0 && <h2 className="font-bo-heading text-lg font-semibold">{B.backTitle}</h2>}
      {back.map((g) => (
        <Card key={`${g.productId}-${g.variantId}`}>
          <Head g={g} />
          <div className="mt-3">
            <BackGroup g={g} shop={ctx.current!.name} link={shopUrl(slug, `/p/${g.productId}`)} />
          </div>
        </Card>
      ))}
      {waiting.length > 0 && <h2 className="font-bo-heading text-lg font-semibold">{B.waitingTitle}</h2>}
      {waiting.length > 0 && (
        <Card>
          <ul className="flex flex-col gap-2">
            {waiting.map((g) => <li key={`${g.productId}-${g.variantId}`}><Head g={g} /></li>)}
          </ul>
        </Card>
      )}
    </>
  );
}

function Head({ g }: { g: WaitGroup }) {
  return (
    <div className="flex items-center gap-3">
      {g.photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photoUrl(g.photo)} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
      ) : <span className="h-12 w-12 shrink-0 rounded-lg bg-bo-page" />}
      <span className="flex min-w-0 flex-col">
        <Link href={`/dashboard/inventory/${g.productId}`} className="font-semibold underline underline-offset-4" dir="auto">{g.name}</Link>
        <span className="text-sm text-bo-muted">{[g.option, plural(g.waiting.length, B.waitingCount)].filter(Boolean).join(" · ")}</span>
      </span>
    </div>
  );
}
