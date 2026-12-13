import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { balancesAvailable, getBalances, getCollections } from "@/lib/orders/balances-data";
import { Card } from "@/components/backoffice/ui";
import { CollectionList, dueText } from "@/components/backoffice/live/collection-list";

const B = t.backoffice.live.balances;
const day = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone: "Asia/Beirut" });

export const metadata: Metadata = { title: B.title };

/** Delivery balances (members): one card per company + every previous collection. */
export default function BalancesPage() {
  return (
    <div className="flex flex-col gap-4">
      <Link href="/dashboard/live" className="inline-flex min-h-11 w-fit items-center font-semibold text-bo-accent">{B.backLive}</Link>
      {/* Always shown (PageTitle hides on phones, where the top bar only says Live). */}
      <div>
        <h1 className="font-bo-heading text-2xl font-semibold tracking-tight md:text-3xl">{B.title}</h1>
        <p className="mt-1 text-bo-muted">{B.intro}</p>
      </div>
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <Overview />
      </Suspense>
    </div>
  );
}

async function Overview() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  if (!(await balancesAvailable(ctx.current.id))) return <Card><p className="text-bo-muted">{B.notAvailable}</p></Card>;
  const [cards, collections] = await Promise.all([getBalances(ctx.current.id), getCollections(ctx.current.id)]);
  return (
    <>
      {cards.length === 0 ? (
        <Card><p className="text-bo-muted">{B.none}</p></Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {cards.map((c) => (
            <li key={c.key}>
              <Link href={`/dashboard/live/balances/${c.key}`} className="flex h-full flex-col gap-1 rounded-bo-card border border-bo-border bg-bo-card p-4 hover:bg-bo-page">
                <span className="font-bo-heading text-lg font-semibold">{c.name ?? B.noCompany}</span>
                <span className="text-sm text-bo-muted">{B.dueToYou}</span>
                <span className={`font-bo-heading text-2xl font-bold tabular-nums ${c.due < 0 ? "text-status-refused-fg" : ""}`}>{dueText(c.due)}</span>
                {c.delivered > 0 && <span className="text-sm">{plural(c.delivered, B.delivered)}</span>}
                {c.returned > 0 && <span className="text-sm">{plural(c.returned, B.returned)}</span>}
                {c.oldest && <span className="text-sm text-bo-muted">{fill(B.oldest, { day: day.format(Date.parse(c.oldest)) })}</span>}
                <span className="mt-2 inline-flex min-h-11 w-fit items-center rounded-xl bg-bo-accent px-4 text-sm font-semibold text-white">{B.open}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <h2 className="mt-2 font-bo-heading text-xl font-semibold">{B.previousAll}</h2>
      <CollectionList list={collections} showCompany />
    </>
  );
}
