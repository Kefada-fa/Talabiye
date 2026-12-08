import Link from "next/link";
import { formatPrice } from "@/lib/format";
import { fill, plural, t } from "@/lib/i18n";
import type { CollectionSummary } from "@/lib/orders/balances-data";
import { Card } from "@/components/backoffice/ui";

/* Delivery balances (Step 11 B3): shared bits for the server pages + the Collect form. */
const B = t.backoffice.live.balances;
const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

/** "$42.00", or "You owe $3.00" when the shop owes the company. */
export function dueText(n: number): string {
  return n < 0 ? fill(B.youOwe, { amount: formatPrice(-n) }) : formatPrice(n);
}

/** Previous collections: date, company, note, order count, received → open one. */
export function CollectionList({ list, showCompany }: { list: CollectionSummary[]; showCompany: boolean }) {
  if (list.length === 0) return <Card><p className="text-bo-muted">{B.previousNone}</p></Card>;
  return (
    <ul className="flex flex-col gap-2">
      {list.map((k) => (
        <li key={k.id}>
          <Link
            href={`/dashboard/live/balances/collection/${k.id}`}
            className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-bo-card border border-bo-border bg-bo-card p-3 hover:bg-bo-page ${k.deletedAt ? "opacity-60" : ""}`}
          >
            <span className="me-auto min-w-0">
              <span className="block font-semibold">
                {showCompany ? fill(B.row, { n: k.number, company: k.company ?? B.noCompany }) : `#${k.number}`}
                {k.deletedAt && <span className="ms-2 rounded-full bg-status-refused-bg px-2 py-0.5 text-xs font-bold text-status-refused-fg">{B.undone}</span>}
              </span>
              <span className="block text-sm text-bo-muted">
                {when.format(Date.parse(k.createdAt))} · {plural(k.count, B.rowCount)}{k.note ? ` · ${k.note}` : ""}
              </span>
            </span>
            <span className={`font-bo-heading font-bold tabular-nums ${k.deletedAt ? "line-through" : ""}`}>{fill(B.received, { amount: dueText(k.received) })}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
