/**
 * Testing round fixes (10.5): quantity rules, Welcome text + All items
 * sections. Run: npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { maxQuantity } from "../lib/storefront/pricing";
import { MAX_QTY_PER_ITEM, type StoreProduct } from "../lib/storefront/types";
import { defaultSections, readSections, withSingles, newSection, isSingle, canHide, checkSection, type AnySection } from "../lib/storefront/section-types";
import { sectionNeed, sectionStatus, type StatusContext } from "../lib/storefront/section-status";
import { THEMES, type ThemeId } from "../lib/storefront/themes";

// ------------------------------------------------------------ quantity (#4)
const variant = (id: string, stock: number | null) => ({ id, value1Id: id, value2Id: null, label: id, stock, priceOverride: null });
const item = (over: Partial<StoreProduct> = {}) => ({ id: "p", price: 10, salePrice: null, stock: null, variants: [], optionTypes: [], ...over }) as unknown as StoreProduct;

test("quantity: lowest of stock and max pieces; 99 when nothing limits it", () => {
  assert.equal(MAX_QTY_PER_ITEM, 99);
  assert.equal(maxQuantity(item({ stock: null }), null), 99, "untracked, no max pieces");
  assert.equal(maxQuantity(item({ stock: null }), null, 30), 30, "max pieces");
  assert.equal(maxQuantity(item({ stock: 5 }), null, 30), 5, "stock is lower");
  assert.equal(maxQuantity(item({ stock: 50 }), null, 20), 20, "max pieces is lower");
  assert.equal(maxQuantity(item({ stock: 0 }), null, 20), 0, "sold out");
  assert.equal(maxQuantity(item({ stock: 150 }), null, null), 99, "safety cap");
});

test("quantity: an item with options needs a choice first (then that option's stock)", () => {
  const p = item({ variants: [variant("a", 3), variant("b", null)] as never });
  assert.equal(maxQuantity(p, null, 20), 0, "nothing chosen → choose first");
  assert.equal(maxQuantity(p, p.variants[0], 20), 3);
  assert.equal(maxQuantity(p, p.variants[1], 20), 20, "untracked option → max pieces");
});

// ------------------------------------------------------------ sections (#1, #10)
const types = (l: AnySection[]) => l.map((s) => s.type);

test("every theme's default page has Welcome text after the hero and All items before the footer pages", () => {
  for (const id of Object.keys(THEMES) as ThemeId[]) {
    const l = defaultSections(THEMES[id].defaultSections);
    const t = types(l);
    assert.equal(t.filter((x) => x === "welcome").length, 1, id);
    assert.equal(t.filter((x) => x === "all_items").length, 1, id);
    assert.equal(t.indexOf("welcome"), t.indexOf("hero") + 1, `${id}: welcome after hero`);
    assert.ok(t.indexOf("all_items") < t.indexOf("about"), `${id}: all items before About`);
  }
});

test("old saved pages get Welcome text (after the hero) and All items (after the sections)", () => {
  const saved = [
    { id: "a", type: "announcement", visible: true, content: {} },
    { id: "h", type: "hero", visible: true, content: {} },
    { id: "r", type: "product_row", visible: true, content: {} },
    { id: "ab", type: "about", visible: true, content: {} },
  ];
  assert.deepEqual(types(readSections(saved, [])), ["announcement", "hero", "welcome", "product_row", "all_items", "about"]);
});

test("one of each: extra copies dropped, All items always visible, can be moved", () => {
  const saved = [
    { id: "x1", type: "all_items", visible: false, content: { per_load: 48 } },
    { id: "w", type: "welcome", visible: false, content: {} },
    { id: "r", type: "product_row", visible: true, content: {} },
    { id: "x2", type: "all_items", visible: true, content: {} },
  ];
  const l = readSections(saved, []);
  assert.deepEqual(types(l), ["all_items", "welcome", "product_row"], "kept where the owner put it");
  const all = l[0];
  assert.equal(all.visible, true, "All items can't be hidden");
  assert.equal(all.type === "all_items" && all.content.per_load, 48);
  assert.equal(l[1].visible, false, "Welcome text can be hidden");
  assert.ok(isSingle("welcome") && isSingle("all_items") && !isSingle("hero"));
  assert.ok(canHide("welcome") && !canHide("all_items"));
  assert.equal(types(withSingles(l)).length, 3, "stable");
});

test("items per load: only 12 / 24 / 48 (anything else → 24)", () => {
  const l = readSections([{ id: "x", type: "all_items", visible: true, content: { per_load: 1000 } }], []);
  const s = l.find((x) => x.type === "all_items")!;
  assert.equal(s.type === "all_items" && s.content.per_load, 24);
  assert.deepEqual(checkSection(s), []);
});

const ctx = (hasWelcome: boolean): StatusContext => ({
  products: [], reviewIds: new Set(), swatchOptions: [], hasAbout: false, hasContact: false, deliversEverywhere: false, giftWrapOn: false, hasWelcome, now: 0,
});

test("Welcome text: live with its own text or the old Shop profile text; hidden when empty", () => {
  const w = newSection("welcome", () => "abcdef12") as AnySection;
  assert.equal(sectionNeed(w, ctx(false)), "text");
  assert.equal(sectionNeed(w, ctx(true)), null, "old welcome text fills it");
  const own = { ...w, content: { text: { en: "Hi!" } } } as AnySection;
  assert.equal(sectionNeed(own, ctx(false)), null);
  assert.equal(sectionStatus({ ...own, visible: false } as AnySection, "atelier", ctx(false)).state, "hidden");
  assert.ok(checkSection({ ...w, content: { text: { en: "<b>hi</b>" } } } as AnySection).length > 0, "no HTML");
});

test("All items is always live, even if saved hidden", () => {
  const a = { ...newSection("all_items", () => "abcdef13"), visible: false } as AnySection;
  assert.equal(sectionStatus(a, "pulse", ctx(false)).state, "live");
});
