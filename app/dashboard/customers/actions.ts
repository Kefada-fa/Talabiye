"use server";

import { revalidatePath } from "next/cache";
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
  return { ok: true };
}
