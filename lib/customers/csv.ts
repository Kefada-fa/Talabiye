/*
 * Step 14.2: the Customers CSV (pure, unit-tested). Without the contact right (customers_contact_view) the Phone and
 * Email columns are LEFT OUT (never masked values). Dates = Lebanon's day (YYYY-MM-DD).
 */
import { t } from "@/lib/i18n";
import { toCsv } from "@/lib/orders/csv";
import { sourceLabel } from "@/lib/orders/sources";
import { formatIntlPhone } from "@/lib/phone";
import type { ExportRow, LoyaltyInfo } from "./data";

const H = t.backoffice.customers.csvHead;
const day = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.parse(iso)) : "";

/** Every phone of the customer, international form, one cell (leading space = plain text in Excel). */
export function phonesCell(phones: string[]): string {
  const list = phones.map((p) => formatIntlPhone(p) || p).filter(Boolean);
  return list.length ? ` ${list.join(" / ")}` : "";
}

export function customersCsv(rows: ExportRow[], o: { contact: boolean; loyalty: LoyaltyInfo }): string {
  const loyalty = o.loyalty.kind;
  const head = [
    H.name, ...(o.contact ? [H.phone, H.email] : []), H.area, H.language, H.orders, H.spent, H.first, H.last, H.sources,
    ...(loyalty === "stamps" ? [H.stamps, H.ready] : loyalty === "points" ? [H.points, H.ready] : []), H.refused, H.note,
  ];
  const lines = rows.map((r) => [
    r.name ?? "",
    // S14-1: international form "+961 70 111 014". A space goes first: a cell starting with "+" is a formula for Excel
    // (an error, or a visible ' from the formula guard); the space keeps it plain text and changes nothing on screen.
    ...(o.contact ? [phonesCell(r.phones.length ? r.phones : r.phone ? [r.phone] : []), r.email ?? ""] : []),
    r.area ?? "", t.backoffice.customers.languages[r.lang], r.orders, r.spent.toFixed(2), day(r.firstAt), day(r.lastAt),
    r.sources.map(sourceLabel).join(", "),
    ...(loyalty === "stamps" ? [r.hasAccount ? r.stamps : "", r.hasAccount ? r.ready : ""] : loyalty === "points" ? [r.hasAccount ? r.points : "", r.hasAccount ? r.ready : ""] : []),
    r.refusedElsewhere, r.note ?? "",
  ]);
  return toCsv([head, ...lines]);
}
