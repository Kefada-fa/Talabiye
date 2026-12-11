/**
 * Shop page sections: shape, limits, safety (plain text, safe links, own
 * photos), defaults and "Reset to theme default". Run: npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickShopLanguage, showLanguageSwitcher } from "../lib/storefront/shop-language";
import {
  checkSection,
  checkSections,
  defaultSections,
  emptyContent,
  newSection,
  normalizeContent,
  productIdsUsed,
  readSections,
  resetSections,
  SECTION_TYPES,
  type AnySection,
} from "../lib/storefront/section-types";
import { THEME_LIST, themeShows } from "../lib/storefront/themes";
import { validateTheme } from "../lib/settings/theme";

const SHOP = "11111111-1111-4111-8111-111111111111";
const PRODUCT = "22222222-2222-4222-8222-222222222222";
let n = 0;
const rnd = () => `abcdef${(n++).toString(16).padStart(2, "0")}-0000`;

test("every theme's default page uses known types it shows, and new shops start on Atelier", () => {
  for (const theme of THEME_LIST) {
    for (const type of theme.defaultSections) {
      assert.ok(SECTION_TYPES.includes(type), `${theme.id}: ${type}`);
      assert.ok(themeShows(theme.id, type), `${theme.id} default uses an unused type: ${type}`);
    }
    assert.ok(theme.fonts.heading.family && theme.fonts.body.family);
    assert.equal(theme.fonts.arabic, null, "Arabic font slot exists (filled in the translation step)");
    assert.ok(theme.bestFor.length > 10 && theme.tags.length > 0);
  }
  assert.equal(THEME_LIST[0].id, "atelier");
  const list = readSections(null, THEME_LIST[0].defaultSections);
  assert.deepEqual(list.map((s) => s.type), THEME_LIST[0].defaultSections);
});

test("default and new sections have valid ids, and empty content passes the checks", () => {
  const all = [...defaultSections(SECTION_TYPES), ...SECTION_TYPES.map((t) => newSection(t, rnd) as AnySection)];
  for (const s of all) assert.match(s.id, /^[a-z0-9-]{1,40}$/);
  assert.deepEqual(checkSections(all.slice(0, 30)), []);
});

test("texts are stored per language ({en, ar, fr}) and unknown keys are dropped", () => {
  const c = normalizeContent("hero", {
    headline: { en: " Summer sale ", ar: "تخفيضات", xx: "no" },
    label: "plain string is not allowed",
    evil: "<script>",
    target: { to: "link", link: "/sale", extra: 1 },
  });
  assert.deepEqual(c.headline, { en: "Summer sale", ar: "تخفيضات" });
  assert.equal(c.label, null);
  assert.equal("evil" in c, false);
  assert.deepEqual(c.target, { to: "link", link: "/sale" });
});

test("HTML tags are refused, normal < texts are fine", () => {
  const bad = { ...newSection("announcement", rnd), content: { texts: [{ en: "Hi <b>there</b>" }], speed: "normal" } } as AnySection;
  assert.equal(checkSection(bad).length, 1);
  const ok = { ...bad, content: { texts: [{ en: "We <3 you · orders < $10 ship free" }], speed: "normal" } } as AnySection;
  assert.deepEqual(checkSection(ok), []);
});

test("links: only shop pages (/…) or https://", () => {
  // (a custom link; older saved "/…" shop paths still work)
  const mk = (link: string) => ({ ...newSection("footer_links", rnd), content: { links: [{ label: { en: "x" }, target: { to: "link", link } }] } }) as AnySection;
  for (const good of ["/kefada", "/kefada/p/1", "https://instagram.com/kefada"]) assert.deepEqual(checkSection(mk(good)), [], good);
  for (const bad of ["javascript:alert(1)", "//evil.com", "http://evil.com", "data:text/html,x", "mailto:a@b.c"]) {
    assert.equal(checkSection(mk(bad)).length, 1, bad);
  }
});

test("photos and videos must be the shop's own uploads", () => {
  const hero = (photo: string | null, video: string | null) =>
    ({ ...newSection("hero", rnd), content: { ...emptyContent("hero"), slides: photo ? [{ photo, photo_focus: { x: 50, y: 50, zoom: 1 }, w: null, h: null }] : [], video } }) as AnySection;
  assert.deepEqual(checkSection(hero(`${SHOP}/section-abc.webp`, `${SHOP}/hero/v1.mp4`)), []);
  assert.equal(checkSection(hero("https://evil.com/x.jpg", null)).length, 1);
  assert.equal(checkSection(hero(`${SHOP}/logo-abc.webp`, null)).length, 1);
  assert.ok(checkSection(hero(`${SHOP}/section-abc.webp`, "https://evil.com/v.mp4")).length >= 1);
  assert.equal(checkSection(hero(null, `${SHOP}/hero/v1.mp4`)).length, 1, "a video needs a photo too");
});

test("limits: lengths and counts", () => {
  const ann = { ...newSection("announcement", rnd), content: { texts: [1, 2, 3, 4, 5].map(() => ({ en: "x" })), speed: "normal" } } as AnySection;
  assert.ok(checkSection(ann).length >= 1);
  const long = { ...newSection("hero", rnd), content: { ...emptyContent("hero"), headline: { en: "x".repeat(91) } } } as AnySection;
  assert.equal(checkSection(long).length, 1);
  const row = { ...newSection("product_row", rnd), content: { ...emptyContent("product_row"), count: 1 } } as AnySection;
  assert.equal(checkSection(row).length, 1);
  const tooMany = Array.from({ length: 31 }, () => newSection("about", rnd) as AnySection);
  assert.ok(checkSections(tooMany).some((e) => e.sectionId === ""));
});

test("items must belong to the shop (checked on the server)", () => {
  const row = { ...newSection("product_row", rnd), content: { ...emptyContent("product_row"), source: "picked", product_ids: [PRODUCT] } } as AnySection;
  assert.deepEqual(productIdsUsed([row]), [PRODUCT]);
  assert.deepEqual(checkSection(row, new Set([PRODUCT])), []);
  assert.equal(checkSection(row, new Set()).length, 1);
});

test("review highlight only takes review ids (no typed text); an older single review becomes a list of one", () => {
  const c = normalizeContent("review_highlight", { review_id: PRODUCT, text: "Best shop ever!!!", rating: 5 });
  assert.deepEqual(c, { title: null, review_ids: [PRODUCT], all: false });
  assert.deepEqual(normalizeContent("review_highlight", { review_ids: [PRODUCT, PRODUCT, 5], all: true, title: { en: "Love notes" } }), { title: { en: "Love notes" }, review_ids: [PRODUCT], all: true });
  assert.deepEqual(normalizeContent("review_highlight", {}), { title: null, review_ids: [], all: false });
  const long = { ...newSection("review_highlight", rnd), content: { title: { en: "x".repeat(61) }, review_ids: [], all: true } } as AnySection;
  assert.equal(checkSection(long, new Set()).length, 1);
  const many = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  assert.equal((normalizeContent("review_highlight", { review_ids: many }) as { review_ids: string[] }).review_ids.length, 30);
  const bad = { ...newSection("review_highlight", rnd), content: { review_ids: ["nope"], all: false } } as AnySection;
  assert.equal(checkSection(bad, new Set()).length, 1);
});

test("reset to theme default keeps typed content and the theme's order", () => {
  const types = THEME_LIST[0].defaultSections;
  const mine = readSections(null, types);
  const hero = mine.find((s) => s.type === "hero")!;
  (hero.content as { headline: unknown }).headline = { en: "Kept" };
  const shuffled = [...mine].reverse().map((s) => ({ ...s, visible: false }) as AnySection);
  const reset = resetSections(shuffled, types);
  assert.deepEqual(reset.map((s) => s.type), types);
  assert.ok(reset.every((s) => s.visible));
  assert.deepEqual((reset.find((s) => s.type === "hero")!.content as { headline: unknown }).headline, { en: "Kept" });
});

test("broken saved data is skipped, never crashes", () => {
  const list = readSections([{ id: "ok-1", type: "about", visible: true, content: {} }, { id: "Bad Id", type: "about" }, { id: "x", type: "nope" }, null, "str"], []);
  // (+ the always-present Welcome text and All items)
  assert.deepEqual(list.map((s) => s.id), ["d-welcome", "d-all-items", "ok-1"]);
});

test("theme form: palette must belong to the theme; the custom palette is kept", () => {
  assert.deepEqual(validateTheme({ theme: "glow", palette: "rose", customMode: "light", customMain: "", customAccent: "" }).errors, {});
  assert.ok(validateTheme({ theme: "glow", palette: "neon-night", customMode: "light", customMain: "", customAccent: "" }).errors.palette);
  assert.ok(validateTheme({ theme: "nope", palette: "rose", customMode: "light", customMain: "", customAccent: "" }).errors.theme);
  assert.ok(validateTheme({ theme: "pulse", palette: "custom", customMode: "dark", customMain: "red", customAccent: "" }).errors.customMain);
  const kept = validateTheme({ theme: "pulse", palette: "arctic", customMode: "dark", customMain: "#123456", customAccent: "" }).value;
  assert.deepEqual(kept.theme_settings, { palette: "arctic", custom: { mode: "dark", main: "#123456" } });
});

test("language switcher: hidden with one language; only offered languages", () => {
  const shop = { languages: ["en"] as ("en" | "ar" | "fr")[], defaultLanguage: "en" as const };
  assert.equal(showLanguageSwitcher(shop), false);
  assert.equal(pickShopLanguage(shop, "ar"), "en");
  const multi = { languages: ["en", "ar"] as ("en" | "ar" | "fr")[], defaultLanguage: "en" as const };
  assert.equal(showLanguageSwitcher(multi), true);
  assert.equal(pickShopLanguage(multi, "ar"), "ar");
  assert.equal(pickShopLanguage(multi, "fr"), "en");
  assert.equal(pickShopLanguage(multi, "<script>"), "en");
});
