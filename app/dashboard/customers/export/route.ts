import type { NextRequest } from "next/server";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { readCustomerFilters } from "@/lib/customers/filters";
import { exportCustomers } from "@/lib/customers/data";
import { customersCsv } from "@/lib/customers/csv";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit" });

/** Step 14.2: the Customers list as a CSV (same search / filters / sort as the page; right customers_export). */
export async function GET(req: NextRequest) {
  const dash = await getDashboardContext();
  if (!dash.current || !can(dash.current.role, "customers_export")) return new Response("Not found", { status: 404 });
  const f = readCustomerFilters(Object.fromEntries(req.nextUrl.searchParams));
  const data = await exportCustomers(dash.current.id, f);
  if (!data) return new Response("Not found", { status: 404 });
  return new Response(customersCsv(data.rows, data), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="customers-${dash.current.slug}-${today.format(new Date())}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
