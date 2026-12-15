import "server-only";
import { createClient } from "@/lib/supabase/server";
import { shopAssetUrl } from "@/lib/storefront/photos";
import { parseThemeSettings, resolveShopPalette } from "@/lib/storefront/theme-settings";
import { isThemeId, DEFAULT_THEME, type ThemeId } from "@/lib/storefront/themes";
import type { ResolvedPalette } from "@/lib/storefront/palette";
import type { Localized } from "@/lib/i18n/owner-text";
import type { InvoiceRaw } from "./invoice";

/*
 * The invoice's data for a SHOP MEMBER (their own session: RLS = only their shop). Explicit columns only —
 * never order_items.cost / extras_cost, never anything about profit. The private link (Step 13.3) returns the SAME
 * shape from a server-only database function.
 */
export const INVOICE_ORDER_COLUMNS =
  "id, shop_id, display_number, created_at, status, stage, method, payment_method, source, customer_language, " +
  "governorate, district, city, neighbourhood, street, building, floor, apartment, details, landmark, area_name, " +
  "subtotal, discount, reward_label, reward_amount, delivery_fee, courier_fee, extra_fees, total, tva_rate, tva_included, " +
  "tva_amount, tva_number, exchange_credit, exchange_fee, refund_owed, refunded, paid_amount, deposit_status, deposit_amount, " +
  "whish_status, gift_wrap, gift_message, table_number, updated_at, customers (name, phone), exchange_parent:exchange_of (display_number), " +
  "order_items (name, code, option_label, quantity, unit_price, addons, removals, deal_choices, reward_free, created_at)";

export const INVOICE_SHOP_COLUMNS =
  "name, tagline, logo_path, whatsapp_number, instagram, lbp_on, lbp_rate, default_language, exchange_days, invoice_policy, policy_text, " +
  "invoice_show_codes, theme, theme_settings, shop_restaurant_settings (restaurant_on)";

type Row = Record<string, unknown>;
const one = <T,>(x: unknown): T | null => (Array.isArray(x) ? (x[0] as T) ?? null : (x as T) ?? null);
const n = (x: unknown) => (x == null ? null : Number(x));

export type InvoiceData = { orderId: string; raw: InvoiceRaw; theme: ThemeId; palette: ResolvedPalette; restaurant: boolean; updatedAt: string };

/** Shapes the order + shop rows (from the member's select or the private link's function) into InvoiceRaw. */
export function toInvoiceRaw(o: Row, s: Row): InvoiceData {
  const cust = one<Row>(o.customers);
  const parent = one<Row>(o.exchange_parent);
  const rest = one<Row>(s.shop_restaurant_settings);
  const items = ((o.order_items ?? []) as Row[]).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const theme = isThemeId(s.theme) ? s.theme : DEFAULT_THEME;
  const restaurant = rest?.restaurant_on === true;
  const raw: InvoiceRaw = {
    order: {
      display_number: String(o.display_number ?? ""),
      created_at: String(o.created_at),
      status: String(o.status ?? ""),
      stage: (o.stage as string | null) ?? null,
      method: String(o.method ?? "delivery"),
      payment_method: (o.payment_method as string | null) ?? null,
      source: (o.source as string | null) ?? null,
      customer_language: (o.customer_language as string | null) ?? null,
      customer_name: (cust?.name as string | null) ?? null,
      customer_phone: (cust?.phone as string | null) ?? null,
      governorate: o.governorate as string | null, district: o.district as string | null, city: o.city as string | null,
      neighbourhood: o.neighbourhood as string | null, street: o.street as string | null, building: o.building as string | null,
      floor: o.floor as string | null, apartment: o.apartment as string | null, details: o.details as string | null,
      landmark: o.landmark as string | null, area_name: o.area_name as string | null,
      subtotal: Number(o.subtotal ?? 0),
      discount: Number(o.discount ?? 0),
      reward_label: (o.reward_label as string | null) ?? null,
      reward_amount: n(o.reward_amount),
      delivery_fee: Number(o.delivery_fee ?? 0),
      courier_fee: n(o.courier_fee),
      extra_fees: ((o.extra_fees ?? []) as { label: string; amount: number | string }[]).map((x) => ({ label: x.label, amount: Number(x.amount) })),
      total: Number(o.total ?? 0),
      tva_rate: n(o.tva_rate),
      tva_included: o.tva_included == null ? null : o.tva_included !== false,
      tva_amount: n(o.tva_amount),
      tva_number: (o.tva_number as string | null) ?? null,
      exchange_of_number: (parent?.display_number as string | null) ?? null,
      exchange_credit: n(o.exchange_credit),
      exchange_fee: n(o.exchange_fee),
      refund_owed: n(o.refund_owed),
      refunded: n(o.refunded),
      paid_amount: n(o.paid_amount),
      deposit_status: (o.deposit_status as string | null) ?? null,
      deposit_amount: n(o.deposit_amount),
      whish_status: (o.whish_status as string | null) ?? null,
      gift_wrap: o.gift_wrap === true,
      gift_message: (o.gift_message as string | null) ?? null,
      table_number: (o.table_number as string | null) ?? null,
    },
    items: items.map((i) => ({
      name: String(i.name ?? ""),
      code: (i.code as string | null) ?? null,
      option_label: (i.option_label as string | null) ?? null,
      quantity: Number(i.quantity ?? 0),
      unit_price: Number(i.unit_price ?? 0),
      addons: i.addons,
      removals: i.removals,
      deal_choices: i.deal_choices,
      reward_free: i.reward_free === true,
    })),
    shop: {
      name: String(s.name ?? ""),
      tagline: (s.tagline as string | null) || null,
      logo_url: shopAssetUrl(s.logo_path as string | null),
      whatsapp: (s.whatsapp_number as string | null) || null,
      instagram: (s.instagram as string | null) || null,
      lbp_rate: s.lbp_on && s.lbp_rate ? Number(s.lbp_rate) : null,
      default_language: (s.default_language as string | null) ?? null,
      exchange_days: s.exchange_days == null ? null : Number(s.exchange_days),
      invoice_policy: (s.invoice_policy as Localized | null) ?? null,
      policy_text: (s.policy_text as string | null) ?? null,
      invoice_show_codes: s.invoice_show_codes !== false,
      restaurant,
    },
  };
  return {
    orderId: String(o.id ?? ""),
    raw,
    theme,
    palette: resolveShopPalette(theme, parseThemeSettings(s.theme_settings)).palette,
    restaurant,
    updatedAt: String(o.updated_at ?? o.created_at),
  };
}

/** One order of the member's CURRENT shop (null = not theirs / not found). */
export async function getInvoiceData(shopId: string, orderId: string): Promise<InvoiceData | null> {
  const supabase = await createClient();
  const [{ data: o }, { data: s }] = await Promise.all([
    supabase.from("orders").select(INVOICE_ORDER_COLUMNS).eq("id", orderId).eq("shop_id", shopId).is("table_bill_id", null).maybeSingle(),
    supabase.from("shops").select(INVOICE_SHOP_COLUMNS).eq("id", shopId).maybeSingle(),
  ]);
  if (!o || !s) return null;
  return toInvoiceRaw(o as unknown as Row, s as unknown as Row);
}
