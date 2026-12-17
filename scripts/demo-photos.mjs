// =====================================================================
// npm run demo:photos — drawn placeholder photos for the 5 DEMO shops.
//
//   • ONLY these shops: kefada-demo, glow-demo, pulse-demo, menu-demo,
//     bloom-demo. Any other address is refused (your real shops are never
//     touched). Optional: name some of them, e.g. `npm run demo:photos glow-demo`.
//   • Fills only what is MISSING: items without a photo, page-section
//     pictures (hero, tiles, lookbook, promo…), the About photo and the
//     shop logo (initials in a circle: shop header, invoices).
//     Safe to run again.
//   • Reads NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY from .env.local.
//     The key is never printed or logged. This file is a tool you run on
//     your computer — the app never imports it.
//
// Run it after supabase/seed.sql.
// =====================================================================
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const DEMO_SLUGS = ["kefada-demo", "glow-demo", "pulse-demo", "menu-demo", "bloom-demo"];

// Colours for the drawings (background, second colour, text), per shop.
const LOOKS = {
  "kefada-demo": ["#F7F3EE", "#B4532A", "#1B1A17"],
  "glow-demo": ["#FBE3EC", "#B03A6E", "#2A1E2C"],
  "pulse-demo": ["#151922", "#C6FF3D", "#F2F5F7"],
  "menu-demo": ["#FFF1DE", "#E8442E", "#1E140D"],
  "bloom-demo": ["#FFF5E6", "#FF7A59", "#2B2340"],
};

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

// ---------- which shops ----------
const asked = process.argv.slice(2);
const bad = asked.filter((s) => !DEMO_SLUGS.includes(s));
if (bad.length) fail(`Refused: ${bad.join(", ")} — this tool only works on the demo shops (${DEMO_SLUGS.join(", ")}).`);
const slugs = asked.length ? asked : DEMO_SLUGS;

// ---------- settings from .env.local (never printed) ----------
function readEnv() {
  let text;
  try {
    text = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  } catch {
    fail("No .env.local file found in the project folder.");
  }
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}
const env = readEnv();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
  fail("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must both be set in .env.local.");
}
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

let sharp;
try {
  sharp = (await import("sharp")).default;
} catch {
  fail("The image tool 'sharp' is missing. Run: npm install");
}

// ---------- drawing ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Splits a label into at most 3 short lines. */
function lines(text, max = 14) {
  const out = [];
  let cur = "";
  for (const w of String(text).split(/\s+/)) {
    if ((cur + " " + w).trim().length > max && cur) {
      out.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
  }
  if (cur) out.push(cur);
  return out.slice(0, 3);
}

let seed = 0;
/** bare = no words on the picture (banners: the shop writes its own text over it). */
async function draw(label, look, w, h, bare = false) {
  const [bg, accent, ink] = look;
  seed += 1;
  const cx = (0.3 + ((seed * 37) % 40) / 100) * w;
  const cy = (0.25 + ((seed * 53) % 30) / 100) * h;
  const r = Math.min(w, h) * 0.32;
  const size = Math.round(w / 11);
  const rows = bare ? [] : lines(label);
  const text = rows
    .map((t, i) => `<text x="50%" y="${Math.round(h * 0.72 + (i - (rows.length - 1) / 2) * size * 1.15)}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${size}" font-weight="700" fill="${ink}">${esc(t)}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${accent}" stop-opacity="0.35"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${accent}" fill-opacity="0.55"/>
    <rect x="${w * 0.12}" y="${h * 0.12}" width="${w * 0.3}" height="${w * 0.3}" rx="${w * 0.06}" fill="${ink}" fill-opacity="0.08" transform="rotate(12 ${w * 0.27} ${h * 0.27})"/>
    ${text}
    ${bare ? "" : `<text x="50%" y="${h - Math.round(size * 0.8)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${Math.round(size * 0.4)}" letter-spacing="6" fill="${ink}" fill-opacity="0.55">DEMO PHOTO</text>`}
  </svg>`;
  return sharp(Buffer.from(svg)).webp({ quality: 78 }).toBuffer();
}

async function upload(bucket, path, buf) {
  if (buf.length > 300 * 1024) throw new Error(`picture too big (${Math.round(buf.length / 1024)} KB)`);
  const { error } = await db.storage.from(bucket).upload(path, buf, { contentType: "image/webp", upsert: false });
  if (error) throw new Error(`upload failed: ${error.message}`);
}

// ---------- page sections: every missing picture ----------
const PHOTO_SLOTS = {
  // Banners: no words baked in (the headline is drawn over the photo). Older
  // saved banners keep "photo"; slideshows use "slides".
  hero: (c) => [[c, "photo", "", 1200, 1500, true]],
  category_tiles: (c) => (c.tiles ?? []).map((t) => [t, "photo", t.label?.en ?? "Shop", 900, 1125]),
  lookbook: (c) => (c.items ?? []).map((t) => [t, "photo", t.title?.en ?? "Look", 900, 1200]),
  promo_banner: (c) => [[c, "photo", c.text?.en ?? "Offer", 1400, 800]],
  highlights: (c) => (c.items ?? []).map((t) => [t, "photo", t.title?.en ?? "", 600, 600]),
};

async function fillSections(shop, look) {
  if (!Array.isArray(shop.sections)) return 0;
  const sections = structuredClone(shop.sections);
  const uploaded = [];
  let n = 0;
  for (const s of sections) {
    const slots = PHOTO_SLOTS[s.type]?.(s.content ?? {}) ?? [];
    for (const [obj, key, label, w, h, bare] of slots) {
      if (obj[key]) continue;
      const path = `${shop.id}/section-${randomUUID()}.webp`;
      await upload("shop-assets", path, await draw(label, look, w, h, bare));
      uploaded.push(path);
      obj[key] = path;
      n += 1;
    }
  }
  if (n) {
    const { error } = await db.from("shops").update({ sections }).eq("id", shop.id).in("slug", DEMO_SLUGS);
    if (error) {
      await db.storage.from("shop-assets").remove(uploaded); // don't leave unused pictures behind
      throw new Error(`saving sections failed: ${error.message}`);
    }
  }
  return n;
}

// ---------- items without a photo ----------
async function fillItems(shop, look) {
  const { data: items, error } = await db.from("products").select("id, name, product_photos(id)").eq("shop_id", shop.id);
  if (error) throw new Error(`reading items failed: ${error.message}`);
  let n = 0;
  for (const p of items) {
    if (p.product_photos?.length) continue;
    const path = `${shop.id}/${p.id}/${randomUUID()}.webp`;
    await upload("product-photos", path, await draw(p.name, look, 1080, 1350));
    const { error: e2 } = await db.from("product_photos").insert({ shop_id: shop.id, product_id: p.id, storage_path: path, position: 0 });
    if (e2) {
      await db.storage.from("product-photos").remove([path]);
      throw new Error(`saving the photo of "${p.name}" failed: ${e2.message}`);
    }
    n += 1;
  }
  return n;
}

// ---------- category cover photos (Menu cards), only missing ones ----------
async function fillCategories(shop, look) {
  const { data: labels, error } = await db.from("shop_catalog_labels").select("id, name, photo_path").eq("shop_id", shop.id).eq("kind", "category");
  if (error) {
    // Before migration 20261209100000 there is no photo column: skip quietly.
    if (/photo_path/.test(error.message)) return 0;
    throw new Error(`reading categories failed: ${error.message}`);
  }
  let n = 0;
  for (const l of labels) {
    if (l.photo_path) continue;
    const path = `${shop.id}/category-${randomUUID()}.webp`;
    await upload("shop-assets", path, await draw(l.name, look, 512, 512, true));
    const { error: e2 } = await db.from("shop_catalog_labels").update({ photo_path: path }).eq("id", l.id).eq("shop_id", shop.id);
    if (e2) {
      await db.storage.from("shop-assets").remove([path]);
      throw new Error(`saving the photo of category "${l.name}" failed: ${e2.message}`);
    }
    n += 1;
  }
  return n;
}

/** The shop's logo: its initials in a circle (512 px, like Settings → Shop info's logo). */
async function drawLogo(name, look) {
  const [bg, accent, ink] = look;
  const initials = name.replace(/\bdemo\b/i, "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "S";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="${bg}"/>
    <circle cx="256" cy="256" r="236" fill="${accent}"/>
    <circle cx="256" cy="256" r="206" fill="none" stroke="${bg}" stroke-width="6" stroke-opacity="0.7"/>
    <text x="50%" y="56%" text-anchor="middle" dominant-baseline="middle" font-family="Georgia, 'Times New Roman', serif" font-size="190" font-weight="700" fill="${bg}">${esc(initials)}</text>
  </svg>`;
  void ink;
  return sharp(Buffer.from(svg)).webp({ quality: 85 }).toBuffer();
}

async function fillLogo(shop, look) {
  if (shop.logo_path) return 0;
  const path = `${shop.id}/logo-${randomUUID()}.webp`;
  await upload("shop-assets", path, await drawLogo(shop.name, look));
  const { error } = await db.from("shops").update({ logo_path: path }).eq("id", shop.id).in("slug", DEMO_SLUGS);
  if (error) {
    await db.storage.from("shop-assets").remove([path]);
    throw new Error(`saving the logo failed: ${error.message}`);
  }
  return 1;
}

async function fillAbout(shop, look) {
  if (shop.about_photo_path) return 0;
  const path = `${shop.id}/about-${randomUUID()}.webp`;
  await upload("shop-assets", path, await draw(shop.name, look, 1200, 900));
  const { error } = await db.from("shops").update({ about_photo_path: path }).eq("id", shop.id).in("slug", DEMO_SLUGS);
  if (error) {
    await db.storage.from("shop-assets").remove([path]);
    throw new Error(`saving the About photo failed: ${error.message}`);
  }
  return 1;
}

// ---------- run ----------
let problems = 0;
for (const slug of slugs) {
  const { data: shop, error } = await db.from("shops").select("id, slug, name, sections, about_photo_path, logo_path").eq("slug", slug).maybeSingle();
  if (error) fail(`Could not read the shops: ${error.message}`);
  if (!shop) {
    console.log(`- ${slug}: not found (run supabase/seed.sql first)`);
    continue;
  }
  if (!DEMO_SLUGS.includes(shop.slug)) fail("Refused: not a demo shop.");
  try {
    const look = LOOKS[slug];
    const items = await fillItems(shop, look);
    const sections = await fillSections(shop, look);
    const about = await fillAbout(shop, look);
    const cats = await fillCategories(shop, look);
    const logo = await fillLogo(shop, look);
    console.log(`✔ ${slug}: ${items} item photo(s), ${sections} section picture(s), ${about} About photo, ${cats} category photo(s), ${logo} logo`);
  } catch (e) {
    problems += 1;
    console.log(`✖ ${slug}: ${e.message}`);
  }
}
console.log(problems ? "\nSome shops had problems (see above)." : "\nDone. Open the demo shops to see them.");
process.exit(problems ? 1 : 0);
