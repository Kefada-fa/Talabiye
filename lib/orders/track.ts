/*
 * The customer's tracking page (Step 11 C2): which steps an order shows and
 * where it is now. Pure, unit-tested. The data comes from the server-only
 * order_track() (a fixed list of fields — never the delivery company's name
 * or its tracking number).
 */
export type TrackMode = "company" | "own" | "delivery" | "pickup" | "dine_in";
export type StepKey = "received" | "confirmed" | "packed" | "preparing" | "in_transit" | "out_for_delivery" | "on_the_way" | "delivered" | "ready" | "picked_up" | "served";
export type TrackEnd = "cancelled" | "refused" | "returned" | null;

export type TrackInput = {
  method: "delivery" | "pickup" | "dine_in";
  courier: "company" | "own" | null;
  stage: string | null;
  status: string;
  returned: boolean;
};

/** Delivery by a company / own driver / not decided yet ("both", not handed over); pickup; dine-in. */
export function trackMode(o: Pick<TrackInput, "method" | "courier">): TrackMode {
  if (o.method === "pickup") return "pickup";
  if (o.method === "dine_in") return "dine_in";
  return o.courier ?? "delivery";
}

const STEPS: Record<TrackMode, StepKey[]> = {
  company: ["received", "confirmed", "packed", "in_transit", "delivered"],
  own: ["received", "confirmed", "packed", "out_for_delivery", "delivered"],
  delivery: ["received", "confirmed", "packed", "on_the_way", "delivered"],
  pickup: ["received", "confirmed", "ready", "picked_up"],
  dine_in: ["received", "confirmed", "preparing", "served"],
};

export const stepsFor = (mode: TrackMode): StepKey[] => STEPS[mode];

/** How far along: index into stepsFor(mode). */
function stageIndex(mode: TrackMode, stage: string | null): number {
  switch (stage) {
    case null:
    case "new":
      return 0;
    case "confirmed":
      return 1;
    case "preparing":
      return mode === "pickup" ? 1 : 2; // pickup: still "confirmed" until it is ready
    case "ready":
      return 2;
    case "in_transit":
    case "out_for_delivery":
      return mode === "pickup" || mode === "dine_in" ? 2 : 3;
    case "delivered":
    case "picked_up":
    case "served":
      return STEPS[mode].length - 1;
    default:
      return 0;
  }
}

/** Stopped orders: cancelled, refused at the door / not delivered, came back to the shop. */
export function trackEnd(o: Pick<TrackInput, "status" | "returned">): TrackEnd {
  if (o.returned) return "returned";
  if (o.status === "cancelled") return "cancelled";
  if (o.status === "refused") return "refused";
  return null;
}

export type TrackState = {
  mode: TrackMode;
  steps: { key: StepKey; done: boolean; current: boolean }[];
  /** The step the order is at (the headline); null when stopped. */
  current: StepKey | null;
  end: TrackEnd;
  /** 0–100 for the progress bar. */
  progress: number;
  /** Delivered / picked up / served: "Rate your order" + "Order again". */
  finished: boolean;
};

export function trackState(o: TrackInput): TrackState {
  const mode = trackMode(o);
  const keys = STEPS[mode];
  const end = trackEnd(o);
  const at = end ? -1 : stageIndex(mode, o.stage);
  return {
    mode,
    steps: keys.map((key, i) => ({ key, done: at >= 0 && i <= at, current: i === at })),
    current: at >= 0 ? keys[at] : null,
    end,
    progress: at < 0 ? 0 : Math.round((at / (keys.length - 1)) * 100),
    finished: at === keys.length - 1,
  };
}

/** Refresh the page while the order still moves. */
export const stillMoving = (s: TrackState): boolean => !s.end && !s.finished;

/** Whish box: the order waits for the customer's Whish payment. */
export const waitsForWhish = (o: { payment: string; status: string; whish: { status: string } | null }): boolean =>
  o.payment === "whish" && (o.status === "unconfirmed" || o.status === "pending") && !!o.whish && (o.whish.status === "waiting" || o.whish.status === "proof");

/** The Whish time has passed → "as soon as possible" (tracking page, order page, WhatsApp reminder). */
export const whishOverdue = (dueAt: string | null | undefined, now = Date.now()): boolean =>
  !!dueAt && Date.parse(dueAt) < now;
