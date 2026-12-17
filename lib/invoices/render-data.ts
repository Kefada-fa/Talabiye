import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { INVOICE_ORDER_COLUMNS, INVOICE_SHOP_COLUMNS, toInvoiceRaw, type InvoiceData } from "./data";

type Row = Record<string, unknown>;

/**
 * Any order by id with the ADMIN client — ONLY server-side after a check: the PDF render page (signed token,
 * lib/invoices/render-token.ts), the private invoice link (invoice_open) and the invoice email (outbox row).
 * Same explicit columns: still never costs or profit.
 */
export async function getInvoiceDataForRender(orderId: string): Promise<(InvoiceData & { shopId: string }) | null> {
  const admin = createAdminClient();
  if (!admin) return null;
  const { data: o } = await admin.from("orders").select(INVOICE_ORDER_COLUMNS).eq("id", orderId).is("table_bill_id", null).maybeSingle();
  if (!o) return null;
  const shopId = String((o as unknown as Row).shop_id);
  const { data: s } = await admin.from("shops").select(INVOICE_SHOP_COLUMNS).eq("id", shopId).maybeSingle();
  if (!s) return null;
  return { ...toInvoiceRaw(o as unknown as Row, s as unknown as Row), shopId };
}
