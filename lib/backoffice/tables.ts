import "server-only";
import QRCode from "qrcode";
import { createClient } from "@/lib/supabase/server";
import { shopUrl } from "@/lib/storefront/shop-url";
import type { TablesBoard, BoardBill, BoardRound, BoardLine, BoardTable, BoardHistory, Picker, PickerGroup } from "./tables-types";
import { getProducts } from "@/lib/storefront/data";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { ownerText, type Lang, type Localized } from "@/lib/i18n/owner-text";

/**
 * The staff Tables board (10b+ Part B), read with the member's OWN session
 * (RLS: only their shop). Order lines use an explicit column list (never
 * cost / extras_cost). The device fingerprint is never sent to the page —
 * only "sent from a phone" (to offer "Block this phone").
 */
const ROUND_SELECT =
  "id, display_number, round_no, created_at, status, kitchen_state, stage, guest_name, notes, subtotal, total, tva_amount, tva_rate, tva_included, " +
  "table_bill_id, device_hash, kitchen_changed_at, cancel_reason, customers (name, phone), " +
  "order_items (id, product_id, variant_id, name, option_label, quantity, unit_price, addons, removals, kitchen_note, deal_choices, created_at)";

const num = (x: unknown) => (typeof x === "number" ? x : Number(x ?? 0) || 0);

function readLine(r: Record<string, unknown>): BoardLine {
  const addons = Array.isArray(r.addons)
    ? (r.addons as Record<string, unknown>[]).map((a) => ({
        name: String(a?.name ?? ""),
        groupId: typeof a?.group_id === "string" ? a.group_id : null,
        optionId: typeof a?.option_id === "string" ? a.option_id : null,
      }))
    : [];
  const deal = Array.isArray(r.deal_choices)
    ? (r.deal_choices as Record<string, unknown>[]).map((d) => ({
        step: String(d?.step ?? ""),
        item: String(d?.item ?? ""),
        stepId: typeof d?.step_id === "string" ? d.step_id : null,
        productId: typeof d?.product_id === "string" ? d.product_id : null,
      }))
    : [];
  return {
    id: String(r.id),
    productId: typeof r.product_id === "string" ? r.product_id : null,
    variantId: typeof r.variant_id === "string" ? r.variant_id : null,
    name: String(r.name ?? ""),
    option: typeof r.option_label === "string" ? r.option_label : null,
    quantity: num(r.quantity),
    unitPrice: num(r.unit_price),
    addons,
    removals: Array.isArray(r.removals) ? (r.removals as unknown[]).filter((x): x is string => typeof x === "string") : [],
    note: typeof r.kitchen_note === "string" ? r.kitchen_note : null,
    deal,
  };
}

function readRound(o: Record<string, unknown>): BoardRound {
  const c = o.customers as { name?: string; phone?: string } | null;
  return {
    id: String(o.id),
    number: String(o.display_number ?? ""),
    round: num(o.round_no),
    at: String(o.created_at),
    status: String(o.status) as BoardRound["status"],
    kitchen: (o.kitchen_state as BoardRound["kitchen"]) ?? null,
    stage: typeof o.stage === "string" ? o.stage : null,
    guest: typeof o.guest_name === "string" ? o.guest_name : null,
    phone: c?.phone ?? null,
    fromPhone: typeof o.device_hash === "string",
    notes: typeof o.notes === "string" ? o.notes : null,
    subtotal: num(o.subtotal),
    total: num(o.total),
    tva: num(o.tva_amount),
    changed: typeof o.kitchen_changed_at === "string",
    cancelReason: typeof o.cancel_reason === "string" ? o.cancel_reason : null,
    billId: String(o.table_bill_id ?? ""),
    lines: ((o.order_items ?? []) as Record<string, unknown>[])
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .map(readLine),
  };
}

function readBill(b: Record<string, unknown>, rounds: BoardRound[]): BoardBill {
  const mine = rounds.filter((r) => r.billId === b.id).sort((x, y) => x.round - y.round);
  const live = mine.filter((r) => r.status !== "cancelled" && r.status !== "refused");
  const service = num(b.service_amount);
  const serviceTva = num(b.service_tva);
  const tvaAdded = b.tva_rate != null && b.tva_included === false;
  return {
    id: String(b.id),
    tableId: String(b.table_id),
    status: String(b.status) as BoardBill["status"],
    checkNumber: num(b.check_number),
    openedAt: String(b.opened_at),
    closedAt: typeof b.closed_at === "string" ? b.closed_at : null,
    paidWith: typeof b.paid_with === "string" ? (b.paid_with as BoardBill["paidWith"]) : null,
    servicePct: num(b.service_pct),
    service,
    serviceTva,
    tvaRate: b.tva_rate == null ? null : num(b.tva_rate),
    tvaIncluded: b.tva_included !== false,
    billAsked: typeof b.bill_asked_at === "string",
    receiptPhone: typeof b.receipt_phone === "string" ? b.receipt_phone : null,
    reopened: typeof b.reopened_at === "string",
    rounds: mine,
    subtotal: live.reduce((n, r) => n + r.subtotal, 0),
    tva: live.reduce((n, r) => n + r.tva, 0) + serviceTva,
    total: Math.round((live.reduce((n, r) => n + r.total, 0) + service + (tvaAdded ? serviceTva : 0)) * 100) / 100,
  };
}

/** Everything the board shows. Also cancels held rounds that waited too long. */
export async function getTablesBoard(shopId: string, owner: boolean): Promise<TablesBoard | null> {
  const supabase = await createClient();
  await supabase.rpc("table_expire_held", { p_shop: shopId });
  const dayStart = new Date(Date.now() - 20 * 3600_000).toISOString();
  const [tables, bills, closed, settings, blocked] = await Promise.all([
    supabase.from("shop_tables").select("id, name, seats, zone, visible, position, waiter_called_at").eq("shop_id", shopId).order("position"),
    supabase.from("table_bills").select("*").eq("shop_id", shopId).eq("status", "open"),
    supabase.from("table_bills").select("*").eq("shop_id", shopId).eq("status", "closed").gte("closed_at", dayStart).order("closed_at", { ascending: false }).limit(30),
    supabase.from("shop_restaurant_settings").select("restaurant_on, dine_in_on, table_ok_first, table_hold_minutes, table_ordering_paused, kitchen_sound_on, kitchen_screen_on").eq("shop_id", shopId).maybeSingle(),
    supabase.from("blocked_devices").select("id, reason, blocked_at, order_id").eq("shop_id", shopId).is("unblocked_at", null).order("blocked_at", { ascending: false }).limit(50),
  ]);
  if (tables.error || bills.error || closed.error) {
    console.error("[tables]", tables.error?.message ?? bills.error?.message ?? closed.error?.message);
    return null;
  }
  const billRows = [...(bills.data ?? []), ...(closed.data ?? [])] as Record<string, unknown>[];
  const ids = billRows.map((b) => String(b.id));
  const rounds = ids.length
    ? await supabase.from("orders").select(ROUND_SELECT).in("table_bill_id", ids).order("round_no")
    : { data: [], error: null };
  if (rounds.error) {
    console.error("[tables] rounds:", rounds.error.message);
    return null;
  }
  const allRounds = ((rounds.data ?? []) as unknown as Record<string, unknown>[]).map(readRound);
  const blockedOrders = (blocked.data ?? []).map((b) => b.order_id).filter((x): x is string => typeof x === "string");
  const numbers = blockedOrders.length
    ? (((await supabase.from("orders").select("id, display_number, table_number").in("id", blockedOrders)).data ?? []) as { id: string; display_number: string; table_number: string | null }[])
    : [];
  const s = (settings.data ?? {}) as Record<string, unknown>;
  const tableRows: BoardTable[] = ((tables.data ?? []) as Record<string, unknown>[]).map((t) => ({
    id: String(t.id),
    name: String(t.name),
    seats: t.seats == null ? null : num(t.seats),
    zone: typeof t.zone === "string" ? t.zone : null,
    visible: t.visible !== false,
    waiterCalled: typeof t.waiter_called_at === "string" && Date.parse(t.waiter_called_at) > Date.now() - 30 * 60_000,
  }));
  return {
    owner,
    on: s.restaurant_on === true && s.dine_in_on === true,
    okFirst: s.table_ok_first !== false,
    holdMinutes: num(s.table_hold_minutes) || 15,
    paused: s.table_ordering_paused === true,
    soundOn: s.kitchen_sound_on !== false,
    kitchenOn: s.kitchen_screen_on === true,
    tables: tableRows,
    bills: ((bills.data ?? []) as Record<string, unknown>[]).map((b) => readBill(b, allRounds)),
    closedToday: ((closed.data ?? []) as Record<string, unknown>[]).map((b) => readBill(b, allRounds)),
    blocked: (blocked.data ?? []).map((b) => {
      const o = numbers.find((n) => n.id === b.order_id);
      return { id: String(b.id), reason: String(b.reason), at: String(b.blocked_at), order: o?.display_number ?? null, table: o?.table_number ?? null };
    }),
    at: new Date().toISOString(),
  };
}

/** One bill's history (who, when, before → after, reason). */
export async function getBillHistory(billId: string): Promise<BoardHistory[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("table_bill_history")
    .select("at, actor_label, action, before_text, after_text, reason")
    .eq("bill_id", billId)
    .order("at", { ascending: false })
    .limit(100);
  return ((data ?? []) as Record<string, unknown>[]).map((h) => ({
    at: String(h.at),
    who: String(h.actor_label ?? ""),
    action: String(h.action ?? ""),
    before: typeof h.before_text === "string" ? h.before_text : null,
    after: typeof h.after_text === "string" ? h.after_text : null,
    reason: typeof h.reason === "string" ? h.reason : null,
  }));
}

/** QR codes (members only: the codes are never public). SVG strings. */
export async function getTableQrs(shopId: string, slug: string): Promise<{ id: string; name: string; zone: string | null; visible: boolean; url: string; svg: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("shop_tables").select("id, name, zone, visible, code").eq("shop_id", shopId).order("position");
  return Promise.all(
    ((data ?? []) as { id: string; name: string; zone: string | null; visible: boolean; code: string }[]).map(async (t) => {
      const url = shopUrl(slug, `/t/${t.code}`);
      const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return { id: t.id, name: t.name, zone: t.zone, visible: t.visible, url, svg };
    }),
  );
}

/** The 80 mm check of one bill (open or closed). */
export async function getCheckBill(billId: string): Promise<{ bill: BoardBill; table: string; shopId: string } | null> {
  const supabase = await createClient();
  const { data: b } = await supabase.from("table_bills").select("*").eq("id", billId).maybeSingle();
  if (!b) return null;
  const [{ data: rounds }, { data: t }] = await Promise.all([
    supabase.from("orders").select(ROUND_SELECT).eq("table_bill_id", billId).order("round_no"),
    supabase.from("shop_tables").select("name").eq("id", (b as Record<string, unknown>).table_id as string).maybeSingle(),
  ]);
  const all = ((rounds ?? []) as unknown as Record<string, unknown>[]).map(readRound);
  return { bill: readBill(b as Record<string, unknown>, all), table: String((t as { name?: string } | null)?.name ?? ""), shopId: String((b as Record<string, unknown>).shop_id) };
}

/** Items the staff can add at a table (the shop's public menu data; names in the shop's default language). */
export async function getTablePicker(shopId: string, lang: Lang): Promise<Picker> {
  const [products, menu] = await Promise.all([getProducts(shopId), getStoreMenu(shopId)]);
  const text = (x: Localized | string | null | undefined) => ownerText(x ?? null, lang, lang);
  const all = (x: Localized | null | undefined) => (x ? Object.values(x).filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : []);
  const byId = new Map(products.map((p) => [p.id, p]));
  const groups: Record<string, PickerGroup> = {};
  for (const g of Object.values(menu?.groups ?? {})) {
    groups[g.id] = { id: g.id, name: text(g.name), required: g.required, min: g.min, max: g.max, options: g.options.map((o) => ({ id: o.id, name: text(o.name), price: o.price, all: all(o.name) })) };
  }
  return {
    groups,
    products: products
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        price: p.salePrice ?? p.price,
        variants: p.variants.map((v) => ({ id: v.id, label: v.label, price: v.priceOverride })),
        groups: menu?.settings.addonsOn ? (menu.itemGroups[p.id] ?? []) : [],
        leaveOut: p.leaveOut.map((l) => ({ key: (l.en ?? "").trim(), label: text(l), all: all(l) })).filter((l) => l.key),
        noteOn: p.kitchenNoteOn,
        steps: (menu?.deals[p.id] ?? []).map((s) => ({
          id: s.id,
          name: text(s.name),
          items: s.items.map((i) => ({ productId: i.productId, name: byId.get(i.productId)?.name ?? "", upgrade: i.upgrade })).filter((i) => i.name),
        })),
        dineIn: p.orderTypes.includes("dine_in"),
      })),
  };
}
