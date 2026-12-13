/*
 * Delivery price lists (migration 20261228100000): one list per delivery company + the shop's own
 * drivers list. Customers see the ACTIVE list: own drivers → the own list; company / both → the
 * Main company's. Same rules as private.active_list / private.list_fee (unit-tested with the same
 * cases). Pure — no database here.
 */
import type { Localized } from "@/lib/i18n/owner-text";

export type ListMode = "fixed" | "governorate" | "areas";
export type DeliveryBy = "company" | "own" | "both";

export type PriceArea = {
  id: string;
  name: Localized;
  fee: number;
  minOrder: number | null;
  freeOver: number | null;
  extraMinutes: number;
};

/** What the storefront may know (public.delivery_prices): never a company name or a return fee. */
export type DeliveryPrices = {
  mode: ListMode;
  fixedFee: number;
  freeOn: boolean;
  freeAbove: number | null;
  /** Governorate → fee (missing = no delivery there). */
  fees: Record<string, number>;
  areas: PriceArea[];
};

const num = (x: unknown): number | null => (x === null || x === undefined || x === "" || Number.isNaN(Number(x)) ? null : Number(x));
export const isListMode = (x: unknown): x is ListMode => x === "fixed" || x === "governorate" || x === "areas";

/** public.delivery_prices(shop) → DeliveryPrices (null = no list / inactive shop / bad data). */
export function parseDeliveryPrices(raw: unknown): DeliveryPrices | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isListMode(r.mode)) return null;
  const fees: Record<string, number> = {};
  if (r.fees && typeof r.fees === "object" && !Array.isArray(r.fees)) {
    for (const [g, f] of Object.entries(r.fees as Record<string, unknown>)) {
      const n = num(f);
      if (n !== null) fees[g] = n;
    }
  }
  const areas = Array.isArray(r.areas)
    ? (r.areas as Record<string, unknown>[]).filter((a) => a && typeof a.id === "string").map((a) => ({
        id: String(a.id),
        name: (a.name ?? {}) as Localized,
        fee: num(a.fee) ?? 0,
        minOrder: num(a.min_order),
        freeOver: num(a.free_over),
        extraMinutes: Number(a.extra_minutes ?? 0),
      }))
    : [];
  return { mode: r.mode, fixedFee: num(r.fixed_fee) ?? 0, freeOn: r.free_on === true, freeAbove: num(r.free_above), fees, areas };
}

/** Which list customers see (ids): own drivers → own; company / both → the Main company's (when active). */
export function activeListOwner(by: DeliveryBy, main: { id: string; active: boolean } | null): "own" | string {
  if (by === "own" || !main || !main.active) return "own";
  return main.id;
}

const norm = (s: string) => s.trim().toLowerCase();
const names = (n: Localized) => Object.values(n ?? {}).filter((v): v is string => typeof v === "string" && v.trim() !== "").map(norm);

/**
 * A remembered area (id + name, from an earlier visit) in TODAY's list: by id, else by name in any
 * language (the Main company or own ↔ company may have changed). Null = ask the customer again —
 * never an error, never a wrong fee.
 */
export function matchArea<A extends { id: string; name: Localized }>(
  remembered: { id: string; name?: string | null } | null,
  areas: A[],
): A | null {
  if (!remembered) return null;
  const byId = areas.find((a) => a.id === remembered.id);
  if (byId) return byId;
  const n = remembered.name ? norm(remembered.name) : "";
  if (!n) return null;
  return areas.find((a) => names(a.name).includes(n)) ?? null;
}

/** A list (with its areas) as the back office reads it. */
export type PriceList = {
  id: string;
  companyId: string | null;
  mode: ListMode;
  fixedFee: number;
  freeOn: boolean;
  freeAbove: number | null;
  returnFee: number | null;
  fees: Record<string, number>;
  areas: (PriceArea & { visible: boolean })[];
};

/**
 * A company's fee for an order (= private.list_fee): by the list's mode — the order's area (id, or
 * name in any language), its governorate, or the fixed fee. Free delivery doesn't matter. No match =
 * what the customer paid, `matched: false` ("check fee").
 */
export function listFee(
  list: Pick<PriceList, "mode" | "fixedFee" | "fees" | "areas"> | null,
  o: { areaId: string | null; areaName: string | null; governorate: string | null; deliveryFee: number; courierFee: number | null },
): { fee: number; matched: boolean } {
  const paid = Math.round((o.deliveryFee + (o.courierFee ?? 0)) * 100) / 100;
  if (!list) return { fee: paid, matched: false };
  let fee: number | null = null;
  if (list.mode === "areas") {
    const a = matchArea(o.areaId ? { id: o.areaId, name: o.areaName } : o.areaName ? { id: "", name: o.areaName } : null, list.areas);
    fee = a ? a.fee : null;
  } else if (list.mode === "governorate") {
    fee = o.governorate && o.governorate in list.fees ? list.fees[o.governorate] : null;
  } else {
    fee = list.fixedFee;
  }
  return fee === null ? { fee: paid, matched: false } : { fee, matched: true };
}

/** Where a list delivers, as the Live hand-over needs it (members only, never public). */
export type ReachList = { mode: ListMode; govs: string[]; areas: { id: string; names: string[] }[] };
export type OrderPlace = { governorate: string | null; areaId: string | null; areaName: string | null };

/**
 * Does a company deliver to this order? (= private.list_reach, same cases): fixed fee = everywhere;
 * per governorate = it has a fee there; own areas = a SHOWN area matches (id, or name in any language).
 * "unknown" = no list, or the order's place can't be read (old orders) — those still go, "check fee".
 */
export function listReach(list: ReachList | null, o: OrderPlace): "yes" | "no" | "unknown" {
  if (!list) return "unknown";
  if (list.mode === "fixed") return "yes";
  if (list.mode === "governorate") {
    const g = o.governorate?.trim();
    if (!g) return "unknown";
    return list.govs.includes(o.governorate as string) ? "yes" : "no";
  }
  const name = o.areaName?.trim() ? norm(o.areaName) : "";
  if (!o.areaId && !name) return "unknown";
  return list.areas.some((a) => a.id === o.areaId || (name !== "" && a.names.map(norm).includes(name))) ? "yes" : "no";
}

/** The orders a company can't take (in order), with where they go — for "2 orders can't go with …". */
export function blockedOrders<O extends { id: string; number: string; place: OrderPlace }>(list: ReachList | null, orders: O[]) {
  return orders
    .filter((o) => listReach(list, o.place) === "no")
    .map((o) => ({ id: o.id, number: o.number, where: o.place.areaName ?? o.place.governorate ?? "" }));
}
