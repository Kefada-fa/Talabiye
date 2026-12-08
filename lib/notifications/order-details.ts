import "server-only";
import { uniqueParts } from "@/lib/orders/address";
import { tvaLabel, tvaValue } from "@/lib/checkout/tva";
import { googleMapsLink } from "@/lib/maps/config";
import { formatDay } from "@/lib/checkout/days";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrderDetails } from "./types";

/**
 * Loads one order with its shop, customer and items, using the ADMIN client
 * (these tables are private). Simple separate queries — easy to read.
 */
export async function loadOrderDetails(
  admin: SupabaseClient,
  orderId: string,
): Promise<OrderDetails> {
  const { data: order, error: orderError } = await admin
    .from("orders")
    .select(
      "id, order_number, display_number, shop_id, customer_id, subtotal, discount, delivery_fee, total, " +
        "method, governorate, district, city, neighbourhood, street, details, " +
        "delivery_area, delivery_address, notes, payment_method, extra_fees, gift_wrap, gift_message, fulfil_date, landmark, " +
        "area_name, building, floor, apartment, lat, lng, table_number, tva_rate, tva_included, tva_amount, tva_number",
    )
    .eq("id", orderId)
    .single();
  if (orderError || !order) throw new Error(`order ${orderId} not found: ${orderError?.message}`);

  const o = order as unknown as {
    id: string;
    order_number: number;
    display_number: string;
    shop_id: string;
    customer_id: string;
    subtotal: number | string;
    discount: number | string;
    delivery_fee: number | string;
    total: number | string;
    method: "pickup" | "delivery" | "dine_in";
    governorate: string | null;
    area_name: string | null;
    table_number: string | null;
    tva_rate: number | string | null;
    tva_included: boolean | null;
    tva_amount: number | string;
    tva_number: string | null;
    building: string | null;
    floor: string | null;
    apartment: string | null;
    lat: number | string | null;
    lng: number | string | null;
    district: string | null;
    city: string | null;
    neighbourhood: string | null;
    street: string | null;
    details: string | null;
    delivery_area: string | null;
    delivery_address: string | null;
    notes: string | null;
    payment_method: "cod" | "whish";
    extra_fees: { label: string; amount: number | string }[] | null;
    gift_wrap: boolean;
    gift_message: string | null;
    fulfil_date: string | null;
    landmark: string | null;
  };

  const [shopRes, customerRes, itemsRes] = await Promise.all([
    admin.from("shops").select("name, slug").eq("id", o.shop_id).single(),
    admin.from("customers").select("name, phone").eq("id", o.customer_id).single(),
    admin
      .from("order_items")
      .select("name, option_label, unit_price, quantity, created_at")
      .eq("order_id", o.id)
      .order("created_at"),
  ]);
  if (shopRes.error) throw new Error(`shop: ${shopRes.error.message}`);
  if (customerRes.error) throw new Error(`customer: ${customerRes.error.message}`);
  if (itemsRes.error) throw new Error(`items: ${itemsRes.error.message}`);

  // Address in one line; older orders only had area + address.
  // Own-area orders: street, building, floor, apartment, area. Map pin = a Google Maps link.
  const place = uniqueParts([o.street, o.building, o.floor, o.apartment, o.neighbourhood, o.area_name, o.city, o.district, o.governorate]).join(", ");
  const map = o.lat != null && o.lng != null ? ` — ${googleMapsLink({ lat: Number(o.lat), lng: Number(o.lng) })}` : "";
  const address =
    o.method !== "delivery"
      ? null
      : place
        ? place + (o.details ? ` — ${o.details}` : "") + map
        : [o.delivery_area, o.delivery_address].filter(Boolean).join(", ") || null;

  return {
    orderId: o.id,
    orderNumber: o.order_number,
    displayNumber: o.display_number,
    shopName: shopRes.data.name,
    shopSlug: shopRes.data.slug,
    customerName: customerRes.data.name,
    customerPhone: customerRes.data.phone,
    method: o.method,
    table: o.table_number,
    address,
    notes: o.notes,
    extras: [
      ...(o.gift_wrap
        ? [{
            label: t.emails.orderCreated.giftWrap,
            value: (o.extra_fees ?? []).length > 0
              ? (o.extra_fees ?? []).map((x) => `${x.label} ${formatPrice(Number(x.amount))}`).join(", ")
              : t.emails.orderCreated.free,
          }]
        : []),
      ...(o.gift_message ? [{ label: t.emails.orderCreated.giftMessage, value: o.gift_message }] : []),
      ...(o.fulfil_date
        ? [{ label: o.method === "pickup" ? t.emails.orderCreated.pickupDay : t.emails.orderCreated.deliveryDay, value: formatDay(o.fulfil_date) }]
        : []),
      ...(o.landmark ? [{ label: t.emails.orderCreated.landmark, value: o.landmark }] : []),
      // TVA (own line; never counted as sales)
      ...(o.tva_rate !== null && Number(o.tva_amount) > 0
        ? [{ label: tvaLabel(Number(o.tva_rate), o.tva_included !== false), value: tvaValue(Number(o.tva_amount), o.tva_included !== false) + (o.tva_number ? ` · ${fill(t.tva.number, { number: o.tva_number })}` : "") }]
        : []),
    ],
    paymentMethod: o.payment_method,
    items: (itemsRes.data ?? []).map((i) => ({
      name: i.name,
      option: i.option_label,
      quantity: i.quantity,
      unitPrice: Number(i.unit_price),
      lineTotal: Number(i.unit_price) * i.quantity,
    })),
    subtotal: Number(o.subtotal),
    discount: Number(o.discount),
    deliveryFee: Number(o.delivery_fee),
    total: Number(o.total),
  };
}
