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

// ------------------------------------------------------------ link picker (#3)
import { customLinkProblem, pickerValue, targetFromPicker } from "../lib/storefront/link-picker";
import { linkTarget, target as readTarget, SHOP_PAGES } from "../lib/storefront/section-types";
import { pageHref, targetHref } from "../lib/storefront/view";
import { pageSlice } from "../lib/storefront/paging";

test("link picker: every choice round-trips (page, collection, category, item, custom, none)", () => {
  for (const p of SHOP_PAGES) assert.deepEqual(targetFromPicker(pickerValue({ to: "page", page: p }), { to: "none" }), { to: "page", page: p });
  assert.deepEqual(targetFromPicker("collection:Summer: 2026", { to: "none" }), { to: "collection", collection: "Summer: 2026" }, "names with ':' survive");
  assert.deepEqual(targetFromPicker("category:Boys", { to: "none" }), { to: "category", category: "Boys" });
  assert.deepEqual(targetFromPicker("product", { to: "product", product_id: "abc" }), { to: "product", product_id: "abc" }, "keeps the chosen item");
  assert.deepEqual(targetFromPicker("link", { to: "none" }), { to: "link", link: "" });
  assert.deepEqual(targetFromPicker("none", { to: "page", page: "home" }), { to: "none" });
  assert.deepEqual(targetFromPicker("page:evil", { to: "none" }), { to: "none" }, "unknown page → nothing");
});

test("link picker: custom links must be https (older '/…' shop paths still accepted)", () => {
  assert.equal(customLinkProblem("https://instagram.com/x"), null);
  assert.equal(customLinkProblem("/old-path"), null);
  for (const bad of ["http://x.com", "javascript:alert(1)", "//evil.com", "www.x.com"]) assert.ok(customLinkProblem(bad), bad);
});

test("page links work on the shop's own address and on /<shop>", () => {
  assert.equal(pageHref("", "home"), "/");
  assert.equal(pageHref("/kefada", "home"), "/kefada");
  assert.equal(pageHref("", "items"), "/#all-items");
  assert.equal(pageHref("/kefada", "all"), "/kefada/items");
  assert.equal(pageHref("", "new"), "/?show=new#all-items");
  assert.equal(pageHref("", "sale"), "/?show=sale#all-items");
  assert.equal(pageHref("/kefada", "policy"), "/kefada/policy");
  assert.equal(targetHref("", { to: "page", page: "contact" }), "/contact");
});

test("older typed shop paths become page choices; saved choices are read safely", () => {
  assert.deepEqual(linkTarget("/about"), { to: "page", page: "about" });
  assert.deepEqual(linkTarget("/policy/"), { to: "page", page: "policy" });
  assert.deepEqual(linkTarget("/"), { to: "page", page: "home" });
  assert.deepEqual(linkTarget("https://x.com"), { to: "link", link: "https://x.com" });
  assert.deepEqual(readTarget({ to: "link", link: "/contact" }), { to: "page", page: "contact" });
  assert.deepEqual(readTarget({ to: "page", page: "nope" }), { to: "page", page: "home" });
  const footer = readSections([{ id: "f", type: "footer_links", visible: true, content: { links: [{ label: { en: "Policy" }, link: "/policy" }] } }], []);
  const f = footer.find((s) => s.type === "footer_links");
  assert.deepEqual(f?.type === "footer_links" && f.content.links[0].target, { to: "page", page: "policy" }, "old footer links still work");
});

// ------------------------------------------------------------ Load more (#8)
test("Load more: batches of 12 / 24 / 48 over the filtered list", () => {
  const list = Array.from({ length: 60 }, (_, i) => i);
  assert.deepEqual(pageSlice(list, 24, 1), { items: list.slice(0, 24), shown: 24, total: 60, more: 24 });
  assert.equal(pageSlice(list, 24, 2).shown, 48);
  assert.deepEqual({ ...pageSlice(list, 24, 3), items: [] }, { items: [], shown: 60, total: 60, more: 0 });
  assert.equal(pageSlice(list, 48, 1).more, 12, "the last batch is smaller");
  assert.equal(pageSlice([], 12, 1).more, 0);
  assert.equal(pageSlice(list, 12, 0).shown, 12, "at least one batch");
});

// ------------------------------------------------------------ photos + hero slideshow (#2, #5, #6)
import { heroSlides, nextSlide, phoneShape, HERO_SLIDE_MS } from "../lib/storefront/hero";
import { normalizeContent, readFocus, LIMITS } from "../lib/storefront/section-types";

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const slide = (photo: string | null, w: number | null = null, h: number | null = null) => ({ photo, photo_focus: { x: 50, y: 50, zoom: 1 }, w, h });

test("photo position: numbers only, kept in range (0–100 %, zoom 1–3)", () => {
  assert.deepEqual(readFocus({ x: 140, y: -5, zoom: 9 }), { x: 100, y: 0, zoom: 3 });
  assert.deepEqual(readFocus({ x: "50", y: null, zoom: "x" }), { x: 50, y: 50, zoom: 1 });
  assert.deepEqual(readFocus(undefined), { x: 50, y: 50, zoom: 1 });
});

test("hero: an older single photo becomes slide 1; at most 5 photos", () => {
  const old = normalizeContent("hero", { photo: `${SHOP_ID}/section-a.webp`, video: null });
  assert.equal(old.slides.length, 1);
  assert.equal(old.slides[0].photo, `${SHOP_ID}/section-a.webp`);
  assert.equal(old.phone_shape, "tall", "default phone shape");
  assert.equal(LIMITS.heroSlides, 5);
  const six = { ...newSection("hero", () => "abcdef20"), content: { ...normalizeContent("hero", {}), slides: Array.from({ length: 6 }, () => slide(`${SHOP_ID}/section-a.webp`)) } } as AnySection;
  assert.ok(checkSection(six).length > 0, "6 photos refused");
});

test("slideshow: video is its own slide at the chosen place (photo 1 = cover), empty slides skipped, loops", () => {
  const ps = [slide("a"), slide(null), slide("b"), slide("c")];
  const pairs = (n?: number) => heroSlides(ps, "v.mp4", n).map((x) => [x.photo, x.video]);
  assert.deepEqual(pairs(), [["a", "v.mp4"], ["a", null], ["b", null], ["c", null]], "default = first");
  assert.deepEqual(pairs(3), [["a", null], ["b", null], ["a", "v.mp4"], ["c", null]], "slide 3");
  assert.deepEqual(pairs(9), [["a", null], ["b", null], ["c", null], ["a", "v.mp4"]], "past the end = last");
  assert.deepEqual(pairs(0)[0], ["a", "v.mp4"], "below 1 = first");
  assert.deepEqual(heroSlides([], "v.mp4"), [], "no photo = no video slide");
  assert.equal(normalizeContent("hero", { video_slide: 42 }).video_slide, 6, "kept within 1–6");
  assert.deepEqual(heroSlides([slide("a")], null).map((x) => x.video), [null]);
  assert.equal(heroSlides(Array.from({ length: 7 }, (_, i) => slide(`p${i}`)), null).length, 5);
  assert.equal(nextSlide(3, 3), 0, "after the last → first");
  assert.equal(nextSlide(-1, 3), 2, "before the first → last");
  assert.equal(nextSlide(5, 0), 0);
  assert.ok(HERO_SLIDE_MS >= 4000 && HERO_SLIDE_MS <= 6000, "about 5 s");
});

test("phone shape: tall 4:5, square, or the photo's own shape (kept between 9:16 and 16:9)", () => {
  assert.equal(phoneShape("tall").className, "aspect-[4/5]");
  assert.equal(phoneShape("square").className, "aspect-square");
  assert.equal(phoneShape("whole", slide("a", 1600, 1000)).ratio, (1.6).toFixed(4));
  assert.equal(phoneShape("whole", slide("a", 100, 1000)).ratio, (9 / 16).toFixed(4), "very tall photo limited");
  const unknown = phoneShape("whole", slide("a"));
  assert.deepEqual([unknown.ratio, unknown.measure], [(0.8).toFixed(4), true], "older photo: 4:5 until the phone measures it");
  assert.equal(phoneShape("whole", slide("a", 1600, 1000)).measure, false, "size saved: no measuring");
});

test("every section photo keeps its position", () => {
  const tiles = normalizeContent("category_tiles", { tiles: [{ photo: `${SHOP_ID}/section-a.webp`, photo_focus: { x: 10, y: 20, zoom: 2 } }] });
  assert.deepEqual(tiles.tiles[0].photo_focus, { x: 10, y: 20, zoom: 2 });
  const circles = normalizeContent("highlights", { new_photo_focus: { x: 1, y: 2, zoom: 1.5 } });
  assert.deepEqual(circles.new_photo_focus, { x: 1, y: 2, zoom: 1.5 });
  assert.deepEqual(normalizeContent("promo_banner", {}).photo_focus, { x: 50, y: 50, zoom: 1 });
});

// ------------------------------------------------------------ size guide (#11)
import { cleanSizeGuide, guideFor, guideOption, guideTitle, readSizeGuide, sizeGuideProblems, type SizeGuide } from "../lib/storefront/size-guide";

test("size guide: read safely, empty rows / columns dropped when saving", () => {
  assert.equal(readSizeGuide(null), null);
  assert.equal(readSizeGuide({ kind: "photo" }), null, "a photo guide needs a photo");
  const g = readSizeGuide({ kind: "table", option: " Size ", rows: [["Size", "Chest", ""], ["S", "60", ""], ["", "", ""]], note: "" });
  assert.deepEqual(cleanSizeGuide(g), { kind: "table", option: "Size", rows: [["Size", "Chest"], ["S", "60"]], note: null });
  assert.equal(cleanSizeGuide({ kind: "table", option: null, rows: [["", ""]], note: null }), null, "nothing typed = no guide");
});

test("size guide: limits, plain text, photos only from its own folder", () => {
  const folder = "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222";
  const ok: SizeGuide = { kind: "photo", option: null, photo: `${folder}/sizeguide-abc.webp`, note: null };
  assert.deepEqual(sizeGuideProblems(ok, folder), []);
  assert.ok(sizeGuideProblems({ ...ok, photo: "99999999-9999-4999-8999-999999999999/x/sizeguide-abc.webp" }, folder).length > 0);
  assert.ok(sizeGuideProblems({ kind: "table", option: null, rows: [["<b>x</b>"]], note: null }, folder).length > 0);
  assert.ok(sizeGuideProblems({ kind: "table", option: null, rows: Array.from({ length: 13 }, () => ["x"]), note: null }, folder).length > 0);
});

test("size guide: the item's own wins, else its collection's; next to the option it names", () => {
  const own: SizeGuide = { kind: "table", option: null, rows: [["a"]], note: null };
  const col: SizeGuide = { kind: "table", option: "ring size", rows: [["b"]], note: null };
  const byCol = new Map([["rings", col]]);
  assert.equal(guideFor(own, "Rings", byCol), own);
  assert.equal(guideFor(null, "Rings", byCol), col, "collection names in any letter case");
  assert.equal(guideFor(null, null, byCol), null);
  assert.equal(guideOption(col, ["Metal", "Ring size"]), "Ring size", "the option it names (any case)");
  assert.equal(guideOption(own, ["Flavor"]), "Flavor", "else the first option");
  assert.equal(guideOption(own, []), null, "no options");
  assert.equal(guideTitle("Ring size"), "Ring size guide", "uses the option's own name");
  assert.equal(guideTitle(null), "Size guide");
});

// ------------------------------------------------------------ link in bio (#12)
import { bioButtonUsable, DEFAULT_BIO, linkBioProblems, readLinkBio } from "../lib/storefront/link-bio";

const MSG = { tooMany: "many", customLabel: "label", customTarget: "target", label: "text", link: "https" };

test("Link in bio: nothing saved = automatic buttons; unknown kinds dropped", () => {
  assert.equal(readLinkBio(null), DEFAULT_BIO);
  const bio = readLinkBio({ on: true, buttons: [{ kind: "shop" }, { kind: "evil" }, { kind: "custom", label: { en: "Eid" }, target: { to: "collection", collection: "Eid" } }] });
  assert.deepEqual(bio.buttons.map((b) => b.kind), ["shop", "custom"]);
  assert.equal(readLinkBio({ on: false, buttons: [] }).on, false);
});

test("Link in bio: buttons with nowhere to go are skipped", () => {
  const shop = { whatsappNumber: null, instagram: "x", tiktok: null, facebook: null, hasNew: false, hasSale: true };
  assert.equal(bioButtonUsable({ kind: "whatsapp", label: null }, shop), false);
  assert.equal(bioButtonUsable({ kind: "instagram", label: null }, shop), true);
  assert.equal(bioButtonUsable({ kind: "new", label: null }, shop), false);
  assert.equal(bioButtonUsable({ kind: "sale", label: null }, shop), true);
  assert.equal(bioButtonUsable({ kind: "custom", label: { en: "x" }, target: { to: "none" } }, shop), false);
});

test("Link in bio: limits, custom buttons need a text + a place, https only", () => {
  const custom = (target: object, label: object | null = { en: "Go" }) => ({ kind: "custom" as const, label, target });
  assert.deepEqual(linkBioProblems({ on: true, buttons: [custom({ to: "page", page: "sale" })] as never }, MSG), []);
  assert.deepEqual(linkBioProblems({ on: true, buttons: [custom({ to: "page", page: "sale" }, null)] as never }, MSG), ["label"]);
  assert.deepEqual(linkBioProblems({ on: true, buttons: [custom({ to: "link", link: "http://x.com" })] as never }, MSG), ["https"]);
  assert.deepEqual(linkBioProblems({ on: true, buttons: Array.from({ length: 7 }, () => custom({ to: "page", page: "home" })) as never }, MSG), ["many"]);
});

// ------------------------------------------------------------ banner video fit
import { videoFit, videoNotes, phoneRatio, VIDEO_FILL_MAX_CUT } from "../lib/storefront/hero";

test("video fit: a tall reel is never cropped to a strip; close shapes fill", () => {
  assert.equal(videoFit(1080, 1920, 1280, 640), "whole", "9:16 reel in a computer banner");
  assert.equal(videoFit(1920, 1080, 1280, 640), "fill", "16:9 in a computer banner");
  assert.equal(videoFit(1080, 1920, 400, 500), "fill", "9:16 in a Tall 4:5 phone banner (close enough)");
  assert.equal(videoFit(1920, 1080, 400, 500), "whole", "16:9 in a Tall phone banner");
  assert.equal(videoFit(1920, 1080, 400, 400), "whole", "16:9 in a Square phone banner");
  assert.equal(videoFit(1080, 1080, 1280, 640), "whole", "square video in a wide banner");
  assert.equal(videoFit(0, 0, 1280, 640), "fill", "size not known yet");
  assert.equal(videoFit(1080, 1920, 0, 0), "fill");
  assert.ok(VIDEO_FILL_MAX_CUT > 0 && VIDEO_FILL_MAX_CUT < 0.5);
});

test("video notes: tall / narrow for computers, wide for phones", () => {
  assert.deepEqual(videoNotes(1080, 1920, phoneRatio("tall")), ["tall"]);
  assert.deepEqual(videoNotes(1920, 1080, phoneRatio("tall")), ["wide"]);
  assert.deepEqual(videoNotes(1920, 1080, phoneRatio("square")), ["wide"]);
  assert.deepEqual(videoNotes(1080, 1080, phoneRatio("tall")), ["narrow"]);
  assert.deepEqual(videoNotes(1920, 1080, phoneRatio("whole", slide("a", 1600, 900))), [], "wide video, wide whole photo");
  assert.deepEqual(videoNotes(0, 0, 1), []);
});
