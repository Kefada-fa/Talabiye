/** Shapes of the staff Tables board (shared by the server loader and the page). */
export type BoardLine = {
  id: string;
  productId: string | null;
  variantId: string | null;
  name: string;
  option: string | null;
  quantity: number;
  unitPrice: number;
  addons: { name: string; groupId: string | null; optionId: string | null }[];
  removals: string[];
  note: string | null;
  deal: { step: string; item: string; stepId: string | null; productId: string | null }[];
};

export type BoardRound = {
  id: string;
  number: string; // KF-0012
  round: number;
  at: string;
  status: "unconfirmed" | "pending" | "paid" | "cancelled" | "refused";
  kitchen: "held" | "new" | "preparing" | "ready" | "done" | null;
  /** Where the round is (Step 11): confirmed → preparing → ready → served. */
  stage: string | null;
  guest: string | null;
  phone: string | null; // only when the customer typed one
  fromPhone: boolean; // sent from a table phone (→ "Block this phone")
  notes: string | null;
  subtotal: number;
  total: number;
  tva: number;
  changed: boolean;
  cancelReason: string | null;
  billId: string;
  lines: BoardLine[];
};

export type BoardBill = {
  id: string;
  tableId: string;
  status: "open" | "closed" | "cancelled";
  checkNumber: number;
  openedAt: string;
  closedAt: string | null;
  paidWith: "cash" | "card" | "whish" | null;
  servicePct: number;
  service: number;
  serviceTva: number;
  tvaRate: number | null;
  tvaIncluded: boolean;
  billAsked: boolean;
  receiptPhone: string | null;
  reopened: boolean;
  rounds: BoardRound[];
  subtotal: number;
  tva: number;
  total: number;
};

export type BoardTable = { id: string; name: string; seats: number | null; zone: string | null; visible: boolean; waiterCalled: boolean };

export type TablesBoard = {
  owner: boolean;
  on: boolean; // Restaurant + Dine-in on
  okFirst: boolean;
  holdMinutes: number;
  paused: boolean;
  soundOn: boolean;
  /** Live → Kitchen is on (then the kitchen presses Ready). */
  kitchenOn: boolean;
  tables: BoardTable[];
  bills: BoardBill[]; // open
  closedToday: BoardBill[];
  blocked: { id: string; reason: string; at: string; order: string | null; table: string | null }[];
  at: string;
};

export type BoardHistory = { at: string; who: string; action: string; before: string | null; after: string | null; reason: string | null };

export type TableState = "free" | "needs_ok" | "open" | "bill" | "waiter";

/** A tile's state: Waiter! > Bill asked > Needs OK > Open bill > Free. */
export function tableState(t: BoardTable, bill: BoardBill | undefined): TableState {
  if (t.waiterCalled) return "waiter";
  if (bill?.billAsked) return "bill";
  if (bill?.rounds.some((r) => r.kitchen === "held" && r.status === "unconfirmed")) return "needs_ok";
  if (bill) return "open";
  return "free";
}

/** Rounds that count on the bill. */
export const liveBillRounds = (b: BoardBill) => b.rounds.filter((r) => r.status !== "cancelled" && r.status !== "refused");

// ---- "+ Add item" / line edit picker (built on the server from the menu)
export type PickerGroup = { id: string; name: string; required: boolean; min: number; max: number; options: { id: string; name: string; price: number; all: string[] }[] };
export type PickerProduct = {
  id: string;
  name: string;
  kind: "item" | "deal";
  price: number; // what a plain one costs now (sale / no sale)
  variants: { id: string; label: string; price: number | null }[];
  groups: string[]; // its add-on groups, in order
  leaveOut: { key: string; label: string; all: string[] }[]; // key = the English text (place_order's key)
  noteOn: boolean;
  steps: { id: string; name: string; items: { productId: string; name: string; upgrade: number }[] }[];
  dineIn: boolean; // "Available for" dine-in
};
export type Picker = { products: PickerProduct[]; groups: Record<string, PickerGroup> };
