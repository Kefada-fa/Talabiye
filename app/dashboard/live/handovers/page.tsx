import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, plural, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getHandovers } from "@/lib/orders/delivery";
import { Card, PageTitle } from "@/components/backoffice/ui";
import { PrintButton } from "@/components/backoffice/print-sheet";

const D = t.backoffice.live.delivery;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

export const metadata: Metadata = { title: D.handovers };

/** Every hand-over of the last 60 days (members): print the sheet again or download the CSV. */
export default function HandoversPage() {
  return (
    <div className="flex flex-col gap-4">
      <Link href="/dashboard/live" className="inline-flex min-h-11 w-fit items-center font-semibold text-bo-accent">← {t.backoffice.live.title}</Link>
      <PageTitle title={D.handovers} subtitle={D.handoversIntro} />
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const rows = await getHandovers(ctx.current.id);
  if (rows.length === 0) return <Card><p className="text-bo-muted">{D.handoversNone}</p></Card>;
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((h) => (
        <li key={h.id}>
          <Card className="flex flex-wrap items-center gap-3">
            <div className="me-auto">
              <p className="font-semibold">
                {fill(D.handoverRow, { n: h.number, who: h.partner ?? D.sheetNobody[h.kind], count: plural(h.count, t.backoffice.live.card.count) })}
              </p>
              <p className="text-sm text-bo-muted">{D.sheetTitle[h.kind]} · {when.format(Date.parse(h.createdAt))}</p>
            </div>
            <PrintButton href={`/dashboard/live/handover/${h.id}`} className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-3 text-sm font-semibold" label={<>{D.sheetPrint}</>} />
            <a href={`/dashboard/live/handover/${h.id}/csv`} className="inline-flex min-h-11 items-center rounded-xl border border-bo-border px-3 text-sm font-semibold">{D.csv}</a>
          </Card>
        </li>
      ))}
    </ul>
  );
}
