import { t } from "../i18n";

const m = t.backoffice.restaurant.menu;
/** What the Menu page needs of an item. */
export type MenuItemLike = { id: string; kind: "item" | "deal"; categories: string[] };

const OTHER = "\u0000other";
const DEALS = "\u0000deals";

export type MenuGroup<T extends MenuItemLike = MenuItemLike> = { key: string; label: string; labelId: string | null; items: T[] };

/**
 * Items grouped by category (an item in several shows under its FIRST
 * category, in the category order), "No category" and "Meal deals" last.
 */
export function groupMenu<T extends MenuItemLike>(products: T[], categories: { id: string; name: string }[]): MenuGroup<T>[] {
  const order = new Map(categories.map((c, i) => [c.name.toLowerCase(), i]));
  const groups = new Map<string, MenuGroup<T>>(categories.map((c) => [c.name.toLowerCase(), { key: c.name.toLowerCase(), label: c.name, labelId: c.id, items: [] }]));
  const other: MenuGroup<T> = { key: OTHER, label: m.other, labelId: null, items: [] };
  const deals: MenuGroup<T> = { key: DEALS, label: m.deals, labelId: null, items: [] };
  for (const p of products) {
    if (p.kind === "deal") {
      deals.items.push(p);
      continue;
    }
    const first = [...p.categories].filter((c) => order.has(c.toLowerCase())).sort((a, b) => order.get(a.toLowerCase())! - order.get(b.toLowerCase())!)[0];
    (first ? groups.get(first.toLowerCase())! : other).items.push(p);
  }
  return [...groups.values(), other, deals].filter((g) => g.items.length > 0);
}

/** The whole menu in display order (what reorder_menu saves). */
export const menuOrder = (groups: MenuGroup[]): string[] => groups.flatMap((g) => g.items.map((i) => i.id));

