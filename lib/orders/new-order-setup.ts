import "server-only";
import { getDeliveryAreas, getDeliveryPrices, getProducts, type getShopBySlug } from "@/lib/storefront/data";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { createClient } from "@/lib/supabase/server";
import { getCompanyReach, getDeliveryPartners } from "@/lib/orders/delivery";
import { activeListOwner } from "@/lib/delivery/price-lists";
import type { MemberRole } from "@/lib/backoffice/rights";
import type { NewOrderSetup } from "@/components/backoffice/new-order/new-order";

type Shop = NonNullable<Awaited<ReturnType<typeof getShopBySlug>>>;

/**
 * Everything "+ New order" and "Edit order" need: the catalogue as customers see it (active items, today's
 * prices), the delivery prices customers pay (the ACTIVE list), who delivers, tables (dine-in).
 */
export async function loadNewOrderSetup(shop: Shop, role: MemberRole): Promise<NewOrderSetup> {
  const supabase = await createClient();
  const [products, menu, prices, governorates, partners, reach, row, tables, bills] = await Promise.all([
    getProducts(shop.id),
    getStoreMenu(shop.id),
    getDeliveryPrices(shop.id),
    shop.deliveryMode === "areas" ? Promise.resolve([]) : getDeliveryAreas(shop),
    getDeliveryPartners(shop.id),
    getCompanyReach(shop.id),
    supabase.from("shops").select("delivery_by, main_company_id").eq("id", shop.id).maybeSingle(),
    supabase.from("shop_tables").select("id, name, seats, zone").eq("shop_id", shop.id).eq("visible", true).order("position"),
    supabase.from("table_bills").select("id, table_id").eq("shop_id", shop.id).eq("status", "open"),
  ]);
  // An open bill = the sum of its live rounds (as on the Tables board, before service).
  const open = (bills.data ?? []) as { id: string; table_id: string }[];
  const rounds = open.length
    ? ((await supabase.from("orders").select("table_bill_id, total").in("table_bill_id", open.map((b) => b.id)).not("status", "in", "(cancelled,refused)")).data ?? []) as { table_bill_id: string; total: number | string }[]
    : [];
  const billOf = new Map(open.map((b) => [b.table_id, Math.round(rounds.filter((r) => r.table_bill_id === b.id).reduce((s, r) => s + Number(r.total ?? 0), 0) * 100) / 100]));
  const dineIn = !!menu?.settings.restaurantOn && !!menu?.settings.dineInOn;
  // Who delivers with the prices customers pay (= private.active_list): own drivers or the Main company.
  const by = row.data?.delivery_by === "own" || row.data?.delivery_by === "both" ? row.data.delivery_by : "company";
  const main = partners.companies.find((c) => c.id === row.data?.main_company_id) ?? null;
  const owner = activeListOwner(by, main);
  const carrier = owner === "own" ? null : (main?.name ?? null);
  const others = partners.companies
    .filter((c) => c.active && c.id !== owner && reach[c.id])
    .map((c) => ({ name: c.name, reach: reach[c.id] }));
  return {
    role,
    lang: shop.defaultLanguage,
    deliveryOn: shop.deliveryOn,
    whishOn: !!shop.whish,
    minOrder: shop.minOrder,
    products,
    menu,
    prices,
    governorates,
    carrier,
    others,
    lbpRate: shop.lbpRate,
    restaurant: !!menu?.settings.restaurantOn,
    dineIn,
    tables: dineIn
      ? ((tables.data ?? []) as { id: string; name: string; seats: number | null; zone: string | null }[]).map((x) => ({ ...x, bill: billOf.get(x.id) ?? null }))
      : [],
  };
}
