import { fill, t } from "@/lib/i18n";
import type { StoreProduct } from "@/lib/storefront/types";

const d = t.dish;
/** Plant-based badges use the palette's "positive" green. */
const GREEN = new Set(["vegetarian", "vegan"]);

/**
 * A dish's badges (Vegetarian, Halal, Chef's pick…), spice level as chilies
 * and, with `facts`, calories / serves. Nothing shows when nothing is set.
 * Theme tokens only.
 */
export function DishBadges({ product, facts = false, size = "md" }: { product: Pick<StoreProduct, "dishBadges" | "spicy" | "calories" | "serves">; facts?: boolean; size?: "sm" | "md" }) {
  const chip = size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs";
  const items: React.ReactNode[] = product.dishBadges.map((b) => (
    <li key={b} className={`rounded-full border font-semibold ${GREEN.has(b) ? "border-sf-positive bg-sf-positive text-sf-on-positive" : "border-sf-border bg-sf-surface text-sf-text"} ${chip}`}>{d.badges[b]}</li>
  ));
  if (product.spicy > 0) {
    items.push(
      // 1–3 chilies + the word ("Spicy", "Spicy 2", "Very spicy"); screen readers hear the word only.
      <li key="spicy" className={`inline-flex items-center gap-1 rounded-full border border-sf-border bg-sf-surface font-semibold text-sf-accent-text ${chip}`}>
        <span aria-hidden className="tracking-tighter">{"🌶".repeat(Math.min(3, product.spicy))}</span>
        <span>{d.spicy[Math.min(3, product.spicy)]}</span>
      </li>,
    );
  }
  if (facts && product.calories !== null) items.push(<li key="kcal" className={`text-sf-muted ${chip} px-0`}>{fill(d.calories, { n: product.calories })}</li>);
  if (facts && product.serves !== null) items.push(<li key="serves" className={`text-sf-muted ${chip} px-0`}>{fill(d.serves, { n: product.serves })}</li>);
  if (items.length === 0) return null;
  return <ul className="flex flex-wrap items-center gap-1.5">{items}</ul>;
}
