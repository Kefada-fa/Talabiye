/**
 * Colour palettes: every text pair must be readable (4.5:1, WCAG AA).
 * Run: npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastRatio, MIN_CONTRAST } from "../lib/settings/contrast";
import { contrastProblems, readableShade, resolveTokens, textOn, TEXT_PAIRS, type ResolvedPalette } from "../lib/storefront/palette";
import { THEME_LIST } from "../lib/storefront/themes";
import { customAdvice, parseThemeSettings, resolveShopPalette } from "../lib/storefront/theme-settings";

const HEX = /^#[0-9A-F]{6}$/i;

test("every theme has 4–5 palettes with unique ids, the first one is the default", () => {
  for (const theme of THEME_LIST) {
    assert.ok(theme.palettes.length >= 4 && theme.palettes.length <= 5, `${theme.id}: ${theme.palettes.length} palettes`);
    const ids = theme.palettes.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, `${theme.id}: duplicate palette id`);
    for (const id of ids) assert.match(id, /^[a-z0-9-]{1,30}$/);
  }
});

test("Pulse has light AND dark palettes", () => {
  const pulse = THEME_LIST.find((t) => t.id === "pulse")!;
  assert.ok(pulse.palettes.some((p) => p.mode === "light"), "no light Pulse palette");
  assert.ok(pulse.palettes.some((p) => p.mode === "dark"), "no dark Pulse palette");
});

test("the approved mockup colours are the default palettes", () => {
  const first = Object.fromEntries(THEME_LIST.map((t) => [t.id, t.palettes[0].tokens]));
  assert.deepEqual([first.atelier.bg, first.atelier.text, first.atelier.accent], ["#F7F3EE", "#1B1A17", "#B4532A"]);
  assert.deepEqual([first.glow.bg, first.glow.text, first.glow.accent], ["#FBF6F8", "#2A1E2C", "#B03A6E"]);
  assert.deepEqual([first.pulse.bg, first.pulse.accent, first.pulse.accent2], ["#0B0D12", "#C6FF3D", "#3DE0FF"]);
  // D3 (restaurant design): tomato #C4321E with white text, saffron second colour.
  assert.deepEqual([first.menu.bg, first.menu.accent, first.menu.onAccent, first.menu.text, first.menu.accent2], ["#FFF8EF", "#C4321E", "#FFFFFF", "#1E140D", "#F5B83D"]);
  assert.deepEqual([first.bloom.bg, first.bloom.text, first.bloom.accent, first.bloom.accent2], ["#FFF5E6", "#2B2340", "#FF7A59", "#3FA37C"]);
});

test("EVERY preset passes 4.5:1 on every text pair, as written (no automatic repair)", () => {
  for (const theme of THEME_LIST) {
    for (const p of theme.palettes) {
      for (const v of Object.values(p.tokens)) assert.match(v, HEX, `${theme.id}/${p.id}: ${v}`);
      // The preset's own values, plus the worked-out "accent as text" shades.
      const resolved = resolveTokens(p.tokens);
      const asWritten: ResolvedPalette = { ...p.tokens, accentText: resolved.accentText, accent2Text: resolved.accent2Text, onPositive: resolved.onPositive };
      const problems = contrastProblems(asWritten);
      assert.deepEqual(problems, [], `${theme.id}/${p.id}: ${problems.map((x) => `${x.pair} ${x.ratio.toFixed(2)}`).join(", ")}`);
    }
  }
});

test("readableShade always reaches 4.5:1 and keeps readable colours unchanged", () => {
  assert.equal(readableShade("#1B1A17", ["#F7F3EE", "#FFFFFF"]), "#1B1A17");
  for (const c of ["#FF7A59", "#FFFF00", "#C6FF3D", "#777777", "#3D8BFF", "#E8442E"]) {
    for (const backs of [["#FFFFFF", "#FFF5E6"], ["#0B0D12", "#151922"], ["#808080"]]) {
      const shade = readableShade(c, backs);
      for (const b of backs) assert.ok((contrastRatio(shade, b) ?? 0) >= MIN_CONTRAST, `${c} → ${shade} on ${b}`);
    }
  }
});

test("textOn picks a readable text colour for ANY background", () => {
  for (let i = 0; i < 2000; i++) {
    const bg = `#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}`;
    assert.ok((contrastRatio(textOn(bg), bg) ?? 0) >= MIN_CONTRAST, bg);
  }
});

test("custom colours: never publishes unreadable text, whatever the owner picks", () => {
  const picks = ["#FFFF00", "#FFFFFF", "#000000", "#FF7A59", "#C6FF3D", "#777777", "#123456", "#F0F0F0"];
  for (const theme of THEME_LIST) {
    for (const mode of ["light", "dark"] as const) {
      for (const main of picks) {
        for (const accent of picks) {
          const { palette } = resolveShopPalette(theme.id, { palette: "custom", custom: { mode, main, accent } });
          assert.deepEqual(contrastProblems(palette), [], `${theme.id} ${mode} ${main}/${accent}`);
        }
      }
    }
  }
});

test("custom advice suggests the nearest readable shade only when needed", () => {
  const ok = customAdvice("atelier", { mode: "light", main: "#B4532A", accent: "#5E6B4E" });
  assert.equal(ok.mainAsText, null);
  const yellow = customAdvice("atelier", { mode: "light", main: "#FFD400", accent: null });
  assert.ok(yellow.mainAsText && yellow.mainAsText !== "#FFD400");
  assert.ok((contrastRatio(yellow.mainAsText!, "#F7F3EE") ?? 0) >= MIN_CONTRAST);
});

test("theme settings: unknown palette → the theme's first; bad data is ignored", () => {
  assert.equal(resolveShopPalette("glow", parseThemeSettings({ palette: "neon-night" })).id, "rose");
  assert.equal(resolveShopPalette("pulse", parseThemeSettings({})).id, "neon-night");
  assert.equal(resolveShopPalette("pulse", parseThemeSettings({ palette: "arctic" })).id, "arctic");
  const bad = parseThemeSettings({ palette: "custom", custom: { mode: "x", main: "red", accent: "#12345" } });
  assert.deepEqual(bad.custom, { mode: "light", main: null, accent: null });
  // Custom without colours = the theme's own accents.
  const p = resolveShopPalette("bloom", bad);
  assert.equal(p.id, "custom");
  assert.equal(p.palette.accent, "#FF7A59");
});

test("all the text pairs are covered", () => {
  assert.equal(TEXT_PAIRS.length, 11);
});
