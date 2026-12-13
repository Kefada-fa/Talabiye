import { fill, t } from "@/lib/i18n";
import type { LineChoices } from "./choices";

/*
 * An order line's saved picks (order_items.addons / removals / kitchen_note / deal_choices snapshots)
 * back into the cart's LineChoices + display lines — for "Order again" (unit-tested).
 */
type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const list = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);
const str = (x: unknown) => (typeof x === "string" ? x : "");

/** The picks of one order line, as the cart keeps them, + how they read ("Burger: Classic", "No onions"). */
export function linePicks(i: Row): { choices: LineChoices; choiceLines: string[] } | null {
  const d = t.dish;
  const addons = list(i.addons).filter((a) => UUID.test(str(a.group_id)) && UUID.test(str(a.option_id)));
  const deal = list(i.deal_choices).filter((x) => UUID.test(str(x.step_id)) && UUID.test(str(x.product_id)));
  const removals = (Array.isArray(i.removals) ? i.removals : []).filter((r): r is string => typeof r === "string" && r !== "");
  const note = str(i.kitchen_note).trim();
  if (!addons.length && !deal.length && !removals.length && !note) return null;
  const lines: string[] = deal.map((x) => fill(d.stepPick, { step: str(x.step), item: str(x.item) }));
  const groups = new Map<string, string[]>();
  for (const a of addons) groups.set(str(a.group), [...(groups.get(str(a.group)) ?? []), str(a.name)]);
  for (const [group, names] of groups) lines.push(fill(d.groupLine, { group, options: names.join(", ") }));
  for (const r of removals) lines.push(fill(d.without, { name: r }));
  if (note) lines.push(fill(d.noteLine, { note }));
  return {
    choices: {
      addons: addons.map((a) => ({ groupId: str(a.group_id), optionId: str(a.option_id) })),
      removals,
      note,
      deal: deal.map((x) => ({ stepId: str(x.step_id), productId: str(x.product_id) })),
    },
    choiceLines: lines,
  };
}

