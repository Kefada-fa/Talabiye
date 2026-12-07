import { t } from "@/lib/i18n";
import type { BulkAction, ColumnId, DeliveryBy, Method, Move, Stage } from "./stages";

/* Words for the Orders board (one place, so cards, panel and bulk bar agree). */
const L = t.backoffice.live;

/** "Ready for pickup" = waiting for the delivery company's driver. */
const readyWord = (method: Method, by: DeliveryBy) => (method === "delivery" && by !== "own" ? L.moves.readyPickup : L.moves.ready);

export function columnLabel(col: ColumnId, by: DeliveryBy, restaurant: boolean): string {
  switch (col) {
    case "new":
      return L.cols.new;
    case "confirmed":
      return L.cols.confirmed;
    case "preparing":
      return restaurant ? L.cols.preparing : L.cols.packing;
    case "ready":
      return by === "company" ? L.cols.readyPickup : L.cols.ready;
    case "on_way":
      return by === "company" ? L.cols.inTransit : by === "own" ? L.cols.outForDelivery : L.cols.onTheWay;
    default:
      return L.cols.done;
  }
}

export function moveLabel(move: Move, o: { method: Method; kitchen: boolean }, by: DeliveryBy): string {
  if (move === "preparing") return o.kitchen ? L.moves.preparing : L.moves.packing;
  if (move === "ready") return readyWord(o.method, by);
  return L.moves[move];
}

export function stageLabel(stage: Stage, o: { method: Method; kitchen: boolean }, by: DeliveryBy): string {
  if (stage === "preparing") return o.kitchen ? L.stage.preparing : L.stage.packing;
  if (stage === "ready") return o.method === "delivery" && by !== "own" ? L.stage.readyPickup : L.stage.ready;
  return L.stage[stage];
}

export function bulkLabel(a: BulkAction, by: DeliveryBy): string {
  if (a === "ready") return by === "own" ? L.bulk.ready : L.bulk.readyPickup;
  return L.bulk[a];
}
