/**
 * Restaurant mode settings (Settings → Restaurant) — one row per shop in
 * `shop_restaurant_settings`. Every feature is a switch; food shop types
 * start from a preset (`RESTAURANT_PRESETS`). PLUS features are shown
 * greyed ("Coming soon") until their step.
 * The database checks the same ranges (migration 20261206100000).
 */
import type { ShopTypeId } from "../storefront/shopTypes";

export const SLOT_MINUTES = [15, 30, 60] as const;
export type SlotMinutes = (typeof SLOT_MINUTES)[number];
export const BUSY_MINUTES = [0, 15, 30] as const;
export const PREP_MAX = 240;
export const SLOT_MAX_ORDERS = 500;
export const CART_UPSELL_MAX = 6;

export type RestaurantSettings = {
  restaurantOn: boolean;
  addonsOn: boolean;
  badgesOn: boolean;
  upsellsOn: boolean;
  dealsOn: boolean;
  hoursOrderingOn: boolean;
  closedMode: "none" | "later";
  laterOn: boolean;
  slotMinutes: SlotMinutes;
  slotMaxOrders: number | null;
  prepMin: number | null;
  prepMax: number | null;
  busyMinutes: number;
  busyUntil: string | null;
  dineInOn: boolean;
  /** Dine-in from the normal shop page with a typed table number (off = only from table QR links, 10b+). */
  dineInNoQr: boolean;
  kitchenSoundOn: boolean;
  /** Live → Kitchen tab (off: Orders cards / table rounds get Preparing → Ready). */
  kitchenScreenOn: boolean;
  /** Kitchen screen off: print the kitchen ticket when an order is confirmed. */
  kitchenPrintOnConfirm: boolean;
  cartUpsell: string[];
  // Table ordering (QR links, Part B)
  tableOkFirst: boolean; // the first round from each phone waits for a staff OK
  tableRoundsMax: number; // rounds per table per 10 minutes (1–20)
  tableIdleHours: number; // a table session ends after this many hours without activity (1–12)
  tableHoldMinutes: number; // unconfirmed first rounds are cancelled after (5–60)
  servicePct: number; // service charge 0–25 %
  tableOrderingPaused: boolean; // "Pause table ordering" (a quick control, not part of the form)
  /** "Book a table" button on the shop page (a WhatsApp message; nothing saved). */
  bookButtonOn: boolean;
};

export const TABLE_LIMITS = { roundsMax: [1, 20], idleHours: [1, 12], holdMinutes: [5, 60], servicePct: [0, 25] } as const;

export const DEFAULT_RESTAURANT: RestaurantSettings = {
  restaurantOn: false,
  addonsOn: false,
  badgesOn: false,
  upsellsOn: false,
  dealsOn: false,
  hoursOrderingOn: false,
  closedMode: "later",
  laterOn: false,
  slotMinutes: 30,
  slotMaxOrders: null,
  prepMin: null,
  prepMax: null,
  busyMinutes: 0,
  busyUntil: null,
  dineInOn: false,
  dineInNoQr: false,
  kitchenSoundOn: true,
  kitchenScreenOn: false,
  kitchenPrintOnConfirm: true,
  cartUpsell: [],
  tableOkFirst: true,
  tableRoundsMax: 3,
  tableIdleHours: 3,
  tableHoldMinutes: 15,
  servicePct: 0,
  tableOrderingPaused: false,
  bookButtonOn: false,
};

/** The columns, for selects. */
export const RESTAURANT_COLUMNS =
  "restaurant_on, addons_on, badges_on, upsells_on, deals_on, hours_ordering_on, closed_mode, later_on, slot_minutes, " +
  "slot_max_orders, prep_min, prep_max, busy_minutes, busy_until, dine_in_on, dine_in_no_qr, kitchen_sound_on, cart_upsell, " +
  "table_ok_first, table_rounds_max, table_idle_hours, table_hold_minutes, service_pct, table_ordering_paused, book_button_on, " +
  "kitchen_screen_on, kitchen_print_on_confirm";

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : null);

/** A database row → settings (missing row = defaults). */
export function readRestaurantSettings(row: Record<string, unknown> | null | undefined): RestaurantSettings {
  if (!row) return { ...DEFAULT_RESTAURANT };
  const slot = num(row.slot_minutes);
  return {
    restaurantOn: row.restaurant_on === true,
    addonsOn: row.addons_on === true,
    badgesOn: row.badges_on === true,
    upsellsOn: row.upsells_on === true,
    dealsOn: row.deals_on === true,
    hoursOrderingOn: row.hours_ordering_on === true,
    closedMode: row.closed_mode === "none" ? "none" : "later",
    laterOn: row.later_on === true,
    slotMinutes: (SLOT_MINUTES as readonly number[]).includes(slot ?? -1) ? (slot as SlotMinutes) : 30,
    slotMaxOrders: num(row.slot_max_orders),
    prepMin: num(row.prep_min),
    prepMax: num(row.prep_max),
    busyMinutes: num(row.busy_minutes) ?? 0,
    busyUntil: typeof row.busy_until === "string" ? row.busy_until : null,
    dineInOn: row.dine_in_on === true,
    dineInNoQr: row.dine_in_no_qr === true,
    kitchenSoundOn: row.kitchen_sound_on !== false,
    kitchenScreenOn: row.kitchen_screen_on === true,
    kitchenPrintOnConfirm: row.kitchen_print_on_confirm !== false,
    cartUpsell: Array.isArray(row.cart_upsell) ? row.cart_upsell.filter((x): x is string => typeof x === "string") : [],
    tableOkFirst: row.table_ok_first !== false,
    tableRoundsMax: num(row.table_rounds_max) ?? 3,
    tableIdleHours: num(row.table_idle_hours) ?? 3,
    tableHoldMinutes: num(row.table_hold_minutes) ?? 15,
    servicePct: num(row.service_pct) ?? 0,
    tableOrderingPaused: row.table_ordering_paused === true,
    bookButtonOn: row.book_button_on === true,
  };
}

/** Busy right now? (+N minutes on the shown time until it ends at closing.) */
export function busyNow(s: Pick<RestaurantSettings, "busyMinutes" | "busyUntil">, now: number): number {
  if (!s.busyMinutes || !s.busyUntil) return 0;
  return Date.parse(s.busyUntil) > now ? s.busyMinutes : 0;
}

/** The settings the owner edits (everything except busy, which is a quick control). */
export type RestaurantForm = Omit<RestaurantSettings, "busyMinutes" | "busyUntil" | "tableOrderingPaused">;

export type RestaurantFormErrors = Partial<Record<"prep" | "slotMaxOrders" | "cartUpsell" | "tables", "prep" | "prepOrder" | "slotMax" | "upsellMax" | "tableRules">>;

/** Problems with the form (same rules as the database). */
export function restaurantProblems(f: RestaurantForm): RestaurantFormErrors {
  const e: RestaurantFormErrors = {};
  const okPrep = (x: number | null) => x === null || (Number.isInteger(x) && x >= 1 && x <= PREP_MAX);
  if ((f.prepMin === null) !== (f.prepMax === null) || !okPrep(f.prepMin) || !okPrep(f.prepMax)) e.prep = "prep";
  else if (f.prepMin !== null && f.prepMax !== null && f.prepMin > f.prepMax) e.prep = "prepOrder";
  if (f.slotMaxOrders !== null && !(Number.isInteger(f.slotMaxOrders) && f.slotMaxOrders >= 1 && f.slotMaxOrders <= SLOT_MAX_ORDERS)) e.slotMaxOrders = "slotMax";
  if (f.cartUpsell.length > CART_UPSELL_MAX) e.cartUpsell = "upsellMax";
  const within = (x: number, [a, b]: readonly [number, number], int = true) => Number.isFinite(x) && (!int || Number.isInteger(x)) && x >= a && x <= b;
  if (!within(f.tableRoundsMax, TABLE_LIMITS.roundsMax) || !within(f.tableIdleHours, TABLE_LIMITS.idleHours)
      || !within(f.tableHoldMinutes, TABLE_LIMITS.holdMinutes) || !within(f.servicePct, TABLE_LIMITS.servicePct, false)
      || Math.round(f.servicePct * 100) !== f.servicePct * 100) e.tables = "tableRules";
  return e;
}

/** The form as database columns. */
export function restaurantRow(f: RestaurantForm): Record<string, unknown> {
  return {
    restaurant_on: f.restaurantOn,
    addons_on: f.addonsOn,
    badges_on: f.badgesOn,
    upsells_on: f.upsellsOn,
    deals_on: f.dealsOn,
    hours_ordering_on: f.hoursOrderingOn,
    closed_mode: f.closedMode,
    later_on: f.laterOn,
    slot_minutes: f.slotMinutes,
    slot_max_orders: f.slotMaxOrders,
    prep_min: f.prepMin,
    prep_max: f.prepMax,
    dine_in_on: f.dineInOn,
    dine_in_no_qr: f.dineInNoQr,
    kitchen_sound_on: f.kitchenSoundOn,
    kitchen_screen_on: f.kitchenScreenOn,
    kitchen_print_on_confirm: f.kitchenPrintOnConfirm,
    cart_upsell: [...new Set(f.cartUpsell)].slice(0, CART_UPSELL_MAX),
    table_ok_first: f.tableOkFirst,
    table_rounds_max: f.tableRoundsMax,
    table_idle_hours: f.tableIdleHours,
    table_hold_minutes: f.tableHoldMinutes,
    service_pct: f.servicePct,
    book_button_on: f.bookButtonOn,
  };
}

// ------------------------------------------------------------------ presets
export const FOOD_TYPES = ["restaurant", "cafe", "sweets", "home_food"] as const satisfies readonly ShopTypeId[];
export type FoodType = (typeof FOOD_TYPES)[number];
export const isFoodType = (x: unknown): x is FoodType => typeof x === "string" && (FOOD_TYPES as readonly string[]).includes(x);

export type RestaurantPreset = {
  /** Suggested categories (the owner renames freely). */
  categories: string[];
  /** Stock isn't counted by default (dishes are made to order). */
  trackStock: false;
  settings: Partial<RestaurantForm>;
};

const ON = { restaurantOn: true, addonsOn: true, badgesOn: true, upsellsOn: true };

export const RESTAURANT_PRESETS: Record<FoodType, RestaurantPreset> = {
  restaurant: {
    categories: ["Starters", "Mains", "Sandwiches", "Salads", "Desserts", "Drinks"],
    trackStock: false,
    settings: { ...ON, dealsOn: true, hoursOrderingOn: true, closedMode: "later", laterOn: true, slotMinutes: 30, prepMin: 25, prepMax: 40, dineInOn: false },
  },
  cafe: {
    categories: ["Hot drinks", "Cold drinks", "Breakfast", "Pastries", "Sandwiches"],
    trackStock: false,
    settings: { ...ON, dealsOn: true, hoursOrderingOn: true, closedMode: "later", laterOn: true, slotMinutes: 15, prepMin: 10, prepMax: 20, dineInOn: true },
  },
  sweets: {
    categories: ["Cakes", "Oriental sweets", "Chocolate", "Boxes & trays", "Cookies"],
    trackStock: false,
    settings: { ...ON, dealsOn: false, hoursOrderingOn: true, closedMode: "later", laterOn: true, slotMinutes: 60, prepMin: 30, prepMax: 60, dineInOn: false },
  },
  home_food: {
    categories: ["Daily dishes", "Mouneh", "Pastries", "Desserts", "Trays for events"],
    trackStock: false,
    settings: { ...ON, dealsOn: false, hoursOrderingOn: false, closedMode: "later", laterOn: true, slotMinutes: 60, prepMin: 60, prepMax: 120, dineInOn: false },
  },
};

/** The form with a preset's switches applied (other choices kept). */
export function applyPreset(f: RestaurantForm, type: FoodType): RestaurantForm {
  return { ...f, ...RESTAURANT_PRESETS[type].settings };
}

// ---------------------------------------------------------- the 5 groups
/** CORE switches work now; PLUS ones are shown greyed ("Coming soon"). */
export const PLUS_FEATURES = {
  menu: ["scheduledMenus", "reels"],
  ordering: ["catering", "tracking"],
  dineIn: [],
  kitchen: [],
  marketing: ["loyalty", "spinWheel", "myOrders"],
} as const;
