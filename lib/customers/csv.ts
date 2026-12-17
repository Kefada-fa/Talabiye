/*
 * Step 14.2: the Customers CSV (pure, unit-tested). Without the contact right (customers_contact_view) the Phone and
 * Email columns are LEFT OUT (never masked values). Dates = Lebanon's day (YYYY-MM-DD).
 */
import { t } from "@/lib/i18n";
import { toCsv } from "@/lib/orders/csv";
import { sourceLabel } from "@/lib/orders/sources";
import { formatLebanesePhone } from "@/lib/phone";
import type { ExportRow, LoyaltyInfo } from "./data";

const H = t.backoffice.customers.csvHead;
const day = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.parse(iso)) : "";

export function customersCsv(rows: ExportRow[], o: { contact: boolean; loyalty: LoyaltyInfo }): string {
  const loyalty = o.loyalty.kind;
  const head = [
    H.name, ...(o.contact ? [H.phone, H.email] : []), H.area, H.language, H.orders, H.spent, H.first, H.last, H.sources,
    ...(loyalty === "stamps" ? [H.stamps, H.ready] : loyalty === "points" ? [H.points, H.ready] : []), H.refused, H.note,
  ];
  const lines = rows.map((r) => [
    r.name ?? "",
    ...(o.contact ? [(r.phones.length ? r.phones : r.phone ? [r.phone] : []).map((p) => formatLebanesePhone(p) || p).join(" / "), r.email ?? ""] : []),
    r.area ?? "", t.backoffice.customers.languages[r.lang], r.orders, r.spent.toFixed(2), day(r.firstAt), day(r.lastAt),
    r.sources.map(sourceLabel).join(", "),
    ...(loyalty === "stamps" ? [r.hasAccount ? r.stamps : "", r.hasAccount ? r.ready : ""] : loyalty === "points" ? [r.hasAccount ? r.points : "", r.hasAccount ? r.ready : ""] : []),
    r.refusedElsewhere, r.note ?? "",
  ]);
  return toCsv([head, ...lines]);
}
