import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getShopBySlug } from "@/lib/storefront/data";
import { createClient } from "@/lib/supabase/server";
import { loadNewOrderSetup } from "@/lib/orders/new-order-setup";
import { creditFactor, exchangeBlock, exchangeOpen } from "@/lib/orders/exchange";
import { addressLine } from "@/lib/orders/address";
import { Card } from "@/components/backoffice/ui";
import { NewOrder, type ExchangeData } from "@/components/backoffice/new-order/new-order";

const N = t.backoffice.newOrder;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: N.exchange.button };

/** Invoices → a delivered / picked-up order → "Exchange" (order_exchange checks everything again). */
export default function ExchangePage({ params }: PageProps<"/dashboard/invoices/[id]/exchange">) {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <ExchangeLoader params={params} />
    </Suspense>
  );
}

type Row = Record<string, unknown>;
const str = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => Number(x ?? 0);

async function ExchangeLoader({ params }: { params: PageProps<"/dashboard/invoices/[id]/exchange">["params"] }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const back = (where: string) => (
    <Link href={where} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{t.backoffice.pages.invoice.back}</Link>
  );
  const shop = UUID.test(id) ? await getShopBySlug(ctx.current.slug) : null;
  if (!shop) return <Card><p className="text-bo-muted">{N.edit.notFound}</p>{back("/dashboard/invoices")}</Card>;
  if (!can(ctx.current.role, "exchange")) return <Card><p className="text-bo-muted">{N.errors.generic}</p>{back(`/dashboard/invoices/${id}`)}</Card>;

  const supabase = await createClient();
  // RLS: only this member's shop; never costs (explicit columns).
  const [{ data: o }, { data: lines }, { data: sh }] = await Promise.all([
    supabase
      .from("orders")
      .select("id, display_number, status, stage, stage_at, method, subtotal, discount, tva_added, table_bill_id, area_id, area_name, governorate, district, city, neighbourhood, street, building, floor, apartment, details, customers (name, phone)")
      .eq("id", id)
      .eq("shop_id", ctx.current.id)
      .maybeSingle(),
    supabase.from("order_items").select("id, name, option_label, quantity, exchanged_qty, unit_price, created_at").eq("order_id", id).order("created_at").order("id"),
    supabase.from("shops").select("exchange_days").eq("id", ctx.current.id).maybeSingle(),
  ]);
  const { data: kids } = await supabase.from("orders").select("display_number, status, stage").eq("exchange_of", id);
  const open = ((kids ?? []) as { display_number: string; status: string; stage: string | null }[]).find((k) => exchangeOpen(k));
  if (!o) return <Card><p className="text-bo-muted">{N.edit.notFound}</p>{back("/dashboard/invoices")}</Card>;
  const order = o as Row;
  const setup = await loadNewOrderSetup(shop, ctx.current.role);
  const days = sh?.exchange_days == null ? null : Number(sh.exchange_days);
  const block = exchangeBlock({
    restaurant: setup.restaurant, method: str(order.method), stage: (order.stage as string | null) ?? null, status: str(order.status),
    tableRound: order.table_bill_id != null, finishedAt: (order.stage_at as string | null) ?? null, days, openExchange: open?.display_number ?? null,
  });
  if (block) {
    const text = block === "restaurant" ? N.exchange.restaurant : block === "late" ? fill(N.exchange.late, { days: days ?? 0 })
      : block === "open" ? fill(N.exchange.open, { number: open?.display_number ?? "" }) : t.checkout.orderErrors.exchange_locked;
    return <Card><p className="text-bo-muted">{text}</p>{back(`/dashboard/invoices/${id}`)}</Card>;
  }

  const customer = order.customers as { name?: string; phone?: string } | null;
  const exchange: ExchangeData = {
    id,
    number: str(order.display_number),
    method: order.method === "delivery" ? "delivery" : "pickup",
    customer: [customer?.name ?? "", customer?.phone ?? ""].filter(Boolean).join(" · "),
    address: addressLine(order, t.backoffice.restaurant.kitchen.floor),
    place: { areaId: (order.area_id as string | null) ?? null, governorate: (order.governorate as string | null) ?? null },
    factor: creditFactor({ subtotal: num(order.subtotal), discount: num(order.discount), tvaAdded: num(order.tva_added) }),
    lines: ((lines ?? []) as Row[]).map((l) => ({
      lineId: str(l.id),
      name: str(l.name),
      option: typeof l.option_label === "string" ? l.option_label : null,
      unitPrice: num(l.unit_price),
      left: Math.max(0, num(l.quantity) - num(l.exchanged_qty)),
    })),
  };
  return <NewOrder setup={setup} exchange={exchange} />;
}
