import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { shopCookiePath } from "@/lib/storefront/shop-url";
import { readTable, signTable, TABLE_COOKIE, TABLE_COOKIE_MAX_AGE, type TableToken } from "./table-token";

/**
 * Table mode on the shop's pages (10b+ Part B): the signed cookie, checked
 * against the database once per request (server-only table_session):
 *   on    → the page shows "Table 5", Dine-in locked, rounds go to the bill
 *   ended → the bill closed / idle too long / New code: the normal shop
 *           with "Scan your table's QR again to order at the table"
 *   null  → no table cookie
 */
export type TableMode =
  | { state: "on"; table: string; zone: string | null; billId: string | null; paused: boolean; token: TableToken }
  | { state: "ended" }
  | null;

export const tableCookieOptions = (base: string, maxAge = TABLE_COOKIE_MAX_AGE) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: shopCookiePath(base),
  maxAge,
});

type SessionReply = { ok: boolean; error?: string; table?: string; zone?: string | null; keep?: boolean; bill_id?: string | null; paused?: boolean };

/** table_session() (server only): is the code good, is this phone's session (cookie bill) alive? */
export async function checkTableSession(slug: string, code: string, device: string | null, bill: string | null): Promise<SessionReply | null> {
  const admin = createAdminClient();
  if (!admin) return null;
  const { data, error } = await admin.rpc("table_session", { p_slug: slug, p_code: code, p_device: device, p_bill: bill });
  if (error) {
    console.error("[table] table_session failed:", error.message);
    return null;
  }
  return data as SessionReply;
}

export const readTableCookie = cache(async (shopId: string): Promise<TableToken | null | "bad"> => {
  const raw = (await cookies()).get(TABLE_COOKIE)?.value;
  if (!raw) return null;
  return readTable(raw, shopId) ?? "bad";
});

export const getTableMode = cache(async (shop: { id: string; slug: string }): Promise<TableMode> => {
  const tok = await readTableCookie(shop.id);
  if (tok === null) return null;
  if (tok === "bad") return { state: "ended" };
  const r = await checkTableSession(shop.slug, tok.code, tok.device, tok.bill);
  if (!r || !r.ok) return { state: "ended" };
  // A phone that already sent a round must still be on that (open) bill.
  if (tok.bill && !r.keep) return { state: "ended" };
  return { state: "on", table: r.table ?? tok.table, zone: r.zone ?? null, billId: r.bill_id ?? null, paused: !!r.paused, token: tok };
});

/** Writes the (renewed) cookie — server actions / route handlers only. */
export async function saveTableCookie(base: string, tok: TableToken) {
  const signed = signTable(tok);
  if (!signed) return;
  (await cookies()).set(TABLE_COOKIE, signed, tableCookieOptions(base));
}

export async function clearTableCookie(base: string) {
  (await cookies()).set(TABLE_COOKIE, "", tableCookieOptions(base, 0));
}
