import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isOrderSource, type OrderSource } from "./sources";
import { dateRange, invoiceState, PAGE_SIZE, type InvoiceFilters, type InvoiceState } from "./invoices";
import { isReturnReason, type ReturnReason } from "./returns";

export type InvoiceRow = {
  /** A finished order, or a closed / cancelled table bill (one row per bill). */
  kind: "order" | "bill";
  id: string;
  number: string;
  createdAt: string;
  finishedAt: string | null;
  state: InvoiceState;
  status: string;
  stage: string | null;
  source: OrderSource;
  method: string;
  whish: boolean;
  total: number;
  refundOwed: number | null;
  returnReason: ReturnReason | null;
  name: string | null;
  phone: string | null;
  /** Bills: the table, how many rounds, how it was paid. */
  table: string | null;
  rounds: number | null;
  paidWith: "cash" | "card" | "whish" | null;
};

/** One page of finished orders (members, RLS; public.invoices_find). */
export async function findInvoices(shopId: string, f: InvoiceFilters, now = new Date()): Promise<{ rows: InvoiceRow[]; more: boolean }> {
  const supabase = await createClient();
  const days = dateRange(f.range, now, f.from, f.to);
  const { data, error } = await supabase.rpc("invoices_find", {
    p_shop: shopId,
    p_q: f.q || null,
    p_state: f.state,
    p_source: f.source,
    p_from: days.from,
    p_to: days.to,
    p_offset: (f.page - 1) * PAGE_SIZE,
    p_limit: PAGE_SIZE,
  });
  if (error) {
    console.error("[invoices]", error.message);
    return { rows: [], more: false };
  }
  const r = (data ?? {}) as { rows?: Record<string, unknown>[]; more?: boolean };
  return {
    more: r.more === true,
    rows: (r.rows ?? []).map((o) => {
      const stage = (o.stage as string | null) ?? null;
      const status = String(o.status);
      const pw = o.paid_with;
      return {
        kind: o.kind === "bill" ? "bill" : "order",
        id: String(o.id),
        number: String(o.display_number ?? ""),
        createdAt: String(o.created_at),
        finishedAt: (o.stage_at as string | null) ?? null,
        state: invoiceState({ stage, status }),
        status,
        stage,
        source: isOrderSource(o.source) ? o.source : "other",
        method: String(o.method ?? "delivery"),
        whish: o.payment_method === "whish",
        total: Number(o.total ?? 0),
        refundOwed: o.refund_owed == null ? null : Number(o.refund_owed),
        returnReason: isReturnReason(o.return_reason) ? o.return_reason : null,
        name: (o.name as string | null) ?? null,
        phone: (o.phone as string | null) ?? null,
        table: (o.table_name as string | null) ?? null,
        rounds: o.rounds == null ? null : Number(o.rounds),
        paidWith: pw === "cash" || pw === "card" || pw === "whish" ? pw : null,
      };
    }),
  };
}
