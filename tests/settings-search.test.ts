import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { t } from "../lib/i18n";
import { DYNAMIC_FINDS, SEARCH_ENTRIES } from "../lib/settings/search-registry";
import { TEMPLATE_KEYS } from "../lib/settings/validate";
import { SETTINGS_SECTIONS } from "../lib/settings/sections";
import { entryTitle, highlight, recentResults, searchSettings, type SearchContext } from "../lib/settings/search";

/** The settings files whose kit fields must ALL carry a `find` (null = covered by its card, e.g. repeated rows). */
const FILES = [
  "components/backoffice/settings/delivery-page.tsx",
  "components/backoffice/settings/info-sections.tsx",
  "components/backoffice/settings/link-bio-section.tsx",
  "components/backoffice/settings/loyalty-game.tsx",
  "components/backoffice/settings/loyalty-page.tsx",
  "components/backoffice/settings/order-sections.tsx",
  "components/backoffice/settings/profile-section.tsx",
  "components/backoffice/settings/shop-sections.tsx",
  "components/backoffice/settings/taxes-section.tsx",
  "components/backoffice/settings/theme-section.tsx",
  "components/backoffice/restaurant/restaurant-settings.tsx",
];
// Not settings pages of their own: the page-section content editor, the link picker, the kit itself, the item page
// menu card and the add-on list editor (found through their page / card).
const src = Object.fromEntries(FILES.map((f) => [f, readFileSync(f, "utf8")]));

/** Every opening tag of a kit field in a file, as text (up to its first ">" outside braces). */
function kitTags(text: string): string[] {
  const out: string[] = [];
  const re = /<(TextField|Toggle|Choice|Field)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let depth = 0;
    let i = m.index;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0 && text[i - 1] !== "=") break;
    }
    out.push(text.slice(m.index, i + 1));
  }
  return out;
}

const literalFinds = () => FILES.flatMap((f) => [...src[f].matchAll(/\bfind="([^"]+)"/g)].map((m) => m[1]));

test("settings search: every title is a real text in en.ts", () => {
  for (const e of SEARCH_ENTRIES) {
    const title = entryTitle(e);
    assert.ok(typeof title === "string" && title.length > 0, `${e.id}: ${e.title}`);
  }
});

test("settings search: ids are unique and each points to a real section", () => {
  const ids = SEARCH_ENTRIES.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate ids");
  const sections = new Set(SETTINGS_SECTIONS.map((s) => s.slug));
  for (const e of SEARCH_ENTRIES) assert.ok(sections.has(e.section), `${e.id} → ${e.section}`);
});

test("settings search: every kit field in the settings files has a find (or find={null})", () => {
  for (const f of FILES) {
    for (const tag of kitTags(src[f])) assert.match(tag, /\bfind=/, `${f}: ${tag.slice(0, 90)}`);
  }
});

test("settings search: every find in the files has an entry, and every field entry has its find", () => {
  const ids = new Set(SEARCH_ENTRIES.map((e) => e.id));
  const finds = literalFinds();
  for (const f of finds) assert.ok(ids.has(f), `find="${f}" has no entry in search-registry.ts`);
  assert.equal(new Set(finds).size, finds.length, "a find name is used twice");
  const cards = new Set(SEARCH_ENTRIES.filter((e) => !e.card).map((e) => e.id));
  for (const e of SEARCH_ENTRIES.filter((x) => x.card)) {
    assert.ok(cards.has(e.card!), `${e.id}: card ${e.card} is not an entry`);
    if (DYNAMIC_FINDS.some((p) => e.id.startsWith(p))) continue;
    assert.ok(finds.includes(e.id), `entry ${e.id} has no find="${e.id}" in the settings files`);
  }
  // the WhatsApp templates: one entry per key + the template find in order-sections.tsx
  assert.ok(src["components/backoffice/settings/order-sections.tsx"].includes("find={`whatsapp.${key}`}"));
  for (const k of TEMPLATE_KEYS) assert.ok(ids.has(`whatsapp.${k}`), k);
});

test("settings search: every card entry is a SectionCard id in the code", () => {
  const all = readFileSync("components/backoffice/settings/kit.tsx", "utf8") + Object.values(src).join("\n") +
    ["list-sections", "page-sections", "filters-section", "link-bio-section"].map((f) => readFileSync(`components/backoffice/settings/${f}.tsx`, "utf8")).join("\n");
  for (const e of SEARCH_ENTRIES.filter((x) => !x.card)) assert.ok(all.includes(`id="${e.id}"`), `card ${e.id}`);
});

const owner: SearchContext = { role: "owner", restaurantOn: false };
const top = (q: string, ctx = owner) => searchSettings(q, ctx).map((r) => r.entry.id);

test("settings search: words, typos, Arabic, sections", () => {
  assert.equal(top("minimum order")[0], "ordering.min-order");
  assert.ok(top("delivry fee").includes("delivery"), "typo");
  assert.ok(top("توصيل").includes("delivery"), "Arabic");
  assert.ok(top("ضريبه").some((id) => id.startsWith("taxes")), "ة / ه");
  assert.ok(top("whish").includes("whish.on"));
  assert.ok(top("back in stock").includes("ordering.back-in-stock"));
  assert.deepEqual(top(""), []);
  assert.deepEqual(top("zzzzqqq"), []);
  assert.ok(searchSettings("theme", owner).some((r) => r.kind === "section" || r.entry.id === "theme"));
});

test("settings search: staff never see owner-only places; restaurant places only in Restaurant mode", () => {
  assert.ok(top("stamps").some((id) => id.startsWith("loyalty")));
  assert.ok(!top("stamps", { role: "staff", restaurantOn: false }).some((id) => id.startsWith("loyalty.") || id.startsWith("game.")));
  assert.ok(!top("kitchen").some((id) => id.startsWith("restaurant.kitchen")));
  assert.ok(top("restaurant mode").includes("restaurant.master"), "the switch that turns it on is always findable");
  assert.ok(top("kitchen", { role: "owner", restaurantOn: true }).some((id) => id.startsWith("restaurant.kitchen")));
  assert.deepEqual(recentResults(["game.min", "nope", "taxes.rate"], { role: "staff", restaurantOn: false }).map((r) => r.entry.id), ["taxes.rate"]);
  assert.ok(!top("back in stock", { role: "owner", restaurantOn: true }).includes("ordering.back-in-stock"));
});

test("settings search (S14-1): \"&\" = \"and\", punctuation ignored, in the query and the titles", () => {
  const ids = top("return and exchange policy");
  assert.ok(ids.includes("invoice.policy"), `Settings › Invoices › Return & exchange policy: ${ids.join(", ")}`);
  assert.equal(searchSettings("return and exchange policy", owner).find((r) => r.entry.id === "invoice.policy")?.where, "Invoices");
  assert.ok(top("return & exchange policy").includes("invoice.policy"));
  assert.ok(top("return/exchange - policy").includes("invoice.policy"));
  assert.ok(top("whish and deposits").includes("section:deposits"), "the page Whish & deposits");
});

test("settings search: highlight marks the matching part of the title", () => {
  assert.deepEqual(highlight("Minimum order", "order"), [{ text: "Minimum ", hit: false }, { text: "order", hit: true }]);
  assert.deepEqual(highlight("Délivery", "deli"), [{ text: "Déli", hit: true }, { text: "very", hit: false }]);
  assert.deepEqual(highlight("Taxes", "zz"), [{ text: "Taxes", hit: false }]);
  assert.equal(t.backoffice.settings.title.length > 0, true);
});
