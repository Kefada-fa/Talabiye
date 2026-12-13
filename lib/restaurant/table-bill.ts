/**
 * "Your table's bill" as the customer sees it (server-only table_bill_view
 * → this shape). Never names, phones or the device fingerprint — the
 * database leaves them out; this only reads what it sends.
 */
export type RoundStateName = "waiting" | "sent" | "kitchen" | "served" | "expired" | "rejected";
export const ROUND_STATES: RoundStateName[] = ["waiting", "sent", "kitchen", "served", "expired", "rejected"];

export type BillLine = {
  name: string;
  option: string | null;
  quantity: number;
  total: number;
  addons: string[];
  removals: string[];
  note: string | null;
  deal: { step: string; item: string }[];
};
export type BillRound = { id: string; round: number; at: string; mine: boolean; state: RoundStateName; subtotal: number; total: number; lines: BillLine[] };
export type TableBillView = {
  billId: string;
  table: string;
  open: boolean;
  checkNumber: number;
  rounds: BillRound[];
  subtotal: number;
  servicePct: number;
  service: number;
  tva: { rate: number; included: boolean; amount: number } | null;
  total: number;
  billAsked: boolean;
  waiterCalled: boolean;
  /** Loyalty reward on the bill (filled by the server action; null = none). */
  reward?: { label: string; amount: number } | null;
};

const num = (x: unknown) => (typeof x === "number" ? x : typeof x === "string" ? Number(x) || 0 : 0);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);

/** table_bill_view's reply → the page's shape; null = the session has ended. */
export function readBillView(data: unknown): TableBillView | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.ok !== true || typeof d.bill_id !== "string") return null;
  const rounds: BillRound[] = (Array.isArray(d.rounds) ? d.rounds : []).map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const state = ROUND_STATES.includes(o.state as RoundStateName) ? (o.state as RoundStateName) : "sent";
    return {
      id: str(o.id),
      round: num(o.round),
      at: str(o.at),
      mine: o.mine === true,
      state,
      subtotal: num(o.subtotal),
      total: num(o.total),
      lines: (Array.isArray(o.lines) ? o.lines : []).map((l) => {
        const x = (l ?? {}) as Record<string, unknown>;
        const deal = (Array.isArray(x.deal) ? x.deal : []).map((v) => {
          const y = (v ?? {}) as Record<string, unknown>;
          return { step: str(y.step), item: str(y.item) };
        });
        return {
          name: str(x.name),
          option: typeof x.option === "string" ? x.option : null,
          quantity: num(x.quantity),
          total: num(x.total),
          addons: strs(x.addons),
          removals: strs(x.removals),
          note: typeof x.note === "string" ? x.note : null,
          deal,
        };
      }),
    };
  });
  const tva = d.tva && typeof d.tva === "object" ? (d.tva as Record<string, unknown>) : null;
  return {
    billId: d.bill_id,
    table: str(d.table),
    open: d.ended !== true,
    checkNumber: num(d.check_number),
    rounds,
    subtotal: num(d.subtotal),
    servicePct: num(d.service_pct),
    service: num(d.service),
    tva: tva ? { rate: num(tva.rate), included: tva.included !== false, amount: num(tva.amount) } : null,
    total: num(d.total),
    billAsked: d.bill_asked === true,
    waiterCalled: d.waiter_called === true,
  };
}

/** Rounds that count (not expired / rejected). */
export const liveRounds = (b: TableBillView) => b.rounds.filter((r) => r.state !== "expired" && r.state !== "rejected");
