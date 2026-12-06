/**
 * Step 10.3 fix round: New badge (20 days), Google Maps / Waze links,
 * opening hours in Lebanon time, filters + shop types, badge rows,
 * hero contrast, footer always last, long-text wrapping. Run: npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isNew, newUntil, NEW_DAYS } from "../lib/storefront/new-badge";
import { isDirectionsLink } from "../lib/storefront/directions";
import { beirutClock, hoursProblems, isOpenNow, parseHours, type Hours } from "../lib/storefront/hours";
import { filterChoices, filterKey, parseFilters, passes, possibleFilters } from "../lib/storefront/filters";
import { defaultFilters, SHOP_TYPE_IDS, SHOP_TYPES } from "../lib/storefront/shopTypes";
import { badgeColumns } from "../lib/storefront/layout-rules";
import { heroTextContrast } from "../lib/storefront/hero";
import { emptyContent, isFooterOnly, newSection, pinFooter, readSections, type AnySection } from "../lib/storefront/section-types";
import { sectionNeed, type StatusContext } from "../lib/storefront/section-status";
import type { StoreProduct } from "../lib/storefront/types";

const DAY = 86_400_000;

// ------------------------------------------------------------ New badge
test("New badge: automatic for 20 days after creation, then off; the owner's choice wins", () => {
  const created = "2026-12-01T10:00:00Z";
  const t0 = Date.parse(created);
  assert.equal(NEW_DAYS, 20);
  assert.equal(isNew("auto", created, t0 + 1), true);
  assert.equal(isNew("auto", created, t0 + 19 * DAY + 23 * 3600_000), true, "still new on day 20");
  assert.equal(isNew("auto", created, t0 + 20 * DAY), false, "ends exactly after 20 days");
  assert.equal(isNew("auto", created, t0 + 60 * DAY), false);
  assert.equal(isNew("on", created, t0 + 365 * DAY), true, "always on wins");
  assert.equal(isNew("off", created, t0 + 1), false, "off wins, even for a brand-new item");
  assert.equal(newUntil(created).toISOString(), "2026-12-21T10:00:00.000Z");
  assert.equal(isNew("auto", "not a date", t0), false);
});

// ----------------------------------------------------------- directions
test("Get directions: Google Maps and Waze https links only", () => {
  for (const ok of [
    "https://maps.app.goo.gl/AbC123xyz",
    "https://goo.gl/maps/AbC123",
    "https://www.google.com/maps/place/Beirut",
    "https://google.com/maps?q=33.89,35.50",
    "https://www.google.com.lb/maps/@33.8,35.5,15z",
    "https://maps.google.com/?q=Hamra",
    "https://waze.com/ul?ll=33.89,35.50&navigate=yes",
    "https://www.waze.com/ul/hsv9",
    "https://www.waze.com/live-map/directions?to=ll.33.8,35.5",
    "https://www.waze.com/en/live-map/directions",
    "https://ul.waze.com/ul?place=abc",
  ]) assert.equal(isDirectionsLink(ok), true, ok);
  for (const bad of [
    "http://maps.google.com/?q=Hamra",
    "https://maps.apple.com/?q=Beirut",
    "javascript:alert(1)",
    "https://google.com.evil.com/maps",
    "https://maps.google.com.evil.com/x",
    "https://evil.com/maps.app.goo.gl/",
    "https://www.google.com/search?q=maps",
    "https://waze.com.evil.com/ul",
    "https://maps.app.goo.gl/ab c",
    "",
    null,
  ]) assert.equal(isDirectionsLink(bad), false, String(bad));
});

// ---------------------------------------------------------------- hours
/** A moment at a Beirut wall-clock time (Dec 2026 = UTC+2, no summer time). */
const beirut = (iso: string) => Date.parse(`${iso}+02:00`);
const week: Hours = {
  mon: { open: true, from: "09:00", to: "18:00" },
  fri: { open: true, from: "18:00", to: "02:00" }, // past midnight
  sun: { open: false },
};

test("hours: the Lebanon clock is used, not the server's", () => {
  assert.deepEqual(beirutClock(beirut("2026-12-07T12:30:00")), { day: "mon", minutes: 750 });
  assert.deepEqual(beirutClock(Date.parse("2026-12-06T22:30:00Z")), { day: "mon", minutes: 30 }, "Sunday 22:30 UTC = Monday 00:30 in Beirut");
  // Summer time (UTC+3)
  assert.deepEqual(beirutClock(Date.parse("2026-07-06T06:00:00Z")), { day: "mon", minutes: 540 });
});

test("hours: open now / closed, closed days, unknown days, late shifts past midnight", () => {
  assert.equal(isOpenNow(week, beirut("2026-12-07T12:00:00")), true, "Monday noon");
  assert.equal(isOpenNow(week, beirut("2026-12-07T08:59:00")), false, "Monday before opening");
  assert.equal(isOpenNow(week, beirut("2026-12-07T18:00:00")), false, "closes AT 18:00");
  assert.equal(isOpenNow(week, beirut("2026-12-13T12:00:00")), false, "Sunday = closed");
  assert.equal(isOpenNow(week, beirut("2026-12-08T12:00:00")), null, "Tuesday not given = we can't tell");
  assert.equal(isOpenNow(week, beirut("2026-12-11T23:30:00")), true, "Friday late");
  assert.equal(isOpenNow(week, beirut("2026-12-12T01:30:00")), true, "Saturday 01:30 = still Friday's shift");
  assert.equal(isOpenNow(week, beirut("2026-12-12T02:00:00")), null, "after the shift, Saturday not given");
  assert.equal(isOpenNow(null, Date.now()), null);
});

test("hours: form checks and reading saved data", () => {
  assert.deepEqual(hoursProblems({ mon: { open: true, from: "09:00", to: "09:00" }, tue: { open: true, from: "", to: "18:00" }, wed: { open: false } }), { mon: "same", tue: "time" });
  assert.deepEqual(parseHours({ mon: { open: true, from: "25:00", to: "18:00" }, sun: { open: false }, xyz: 1 }), { sun: { open: false } });
  assert.equal(parseHours({}), null);
  assert.equal(parseHours("nope"), null);
});

// -------------------------------------------------------------- filters
const prod = (over: Partial<StoreProduct>): StoreProduct => ({
  id: Math.random().toString(16).slice(2), name: "x", description: null, price: 20, salePrice: null, saleEndsAt: null,
  photos: [], photoFocus: [], code: null, brand: null, weight: null, expiryDate: null, stock: null, sizeGuide: null,
  optionTypes: [], variants: [], collection: null, categories: [], createdAt: "2026-01-01T00:00:00Z",
  newMode: "auto", isNew: false, translations: null, details: [], inTheBox: [], badge: null,
  related: { mode: "none", ids: [] }, video: null, kind: "item", sortOrder: 0, leaveOut: [], kitchenNoteOn: false,
  dishBadges: [], spicy: 0, calories: null, serves: null, soldOutUntil: null, avail: null, goesWith: [], orderTypes: ["delivery", "pickup", "dine_in"], tvaExempt: false, ...over,
});
const sized = (values: string[]) => [{ id: "t", name: "Size", position: 1 as const, values: values.map((v, i) => ({ id: `v${i}`, value: v, swatch: null, photoIndex: null })) }];

test("shop types: same 15 ids as the database (latest list), each with default filters", () => {
  const sql = readFileSync("supabase/migrations/20261206100000_restaurant_core.sql", "utf8");
  const dbList = /check \(shop_type in \(([^)]*)\)\)/.exec(sql)![1].match(/'([a-z_]+)'/g)!.map((x) => x.replace(/'/g, ""));
  assert.deepEqual([...dbList].sort(), [...SHOP_TYPE_IDS].sort());
  assert.equal(SHOP_TYPE_IDS.length, 15);
  for (const id of SHOP_TYPE_IDS) assert.ok(SHOP_TYPES[id].filters.length > 0 && SHOP_TYPES[id].label, id);
});

test("default filters: the type's preset + the shop's own option types, no duplicates", () => {
  assert.deepEqual(defaultFilters("other", ["Size", "Color"]), [{ kind: "category" }, { kind: "collection" }, { kind: "option", name: "Size" }, { kind: "option", name: "Color" }]);
  const beauty = defaultFilters("beauty", ["shade", "Volume"]);
  assert.equal(beauty.filter((f) => f.kind === "option" && f.name.toLowerCase() === "shade").length, 1, "Shade not twice");
  assert.ok(beauty.some((f) => f.kind === "option" && f.name === "Volume"));
  assert.ok(defaultFilters("other", Array.from({ length: 40 }, (_, i) => `Opt ${i}`)).length <= 20);
});

test("filters: saved data is cleaned; only filters with data show; items are filtered", () => {
  assert.deepEqual(parseFilters([{ kind: "category" }, { kind: "category" }, { kind: "option" }, { kind: "nope" }, { kind: "option", name: " Size " }, { kind: "option", name: "size" }]),
    [{ kind: "category" }, { kind: "option", name: "Size" }]);
  const items = [
    prod({ categories: ["Boys"], collection: "Summer", brand: "Kefa", optionTypes: sized(["S", "M"]), price: 8 }),
    prod({ categories: ["Girls"], optionTypes: sized(["L"]), price: 30, salePrice: 25, stock: 0 }),
  ];
  assert.deepEqual(filterChoices({ kind: "category" }, items), ["Boys", "Girls"]);
  assert.deepEqual(filterChoices({ kind: "option", name: "size" }, items), ["S", "M", "L"]);
  assert.deepEqual(filterChoices({ kind: "option", name: "Flavor" }, items), [], "no data → hidden");
  assert.deepEqual(filterChoices({ kind: "price" }, items), ["0-10", "25-50"]);
  assert.deepEqual(filterChoices({ kind: "on_sale" }, items), ["yes"]);
  assert.deepEqual(filterChoices({ kind: "in_stock" }, items), ["yes"]);
  const fs = [{ kind: "option" as const, name: "Size" }, { kind: "price" as const }, { kind: "in_stock" as const }];
  assert.equal(passes(items[0], fs, { [filterKey(fs[0])]: "M" }), true);
  assert.equal(passes(items[1], fs, { [filterKey(fs[0])]: "M" }), false);
  assert.equal(passes(items[1], fs, { price: "25-50" }), true);
  assert.equal(passes(items[1], fs, { in_stock: "yes" }), false, "sold out hidden by In stock only");
  assert.ok(possibleFilters(items).some((f) => f.kind === "option" && f.name === "Size"));
});

// -------------------------------------------------- layout + completeness
test("trust badges: never a row of 2 + 1 alone", () => {
  for (let n = 1; n <= 8; n++) {
    const cols = badgeColumns(n, false);
    const last = n % cols;
    assert.ok(!(cols === 2 && last === 1) || n === 1, `${n} badges → ${cols} columns leaves 1 alone`);
    assert.ok(cols <= 3);
  }
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => badgeColumns(n, false)), [1, 2, 3, 2, 3, 3]);
  assert.deepEqual([1, 3, 6, 8].map((n) => badgeColumns(n, true)), [1, 3, 6, 6]);
});

test("hero: white text stays readable (4.5:1) even on a pure white photo", () => {
  assert.ok(heroTextContrast() >= 4.5, `contrast ${heroTextContrast().toFixed(2)}`);
});

test("the footer is always the last section", () => {
  let n = 0;
  const r = () => `aa${(n++).toString(16).padStart(6, "0")}`;
  const list = [newSection("footer_links", r), newSection("about", r), newSection("contact", r)] as AnySection[];
  assert.deepEqual(pinFooter(list).map((s) => s.type), ["about", "contact", "footer_links"]);
  // (+ the always-present Welcome text and All items, before the footer pieces)
  assert.deepEqual(readSections(list, []).map((s) => s.type), ["welcome", "all_items", "about", "contact", "footer_links"]);
});

test("automatic story circles + New items rows follow the shop's items", () => {
  const ctx = (isNewFlag: boolean, onSale: boolean): StatusContext => ({
    products: [{ id: "p", salePrice: onSale ? 5 : null, saleEndsAt: null, collection: null, isNew: isNewFlag, onSale }],
    reviewIds: new Set(), swatchOptions: [], hasAbout: false, hasContact: false, deliversEverywhere: false, giftWrapOn: false, hasWelcome: false, now: 0,
  });
  const hl = (c: Partial<AnySection["content"]>) => ({ id: "h", type: "highlights", visible: true, content: { ...emptyContent("highlights"), ...c } }) as AnySection;
  assert.equal(sectionNeed(hl({}), ctx(true, false)), null, "New in circle shows");
  assert.equal(sectionNeed(hl({}), ctx(false, true)), null, "Sale circle shows");
  assert.equal(sectionNeed(hl({}), ctx(false, false)), "photo", "nothing new or on sale → needs owner circles");
  assert.equal(sectionNeed(hl({ auto_new: false, auto_sale: false }), ctx(true, true)), "photo", "both turned off");
  const row = { id: "r", type: "product_row", visible: true, content: emptyContent("product_row") } as AnySection;
  assert.equal(sectionNeed(row, ctx(false, false)), "newItems");
  assert.equal(sectionNeed(row, ctx(true, false)), null);
  assert.equal((emptyContent("product_row") as { autoplay: boolean }).autoplay, true, "auto-scroll on by default");
});

test("long owner text can never widen the page", () => {
  const css = readFileSync("app/globals.css", "utf8");
  assert.match(css, /\.sf-root\s*\{\s*overflow-wrap:\s*anywhere;/);
  const layout = readFileSync("app/[slug]/layout.tsx", "utf8");
  assert.match(layout, /sf-root[^"`]*overflow-x-clip/);
});

test("About and Contact are footer-only: never in the page body, always just above the footer", () => {
  let n = 0;
  const r = () => `bb${(n++).toString(16).padStart(6, "0")}`;
  const list = [newSection("about", r), newSection("hero", r), newSection("footer_links", r), newSection("contact", r), newSection("steps", r)] as AnySection[];
  assert.deepEqual(pinFooter(list).map((s) => s.type), ["hero", "steps", "about", "contact", "footer_links"]);
  assert.deepEqual(["about", "contact", "footer_links", "hero"].map((t) => isFooterOnly(t as AnySection["type"])), [true, true, true, false]);
  const page = readFileSync("app/[slug]/page.tsx", "utf8");
  assert.ok(page.includes("!isFooterOnly(s.type)"), "the shop page skips footer-only sections");
});
