"use server";

import { refresh, revalidatePath } from "next/cache";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { createClient } from "@/lib/supabase/server";
import { getCustomer } from "@/lib/customers/data";

const isUuid = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);

/** Step 14.1: the customer's private note (right customer_note_edit; the database checks the shop + right again). */
export async function saveCustomerNoteAction(personId: string, note: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "customer_note_edit") || !isUuid(personId)) return { ok: false, error: t.backoffice.customers.error };
  const text = typeof note === "string" ? note : "";
  if (text.trim().length > 2000) return { ok: false, error: t.backoffice.customers.noteTooLong };
  // Only a customer of the shop picked in the switcher.
  const c = await getCustomer(personId);
  if (!c || c.shopId !== ctx.current.id) return { ok: false, error: t.backoffice.customers.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("customer_note_save", { p_person: personId, p_note: text });
  if (error) {
    console.error("[customer note]", error.message);
    return { ok: false, error: t.backoffice.customers.error };
  }
  revalidatePath(`/dashboard/customers/${personId}`);
  refresh(); // S14-1: the customer page shows the change at once (same reply, no manual reload)
  return { ok: true };
}

type Result = { ok: true; head: string } | { ok: false; error: string };
const C = t.backoffice.customers;
const linkError = (msg: string | undefined): string =>
  msg?.includes("two_accounts") ? C.bothEmails : msg?.includes("already_linked") ? C.alreadyLinked : C.error;

/** Step 14.2: both customers must be in the shop picked in the switcher (the database checks the shop + right again). */
async function bothHere(ids: string[]): Promise<boolean> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "customer_link") || !ids.every(isUuid)) return false;
  for (const id of ids) {
    const c = await getCustomer(id);
    if (!c || c.shopId !== ctx.current.id) return false;
  }
  return true;
}

export async function linkCustomerAction(personId: string, otherId: string): Promise<Result> {
  if (personId === otherId || !(await bothHere([personId, otherId]))) return { ok: false, error: C.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_link", { p_person: personId, p_other: otherId });
  if (error) {
    if (!error.message.includes("two_accounts") && !error.message.includes("already_linked")) console.error("[customer link]", error.message);
    return { ok: false, error: linkError(error.message) };
  }
  revalidatePath("/dashboard/customers");
  refresh(); // S14-1: the customer page shows the change at once (same reply, no manual reload)
  return { ok: true, head: String((data as { head?: string })?.head ?? personId) };
}

export async function unlinkCustomerAction(personId: string): Promise<Result> {
  if (!(await bothHere([personId]))) return { ok: false, error: C.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_unlink", { p_person: personId });
  if (error) {
    console.error("[customer unlink]", error.message);
    return { ok: false, error: C.error };
  }
  revalidatePath("/dashboard/customers");
  refresh(); // S14-1: the customer page shows the change at once (same reply, no manual reload)
  return { ok: true, head: String((data as { head?: string })?.head ?? personId) };
}

/** "Link with another customer": the shop's customers matching a search (max 8). */
export async function searchCustomersAction(q: string): Promise<{ id: string; name: string | null; phone: string | null; email: string | null; orders: number }[]> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "customers_view") || typeof q !== "string" || q.trim().length < 2) return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customers_find", { p_shop: ctx.current.id, p_q: q.trim().slice(0, 80), p_limit: 8 });
  if (error) return [];
  const rows = ((data as { rows?: Record<string, unknown>[] })?.rows ?? []);
  return rows.map((r) => ({
    id: String(r.id), name: (r.name as string) ?? null, phone: (r.phone as string) ?? null, email: (r.email as string) ?? null, orders: Number(r.orders ?? 0),
  }));
}

/** Step 14.3: block (reason 3–200) / unblock — right customer_block, a customer of the picked shop only. */
export async function blockCustomerAction(personId: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "customer_block") || !isUuid(personId)) return { ok: false, error: C.error };
  const text = typeof reason === "string" ? reason.trim().replace(/\s+/g, " ") : "";
  if (text.length < 3 || text.length > 200) return { ok: false, error: C.blockShort };
  const c = await getCustomer(personId);
  if (!c || c.shopId !== ctx.current.id) return { ok: false, error: C.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("customer_block", { p_person: personId, p_reason: text });
  if (error && !error.message.includes("already_blocked")) {
    console.error("[customer block]", error.message);
    return { ok: false, error: error.message.includes("block_reason") ? C.blockShort : C.error };
  }
  revalidatePath("/dashboard/customers");
  refresh(); // S14-1: the customer page shows the change at once (same reply, no manual reload)
  return { ok: true };
}

export async function unblockCustomerAction(personId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "customer_block") || !isUuid(personId)) return { ok: false, error: C.error };
  const c = await getCustomer(personId);
  if (!c || c.shopId !== ctx.current.id) return { ok: false, error: C.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("customer_unblock", { p_person: personId });
  if (error) {
    console.error("[customer unblock]", error.message);
    return { ok: false, error: C.error };
  }
  revalidatePath("/dashboard/customers");
  refresh(); // S14-1: the customer page shows the change at once (same reply, no manual reload)
  return { ok: true };
}
