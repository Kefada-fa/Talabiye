import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getShopBySlug } from "@/lib/storefront/data";
import { createClient } from "@/lib/supabase/server";
import { loadNewOrderSetup } from "@/lib/orders/new-order-setup";
import { canEditOrder } from "@/lib/orders/edit";
import { isStage } from "@/lib/orders/stages";
import { maxQuantity } from "@/lib/storefront/pricing";
import type { NewLine } from "@/lib/orders/new-order";
import type { StoreProduct } from "@/lib/storefront/types";
import { Card } from "@/components/backoffice/ui";
import { NewOrder, type EditData } from "@/components/backoffice/new-order/new-order";

const N = t.backoffice.newOrder;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: N.edit.title.replace(" {number}", "") };

/** Live → order → "Edit order": the New order screen, filled in (order_edit checks everything again). */
export default function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
      <EditOrderLoader params={params} />
    </Suspense>
  );
}

type Row = Record<string, unknown>;
const str = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => Number(x ?? 0);

async function EditOrderLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const back = (
    <Link href="/dashboard/live" className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{N.back}</Link>
  );
  if (!UUID.test(id)) return <Card><p className="text-bo-muted">{N.edit.notFound}</p>{back}</Card>;
  const shop = await getShopBySlug(ctx.current.slug);
  if (!shop) return <Card><p className="text-bo-muted">{N.errors.generic}</p>{back}</Card>;
  const supabase = await createClient();
  // RLS: only this member's shop; never costs (explicit columns).
  const [{ data: o }, { data: lines }] = await Promise.all([
    supabase
      .from("orders")
      .select("id, display_number, status, stage, method, total, refund_owed, paid_amount, deposit_status, deposit_amount, shop_discount, delivery_fee, courier_fee, notes, reward_label, table_bill_id, handover_id, balance_open, area_id, governorate, district, city, neighbourhood, street, building, floor, apartment, details, guest_name, customer_email, source, customers (name, phone)")
      .eq("id", id)
      .eq("shop_id", ctx.current.id)
      .maybeSingle(),
    supabase
      .from("order_items")
      .select("id, product_id, variant_id, name, option_label, quantity, unit_price, addons, removals, kitchen_note, deal_choices, reward_free, created_at")
      .eq("order_id", id)
      .order("created_at")
      .order("id"),
  ]);
  if (!o) return <Card><p className="text-bo-muted">{N.edit.notFound}</p>{back}</Card>;
  const order = o as Row;
  if (!canEditOrder({
    status: str(order.status), stage: isStage(order.stage) ? order.stage : null, tableRound: order.table_bill_id != null,
    handedOver: order.handover_id != null, balanceOpen: order.balance_open === true, exchange: order.source === "exchange",
  })) {
    return (
      <Card>
        <p className="text-bo-muted">{t.checkout.orderErrors.edit_locked}</p>
        <Link href={`/dashboard/live?open=${id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-bo-accent underline underline-offset-4">{N.edit.backToOrder}</Link>
      </Card>
    );
  }

  const setup = await loadNewOrderSetup(shop, ctx.current.role);
  const items = (lines ?? []) as Row[];
  // The pieces this order already holds count as available again (they are given back first when saving).
  const held = new Map<string, number>();
  for (const l of items) {
    if (typeof l.product_id !== "string") continue;
    const k = `${l.product_id}|${str(l.variant_id)}`;
    held.set(k, (held.get(k) ?? 0) + num(l.quantity));
  }
  const products: StoreProduct[] = setup.products.map((p) => ({
    ...p,
    stock: p.stock === null ? null : p.stock + (held.get(`${p.id}|`) ?? 0),
    variants: p.variants.map((v) => ({ ...v, stock: v.stock === null ? null : v.stock + (held.get(`${p.id}|${v.id}`) ?? 0) })),
  }));
  const byId = new Map(products.map((p) => [p.id, p]));

  const kept: NewLine[] = items.map((l) => {
    const p = typeof l.product_id === "string" ? byId.get(l.product_id) : undefined;
    const v = p?.variants.find((x) => x.id === l.variant_id) ?? null;
    const addons = Array.isArray(l.addons) ? (l.addons as Row[]).map((a) => str(a.name)).filter(Boolean) : [];
    const removals = Array.isArray(l.removals) ? (l.removals as unknown[]).map((r) => fill(t.backoffice.restaurant.kitchen.no, { name: String(r) })) : [];
    const deal = Array.isArray(l.deal_choices) ? (l.deal_choices as Row[]).map((d) => [str(d.step), str(d.item)].filter(Boolean).join(": ")) : [];
    const qty = num(l.quantity);
    return {
      key: `line:${str(l.id)}`,
      lineId: str(l.id),
      productId: str(l.product_id),
      variantId: typeof l.variant_id === "string" ? l.variant_id : null,
      quantity: qty,
      unitPrice: num(l.unit_price),
      name: str(l.name),
      optionText: typeof l.option_label === "string" ? l.option_label : null,
      choices: null,
      choiceLines: [...deal, ...addons, ...removals, ...(typeof l.kitchen_note === "string" && l.kitchen_note ? [l.kitchen_note] : [])],
      // A deleted item can't go up (its stock is unknown).
      maxQuantity: p ? Math.max(qty, maxQuantity(p, v, null)) : qty,
    };
  });

  const customer = order.customers as { name?: string; phone?: string } | null;
  const areaKnown = typeof order.area_id === "string" && setup.prices?.mode === "areas" && setup.prices.areas.some((a) => a.id === order.area_id);
  const edit: EditData = {
    id,
    number: str(order.display_number),
    method: order.method === "delivery" ? "delivery" : "pickup",
    status: str(order.status),
    total: num(order.total),
    refundOwed: order.refund_owed == null ? null : num(order.refund_owed),
    paidBefore: order.paid_amount == null ? null : num(order.paid_amount),
    depositPaid: order.deposit_status === "paid" ? num(order.deposit_amount) : 0,
    customer: [customer?.name ?? str(order.guest_name), customer?.phone ?? "", str(order.customer_email)].filter(Boolean).join(" · "),
    shopDiscount: num(order.shop_discount),
    fee: order.courier_fee != null ? num(order.courier_fee) : num(order.delivery_fee),
    // Items-only Whish: the fee is paid in cash to the company's driver — never part of what the shop asks on Whish.
    courier: order.courier_fee != null,
    notes: str(order.notes),
    reward: typeof order.reward_label === "string" ? order.reward_label : null,
    lines: kept,
    addr: {
      areaId: areaKnown ? (order.area_id as string) : null,
      governorate: str(order.governorate), district: str(order.district), city: str(order.city),
      neighbourhood: str(order.neighbourhood), street: str(order.street), building: str(order.building),
      floor: str(order.floor), apartment: str(order.apartment), details: str(order.details),
    },
  };
  return <NewOrder setup={{ ...setup, products }} edit={edit} />;
}
