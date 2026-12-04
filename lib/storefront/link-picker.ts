/**
 * The "Choose a page" dropdown ↔ LinkTarget (pure, unit-tested).
 * Dropdown values: "none", "page:home", "collection:<name>",
 * "category:<name>", "product", "link".
 */
import { t } from "../i18n";
import { SHOP_PAGES, type LinkTarget, type ShopPage } from "./section-types";

export function pickerValue(v: LinkTarget): string {
  switch (v.to) {
    case "page": return `page:${v.page ?? "home"}`;
    case "collection": return v.collection ? `collection:${v.collection}` : "none";
    case "category": return v.category ? `category:${v.category}` : "none";
    case "product": return "product";
    case "link": return "link";
    default: return "none";
  }
}

/** The new target for a dropdown choice (keeps the item / link already typed). */
export function targetFromPicker(choice: string, current: LinkTarget): LinkTarget {
  const [kind, ...rest] = choice.split(":");
  const name = rest.join(":");
  if (kind === "page" && (SHOP_PAGES as readonly string[]).includes(name)) return { to: "page", page: name as ShopPage };
  if (kind === "collection" && name) return { to: "collection", collection: name };
  if (kind === "category" && name) return { to: "category", category: name };
  if (kind === "product") return { to: "product", product_id: current.to === "product" ? (current.product_id ?? "") : "" };
  if (kind === "link") return { to: "link", link: current.to === "link" ? (current.link ?? "") : "" };
  return { to: "none" };
}

/** A NEW custom link must start with https:// (older saved "/…" shop paths still work). */
export function customLinkProblem(link: string): string | null {
  if (!link) return null;
  if (link.startsWith("/") && !link.startsWith("//")) return null; // an older shop path
  return /^https:\/\/[^\s/$.?#][^\s]*$/i.test(link) ? null : t.backoffice.shopPage.linkPicker.httpsOnly;
}
