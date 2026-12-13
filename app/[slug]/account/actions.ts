"use server";

import { cookies } from "next/headers";
import { after } from "next/server";
import { t } from "@/lib/i18n";
import { createAdminClient } from "@/lib/supabase/admin";
import { getShopBySlug } from "@/lib/storefront/data";
import { hasHtmlTag } from "@/lib/storefront/safety";
import { cleanCode, cleanEmail } from "@/lib/account/email";
import { ACCT_COOKIE, accountToken, acctCookieOptions, ip } from "@/lib/account/session";
import { buildCodeEmail } from "@/lib/account/code-email";
import { sendEmail } from "@/lib/notifications/email";

/*
 * My account actions. The shop always comes from the address; the customer ONLY from this
 * device's sf_acct cookie (server-only database functions check it again). Sending a code never
 * says whether the email has an account: the answer and the timing are the same either way,
 * the email itself goes out in the background.
 */
const A = t.account;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type AccountResult = { ok: true } | { ok: false; error: string };

const slow = (m: string) => /rate_limited/.test(m);

/** Step 1: "Send me a code". */
export async function sendCodeAction(slug: string, rawEmail: string): Promise<AccountResult> {
  const email = cleanEmail(rawEmail);
  if (!email) return { ok: false, error: A.errors.email };
  const shop = typeof slug === "string" ? await getShopBySlug(slug) : null;
  const admin = createAdminClient();
  if (!shop || !admin) return { ok: false, error: A.errors.generic };
  const { data, error } = await admin.rpc("account_code_send", { p_shop_id: shop.id, p_email: email, p_ip: await ip() });
  if (error) {
    if (slow(error.message)) return { ok: false, error: A.errors.slow };
    if (/email_bad/.test(error.message)) return { ok: false, error: A.errors.email };
    console.error("[account] code send:", error.message);
    return { ok: false, error: A.errors.generic };
  }
  const r = data as { send?: boolean; code?: string; email?: string };
  if (r.send && r.code && r.email) {
    const mail = buildCodeEmail({ shopName: shop.name, logoUrl: shop.logoUrl, code: r.code });
    const to = r.email;
    after(async () => {
      try {
        await sendEmail({ to, ...mail, idempotencyKey: `acct-code-${shop.id}-${to}-${r.code}` });
      } catch (e) {
        console.error("[account] code email:", e instanceof Error ? e.message : e);
      }
    });
  }
  return { ok: true };
}

/** Step 2: the code → signed in on this device (90 days). */
export async function checkCodeAction(slug: string, rawEmail: string, rawCode: string): Promise<AccountResult> {
  const email = cleanEmail(rawEmail);
  const code = cleanCode(rawCode);
  if (!email) return { ok: false, error: A.errors.email };
  if (!code) return { ok: false, error: A.errors.codeShape };
  const shop = typeof slug === "string" ? await getShopBySlug(slug) : null;
  const admin = createAdminClient();
  if (!shop || !admin) return { ok: false, error: A.errors.generic };
  const { data, error } = await admin.rpc("account_code_check", { p_shop_id: shop.id, p_email: email, p_code: code, p_ip: await ip() });
  if (error) {
    if (slow(error.message)) return { ok: false, error: A.errors.slow };
    console.error("[account] code check:", error.message);
    return { ok: false, error: A.errors.generic };
  }
  const r = data as { ok: boolean; token?: string; error?: string };
  if (!r.ok || !r.token) {
    return { ok: false, error: r.error === "wrong" ? A.errors.wrong : r.error === "tries" ? A.errors.tries : A.errors.expired };
  }
  (await cookies()).set(ACCT_COOKIE, r.token, acctCookieOptions(shop.base));
  return { ok: true };
}

/** "Sign out" (this device). */
export async function signOutAction(slug: string): Promise<AccountResult> {
  const shop = typeof slug === "string" ? await getShopBySlug(slug) : null;
  if (!shop) return { ok: false, error: A.errors.generic };
  const token = await accountToken();
  const admin = createAdminClient();
  if (token && admin) {
    const { error } = await admin.rpc("account_sign_out", { p_shop_id: shop.id, p_token: token });
    if (error) console.error("[account] sign out:", error.message);
  }
  (await cookies()).set(ACCT_COOKIE, "", acctCookieOptions(shop.base, 0));
  return { ok: true };
}

export type AddressInput = { label: string; street: string; building: string; floor: string; apartment: string; details: string; landmark: string };
const LIMITS: Record<keyof AddressInput, number> = { label: 40, street: 200, building: 60, floor: 30, apartment: 30, details: 500, landmark: 120 };

async function setup(slug: string) {
  const shop = typeof slug === "string" ? await getShopBySlug(slug) : null;
  const token = await accountToken();
  const admin = createAdminClient();
  return shop && token && admin ? { shop, token, admin } : null;
}

export async function saveAddressAction(slug: string, id: string, input: AddressInput): Promise<AccountResult> {
  if (!UUID.test(id) || typeof input !== "object" || input === null) return { ok: false, error: A.errors.generic };
  const data: Record<string, string> = {};
  for (const k of Object.keys(LIMITS) as (keyof AddressInput)[]) {
    const v = typeof input[k] === "string" ? input[k].trim() : "";
    if (v.length > LIMITS[k] || hasHtmlTag(v)) return { ok: false, error: t.my.addressBad };
    data[k] = v;
  }
  const s = await setup(slug);
  if (!s) return { ok: false, error: A.errors.signedOut };
  const { error } = await s.admin.rpc("account_save_address", { p_shop_id: s.shop.id, p_token: s.token, p_address_id: id, p_data: data });
  if (error) return { ok: false, error: /signed_out/.test(error.message) ? A.errors.signedOut : A.errors.generic };
  return { ok: true };
}

export async function deleteAddressAction(slug: string, id: string): Promise<AccountResult> {
  if (!UUID.test(id)) return { ok: false, error: A.errors.generic };
  const s = await setup(slug);
  if (!s) return { ok: false, error: A.errors.signedOut };
  const { error } = await s.admin.rpc("account_delete_address", { p_shop_id: s.shop.id, p_token: s.token, p_address_id: id });
  if (error) return { ok: false, error: /signed_out/.test(error.message) ? A.errors.signedOut : A.errors.generic };
  return { ok: true };
}
