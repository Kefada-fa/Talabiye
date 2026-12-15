/*
 * Settings → Invoices preview: a made-up order drawn with the shop's real look (name, logo, tagline, palette,
 * policy, codes). Product-neutral sample items; never real customer data.
 */
import { t } from "@/lib/i18n";
import type { Localized } from "@/lib/i18n/owner-text";
import type { InvoiceRaw } from "./invoice";

const L = t.backoffice.settings.invoices.look;

export function sampleInvoice(shop: {
  name: string; tagline: string | null; logoUrl: string | null; whatsapp: string | null; instagram: string | null;
  prefix: string; exchangeDays: number | null; policy: Localized | null; policyText: string | null; showCodes: boolean; restaurant: boolean;
}): InvoiceRaw {
  return {
    order: {
      display_number: `${shop.prefix}-0005`, created_at: new Date().toISOString(), status: "pending", stage: "confirmed",
      method: "delivery", payment_method: "cod", source: "website", customer_language: "en",
      customer_name: L.sampleCustomer, customer_phone: "+96170123456",
      governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 1", building: "Building 3", floor: "2",
      subtotal: 40, discount: 0, reward_label: null, reward_amount: null, delivery_fee: 4, courier_fee: null, extra_fees: [],
      total: 44, tva_rate: null, tva_included: null, tva_amount: null, tva_number: null, exchange_of_number: null,
      exchange_credit: null, exchange_fee: null, refund_owed: null, refunded: null, paid_amount: null, deposit_status: null,
      deposit_amount: null, whish_status: null, gift_wrap: false, gift_message: null,
    },
    items: [
      { name: L.sampleItem1, code: "A1001", option_label: "Size: M", quantity: 1, unit_price: 25 },
      { name: L.sampleItem2, code: "B2002", option_label: "Size: L", quantity: 1, unit_price: 15 },
    ],
    shop: {
      name: shop.name, tagline: shop.tagline, logo_url: shop.logoUrl, whatsapp: shop.whatsapp, instagram: shop.instagram,
      lbp_rate: null, default_language: "en", exchange_days: shop.exchangeDays, invoice_policy: shop.policy, policy_text: shop.policyText,
      invoice_show_codes: shop.showCodes, restaurant: shop.restaurant,
    },
  };
}
