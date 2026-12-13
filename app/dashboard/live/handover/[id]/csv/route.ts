import type { NextRequest } from "next/server";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getHandoverSheet } from "@/lib/orders/delivery";
import { toCsv } from "@/lib/orders/csv";
import { formatLebanesePhone } from "@/lib/phone";

// The hand-over's day in Lebanon (YYYY-MM-DD).
const beirutDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit" });

const D = t.backoffice.live.delivery;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The hand-over as a CSV file (members, read with their own session — RLS). */
export async function GET(_req: NextRequest, ctx: RouteContext<"/dashboard/live/handover/[id]/csv">) {
  const { id } = await ctx.params;
  const dash = await getDashboardContext();
  if (!dash.current || !UUID.test(id)) return new Response("Not found", { status: 404 });
  const h = await getHandoverSheet(id);
  if (!h) return new Response("Not found", { status: 404 });
  const H = D.csvHead;
  const date = beirutDay.format(Date.parse(h.createdAt));
  const who = h.partner?.name ?? D.sheetNobody[h.kind];
  const company = h.kind === "company";
  const rows: unknown[][] = [
    [H.batch, H.date, H.who, H.order, H.customer, H.phone, H.address, H.tracking, H.items, H.cash, ...(company ? [H.fee, H.due, H.note] : [])],
    ...h.lines.map((l) => [
      h.number, date, who, l.number, l.name ?? "", l.phone ? formatLebanesePhone(l.phone) || l.phone : "", l.address.join(", "), l.tracking ?? "", l.items,
      l.toCollect.toFixed(2), ...(company ? [l.fee.toFixed(2), l.due.toFixed(2), [l.keepIt ? D.sheetKeepIt : "", l.check ? t.backoffice.live.balances.checkFee : ""].filter(Boolean).join(" · ")] : []),
    ]),
    // Totals (a negative "due" = you owe the company)
    ["", "", "", D.sheetTotals, "", "", "", "", h.lines.reduce((a, l) => a + l.items, 0), h.total.toFixed(2), ...(company ? [h.totalFee.toFixed(2), h.totalDue.toFixed(2), ""] : [])],
  ];
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="handover-${h.number}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
