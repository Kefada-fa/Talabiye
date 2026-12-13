import "server-only";
import { cookies, headers } from "next/headers";
import { clientIp } from "@/lib/net/client-ip";
import { shopCookiePath } from "@/lib/storefront/shop-url";

/*
 * My account sign-in (email + 6-digit code). The session token (64 hex, random) lives ONLY in the
 * httpOnly sf_acct cookie on this shop's address, 90 days; the database keeps its sha256. Never
 * readable by the page's JavaScript, never in a link. Customer accounts are separate from the
 * owners' Supabase login.
 */
export const ACCT_COOKIE = "sf_acct";
export const ACCT_MAX_AGE = 90 * 24 * 60 * 60;
const TOKEN = /^[0-9a-f]{64}$/;

export const acctCookieOptions = (base: string, maxAge = ACCT_MAX_AGE) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: shopCookiePath(base),
  maxAge,
});

export const readAcctToken = (v: string | undefined): string | null => (v && TOKEN.test(v) ? v : null);

/** This device's sign-in token for the current shop path (null = signed out). */
export async function accountToken(): Promise<string | null> {
  return readAcctToken((await cookies()).get(ACCT_COOKIE)?.value);
}

export async function ip(): Promise<string> {
  return clientIp(await headers()) ?? "";
}
