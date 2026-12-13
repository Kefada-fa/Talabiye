import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { formatPrice } from "@/lib/format";
import { getDashboardContext } from "@/lib/backoffice/context";
import { balanceTotals, NO_COMPANY } from "@/lib/orders/balances";
import { balancesAvailable, getCollections, getCompanyBalance } from "@/lib/orders/balances-data";
import { Card } from "@/components/backoffice/ui";
import { CollectionList, dueText } from "@/components/backoffice/live/collection-list";
import { CollectForm } from "@/components/backoffice/live/balances";

const B = t.backoffice.live.balances;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: B.title };

/** One delivery company (members): what it owes, Collect, its previous collections. */
export default function CompanyBalancePage({ params }: PageProps<"/dashboard/live/balances/[company]">) {
  return (
    <div className="flex flex-col gap-4">
      <Link href="/dashboard/live/balances" className="inline-flex min-h-11 w-fit items-center font-semibold text-bo-accent">{B.back}</Link>
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <Company params={params} />
      </Suspense>
    </div>
  );
}

async function Company({ params }: { params: PageProps<"/dashboard/live/balances/[company]">["params"] }) {
  const { company } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current || (company !== NO_COMPANY && !UUID.test(company))) notFound();
  if (!(await balancesAvailable(ctx.current.id))) return <Card><p className="text-bo-muted">{B.notAvailable}</p></Card>;
  const [page, collections] = await Promise.all([getCompanyBalance(ctx.current.id, company), getCollections(ctx.current.id, company)]);
  if (!page) notFound();
  const totals = balanceTotals(page.rows);
  return (
    <>
      <div>
        <h1 className="font-bo-heading text-2xl font-semibold tracking-tight md:text-3xl">{page.name ?? B.noCompany}</h1>
        {page.phone && <p className="mt-1 text-bo-muted" dir="ltr">{page.phone}</p>}
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {([["collect", formatPrice(totals.collect)], ["fee", formatPrice(totals.fee)], ["due", dueText(totals.due)]] as const).map(([k, v]) => (
          <div key={k} className={`rounded-bo-card border border-bo-border p-3 ${k === "due" ? "bg-bo-attention-bg text-bo-attention-text" : "bg-bo-card"}`}>
            <dt className="text-xs font-semibold md:text-sm">{B.totals[k]}</dt>
            <dd className="font-bo-heading text-lg font-bold tabular-nums md:text-2xl">{v}</dd>
          </div>
        ))}
      </dl>
      {page.rows.length === 0 ? (
        <Card><p className="text-bo-muted">{B.none}</p></Card>
      ) : (
        <Card><CollectForm key={page.rows.map((r) => r.id).join()} companyKey={page.key} rows={page.rows} /></Card>
      )}
      <h2 className="mt-2 font-bo-heading text-xl font-semibold">{B.previous}</h2>
      <CollectionList list={collections} showCompany={false} />
    </>
  );
}
