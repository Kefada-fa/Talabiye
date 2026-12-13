import { waDigits, waLink } from "../whatsapp";
import { formatPrice } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { formatDay } from "@/lib/checkout/days";
import type { Receipt } from "./receipt";
import { googleMapsLink } from "@/lib/maps/config";
import { paymentText } from "./payment";
import { tvaLabel, tvaValue } from "./tva";
import { customerSplit } from "@/lib/orders/whish-split";

/** The pre-filled WhatsApp message the customer sends to the shop. */
export function buildWhatsappMessage(r: Receipt): string {
  const m = t.order.whatsappMessage;
  // Whish = items only: "Items $14 (Whish) · Delivery $4 (cash to the driver)" — never one mixed total.
  const split = r.paymentMethod === "whish" ? customerSplit(r.total, r.whishCash) : null;
  const lines = [
    fill(m.greeting, { shop: r.shopName, number: r.displayNumber }),
    ...r.items.flatMap((i) => [
      fill(m.line, {
        qty: i.quantity,
        name: (i.option ? `${i.name} (${i.option})` : i.name) + (i.free ? ` — ${t.loyalty.free}` : ""),
        total: formatPrice(i.lineTotal),
      }),
      ...(i.extras ?? []).map((x) => fill(m.extra, { text: x })),
    ]),
    ...(r.moreItems > 0 ? [`• … +${r.moreItems}`] : []),
    "",
    ...(r.reward && r.reward.amount > 0 ? [`${fill(t.loyalty.checkout.line, { label: r.reward.label })}: −${formatPrice(r.reward.amount)}`] : []),
    ...(r.method === "delivery" && !split
      ? [r.freeDelivery ? m.freeDelivery : fill(m.delivery, { fee: formatPrice(r.deliveryFee) })]
      : []),
    ...(r.extraFees ?? []).map((x) => fill(m.giftWrap, { label: x.label, price: formatPrice(x.amount) })),
    ...(r.tva && r.tva.amount > 0 ? [`${tvaLabel(r.tva.rate, r.tva.included)}: ${tvaValue(r.tva.amount, r.tva.included)}`] : []),
    split ? fill(m.split, { items: formatPrice(split.whish), fee: formatPrice(split.cash) }) : fill(m.total, { total: formatPrice(r.total) }),
    fill(m.name, { name: r.customerName }),
    r.method === "delivery" ? fill(m.deliveryTo, { place: r.place ?? "" }) : r.method === "dine_in" ? fill(m.table, { table: r.table ?? "" }) : m.pickup,
    ...(r.pin ? [fill(m.location, { link: googleMapsLink(r.pin) })] : []),
    ...(r.fulfilDate && r.fulfilTime ? [fill(m.scheduled, { day: formatDay(r.fulfilDate), time: r.fulfilTime })] : []),
    ...(r.fulfilDate && !r.fulfilTime ? [fill(r.method === "pickup" ? m.pickupDay : m.deliveryDay, { day: formatDay(r.fulfilDate) })] : []),
    ...(r.giftMessage ? [fill(m.giftMessage, { text: r.giftMessage })] : []),
    fill(m.payment, { method: paymentText(r.method, r.paymentMethod) }),
  ];
  return lines.join("\n");
}

/** https://wa.me/<number>?text=<message>, or null if the shop has no number. */
export function buildWhatsappLink(r: Receipt): string | null {
  if (!r.whatsapp) return null;
  if (!waDigits(r.whatsapp)) return null;
  return waLink(r.whatsapp, buildWhatsappMessage(r));
}
