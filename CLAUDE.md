# Project: multi-shop ordering platform (working name in `config/brand.ts`)

A multi-shop ordering platform for Lebanese Instagram/WhatsApp sellers.

- Each shop gets a public **storefront** at `<domain>/<shopname>` (e.g. `/shopname`).
- Each shop gets a **back office** to manage its products and its
  **cash-on-delivery (COD)** orders.
- Customers are mostly on phones → **mobile-first** design.
- All prices are in **USD**.
- **Any kind of shop** (clothes, toys, supplements, electronics…) — see
  "Product-neutral rules" below.
- **Future goal: a "mall"** — a public directory where visitors browse all
  listed shops by category and open any storefront. Not built yet, but keep
  designs compatible (`shop_categories`, `shops.is_listed`, public catalog
  readable across shops). Orders stay per shop.

The product name is temporary. The current name, tagline, logo, domain and
colors live in `config/brand.ts`.

The real **Kefada** back office (kids clothing; Google Sheet + Apps Script:
Products, Costs, Invoices, InvoiceLines, InvoiceHistory, Money, Settings,
Visits) is being rebuilt here, multi-shop and for any product.

## Product-neutral rules (always, every step)

This platform is for ANY kind of product (clothes, toys, supplements,
cosmetics, food, accessories, electronics…). **Kefada is the reference for
FEATURES only, never for product rules.**

- **Options are generic.** Each product has 0, 1 or 2 option types named by
  the seller (Size, Color, Flavor, Weight, Model…) — `product_option_types`
  (position 1/2) and ordered `product_option_values`. Stock and an optional
  own price live on each value or combination (`product_variants`,
  `value1_id` / `value2_id`). Never assume "Size".
- Products with no options have one stock count (`products.stock`;
  null = not tracked / unlimited).
- **Optional product fields** — brand, expiry_date, barcode, weight (free
  text, e.g. "1 kg") — are all nullable, never required.
- **Collections and categories are shop-defined free lists**
  (`products.collection` text, `products.categories` text[] — an item can be
  in several, e.g. Boys + Girls).
- **Any text or error message uses the option's own name**, e.g.
  "Not enough stock for Flavor: Chocolate", "Please choose Color and Size".
- Prices: an option's own price wins; otherwise `sale_price` (must be > 0 and
  < price); otherwise `price`. Order lines keep `list_price` (before sale).

## Tech stack

- **Next.js** (App Router, TypeScript) — pages live in `app/`
- **Supabase** — Postgres database + authentication. Client helpers in
  `lib/supabase/`: `client.ts` (browser, "use client" code) and `server.ts`
  (server components / server actions; `await createClient()`). Settings come
  from `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- **Tailwind CSS** — styling; brand colors are available as
  `bg-brand-primary`, `text-brand-accent`, `text-brand-on-primary`, etc.

## Database

- Schema changes are SQL files in `supabase/migrations/` (named
  `YYYYMMDDHHMMSS_description.sql`). Never edit a migration that has
  already been run — add a new one instead. The user runs them in the
  Supabase SQL Editor.
- `supabase/seed.sql` creates the 5 DEMO shops (re-runnable; menu-demo also has tables T1–T8, an open bill on T5, a round waiting for an OK on T3 — it expires 15 min after seeding — and 2 delivery orders; glow-demo has 11 orders across the Live columns + one phone refused elsewhere; Step 12: both have shop-entered orders (WhatsApp / Instagram / Phone) + a counter sale, glow-demo an open EXCHANGE of Leila's delivered order, menu-demo a FREE order — made with place_order in shop mode, since the seed runs as admin, not a member; Step 14: glow-demo Customers = Lea (4 orders + a private note), Rana (email + a 2nd phone LINKED), Nour (2 records, "Maybe the same person"), Samir (refused 3× → block hint), Ziad (BLOCKED), Back in stock ON with 3 waiting for the sold-out Berry lipstick + 2 for Skin Tint Tan, which is back → the notice): `kefada-demo`
  (Atelier), `glow-demo`, `pulse-demo`, `menu-demo`, `bloom-demo` — one per
  theme, mixed items, filled sections. It deletes/changes ONLY those exact
  slugs (a fingerprint check at the end aborts if any other shop or item
  changed). Never put a real email in it. Demo photos: `npm run demo:photos`
  (`scripts/demo-photos.mjs`: hard-coded to the 5 demo slugs, refuses others,
  reads the secret key from `.env.local`, never prints it, never imported by
  the app; fills only missing item/section/About photos). Owners:
  `supabase/snippets/make_shop_owner.sql` (email typed there, list of slugs).
- RLS is on for every table, and API grants are explicit (auto-grant is off
  in the Supabase project): every new table/function needs its own GRANTs.
- **Every DELETE / UPDATE inside a function needs a WHERE** (even `where true` on a temp
  table): Supabase's pg_safeupdate refuses them otherwise ("DELETE requires a WHERE
  clause"); the local PGlite test database does NOT catch this.
- **`place_order()` is SERVER-ONLY** (service_role): the checkout server
  action calls it with the admin client, after its honeypot + 4-second
  checks. It decides prices, delivery fee (fixed or per governorate, free
  above the threshold), stock and spam limits (per shop: 25 website
  orders/hour, 3 unconfirmed per phone, 6 per phone per 24h; max pieces =
  the shop's own `shops.max_pieces`, 1–50, default 20). It also refuses
  closed shops (`accepting_orders = false` → the shop's `closed_message`)
  and carts below `min_order_amount` (subtotal, before delivery:
  "Minimum order is $15."). Stock problems come back as
  `{ok:false, stock_problems:[…]}`.
- **Never charge a price the customer didn't see:** the checkout sends each
  cart line's `expected_price` (the unit price shown in the cart). If the
  real price differs (price edited, sale started/ended, option's own price),
  place_order saves NOTHING and returns `{ok:false, error:'prices',
  price_changes:[{…, old_price, new_price, list_price}]}` (with stock
  problems too: error 'stock', both lists). Checkout lists "was $X, now $Y";
  "Update my cart" writes the new prices into the cart; the customer orders
  again.
- **Open/closed:** `shops.accepting_orders` is the OWNER's holiday switch;
  `shops.is_active` stays a PLATFORM decision (suspension) — owners can't
  change `is_active`, `is_listed`, `category_id`, `slug` or `logo_url`.
- `delivery_outcomes` is never granted to `anon`/`authenticated` (use
  `get_phone_risk()`, members of active shops only).
- **Phones: Lebanese MOBILE numbers only** (03 + 6 digits, or 70/71/76/78/79/81
  + 6 digits), stored as `+961…` by `private.normalize_lb_phone()`
  (mirrored in `lib/phone.ts`).
- **Order statuses** (Kefada invoices):
  `unconfirmed → pending → paid`, plus `cancelled` (needs a reason) and
  `refused`. Website orders start `unconfirmed` (stock held); manual
  orders (any source but website / table, Step 12) start `pending`. paid, cancelled,
  refused are final. Guard: `private.guard_order_status()`.
  Members change status ONLY via `confirm_order`, `mark_paid`,
  `cancel_order(reason)`, `mark_refused` (cancel/refused give stock back;
  history + delivery outcomes are written by triggers).
- **Step 12 must add `edit_order()`** (SECURITY DEFINER, members): editing a
  PAID invoice moves it back to `pending`. The guard only allows paid →
  pending when the function sets `set_config('app.reopen_paid_order', 'on',
  true)` inside its own transaction — never via a direct update. It must
  also recalculate totals (total = subtotal − discount + delivery_fee +
  extra_fees; checked at commit by `orders_check_total`) and write history.
- Members can't insert/update orders or order lines directly (only order
  `notes`); manual invoices and edits come as functions in Step 12.
- Order lines keep snapshots: `name`, `code`, `option_label`, `list_price`,
  `unit_price`, `photo`, and `cost` (copied from `product_costs`; filled once
  if missing, then locked).
- Invoice numbers: `orders.display_number` = `<invoice_prefix>-0001`
  (prefix in `shop_private_settings`); `order_number` is the per-shop counter.
- **Costs are OWNERS ONLY** (Step 9): `product_costs` (RLS owners) and the
  `order_items.cost` column (not granted to `authenticated` at all — use
  explicit column lists, never `select *` on order_items; owners will get
  costs via owner-only functions). Staff never see cost, profit or margin.
- Private (members only, never public): `shop_private_settings`,
  `money_entries`, `order_history`, `stock_changes`.
  Server only: `order_review_tokens`, `notification_outbox` writes.
- Reviews: `submit_review()` (server only, with the order's secret review
  token; paid orders, products in the order, one per product per order).
  The public reads only `product_reviews_public` (approved, visible, shop
  has reviews_on) — never `order_id`.
  Review page (10.4): `<shop>/review/<secret token>` (`app/[slug]/review/
  [token]`, noindex). Reads the order's items with the server-only
  `review_order(token)` (admin client, `lib/storefront/review-order.ts`:
  paid orders of active shops with reviews_on; items, never customer data or
  prices) and saves with `submit_review` (admin client, server action). The
  WhatsApp review message with the link comes in Step 11.
- `orders.confirm_token` must only ever reach the customer's own phone
  (e.g. a WhatsApp link). Never return it to the browser that placed the order.
- `supabase/tests/security_test.sql` checks the security rules (run it in the
  SQL Editor; every row must say PASS). Re-run it after every migration and
  add tests for every new table or function.
  The whole file is now too long for the SQL Editor (it gives up after ~58 s and the
  script keeps running on the server, holding tables): the user runs
  `security_test_part1/2/3.sql`, made by `node scripts/split-security-test.mjs`
  (every part keeps all helpers; only the test rows are shared out). ALWAYS re-run the
  split after editing security_test.sql, and check each part passes locally.

## Storefront

**Step 10 = 4 parts: 10.1 data + forms + checkout options (done), 10.2 themes +
palettes + Shop page editor (done), 10.3 the shop page itself (done), 10.4 subdomains +
extras + demo shops (done).** ("10b" is the later Restaurant mode.)

- **Languages (en main; ar/fr later):** older text columns (shop name, item
  name, description, policy…) hold the shop's DEFAULT language; each table's
  `translations` jsonb holds the others (`{"ar": {"name": "…"}, "fr": {…},
  "_auto": {"fr": ["name"]}}` — `_auto` = machine-translated, for a future
  auto-translate). Newer owner texts are stored as `{en, ar, fr}` objects
  (about/contact, details rows, In the box, badge text, gift wrap label,
  section texts). ALWAYS read owner texts with `ownerText()`
  (`lib/i18n/owner-text.ts`): falls back to the default language, never
  blank. Forms edit English only for now (`withText()` keeps the others).
  Shops: `languages` (en/ar/fr) + `default_language`; orders save
  `customer_language`. Customer-typed text is stored exactly as typed.
  Search: `matchesSearch()` / `normalizeSearch()` (`lib/i18n/search.ts`:
  Arabic letter variants, tashkeel, Latin accents, Arabic digits).
  New storefront CSS uses logical properties (ms/me/ps/pe/start/end).
- **Content safety** (TS `lib/storefront/safety.ts` = SQL helpers): links
  only internal paths ("/…", not "//") or https:// (`is_safe_link`); texts
  must not contain HTML tags (`has_html_tag`: "<script", "</div>"… —
  "<3" and "< $10" are fine); always rendered as text, never HTML.
  Section photos only from the shop's own `shop-assets/<shop>/section-…`,
  videos only `shop-media/<shop>/hero/…`; review_highlight only an APPROVED
  review of the shop. Sections are saved ONLY via `save_shop_sections()`
  (owners; `private.sections_problem` checks; max 30, known types).
- **Shop columns (10.1):** theme (atelier|glow|pulse|menu|bloom, default
  atelier), theme_settings, sections (null = theme defaults),
  whatsapp_float_on, lbp_on + lbp_rate (display only "≈ … LBP"),
  landmark_on, about_text, contact_text, gift_wrap_on/price/label,
  gift_message_on, day_choice_on + day_today_until (hour, null = never same
  day) + day_max_ahead. Settings pages "Gifts & checkout" and "Shop info".
- **Items (10.1):** details rows, in_the_box, badge (new/bestseller/custom),
  related (none/collection/picked ≤ 8, same shop only), `sale_ends_at`
  (after it the sale price stops EVERYWHERE: storefront data, cart,
  place_order's price check), video (upload in `shop-media/<shop>/items/
  <product>/…` max 30 s / 15 MB, OR an Instagram/TikTok/YouTube https link;
  `video_poster`, `video_position`), `translations`. Option values:
  `swatch` (#RRGGBB) for colour dots + the shade finder.
  `plan_limits.max_videos` (null = no limit).
- **Checkout options:** place_order's `p_extras` = {gift_wrap, gift_message,
  day, landmark, language}; each only if the shop turned it on. Gift wrap
  with a price = an `extra_fees` line (not counted in sales). Day: today
  (only before day_today_until, Beirut) … today + day_max_ahead; label
  "Delivery day" / "Pickup day". Saved on the order: gift_wrap,
  gift_message, fulfil_date, landmark, customer_language.
- **Best sellers:** `shop_best_sellers(shop, limit)` (public): item ids only,
  paid + pending of the last 90 days, never the numbers.
- **Themes (10.2): ONE config file** `lib/storefront/themes.ts`: 5 themes
  (name + "Best for" texts in en.ts, tags, fonts heading/body + an `arabic`
  slot = null until the translation step, 4–5 palettes, default sections,
  `unused` section types). Fonts: `lib/storefront/fonts.ts` (next/font,
  preload false; every option written out — no spread). New shops = Atelier,
  first palette, sections null (= theme defaults).
- **Colour TOKENS only** in theme components: `bg-sf-bg`, `bg-sf-surface`,
  `text-sf-text`, `text-sf-muted`, `bg-sf-accent` + `text-sf-on-accent`,
  `bg-sf-accent-2` + `text-sf-on-accent-2`, `text-sf-accent-text` (accent
  as readable TEXT), `border-sf-border`; fonts `font-sf-heading/body`
  (globals.css). Palette maths: `lib/storefront/palette.ts`
  (`resolveTokens` repairs any unreadable pair; `TEXT_PAIRS` = every pair
  that carries text, 4.5:1). Unit test: every preset passes AS WRITTEN.
- **shops.theme_settings** = `{palette: id|"custom", custom: {mode, main,
  accent}}` (`lib/storefront/theme-settings.ts`; DB shape check
  `private.theme_settings_ok`). ONE custom palette per shop, kept when the
  theme or preset changes. Step 8 primary/accent colours MOVED here (columns
  dropped). Custom colours that can't be read as text → the page uses the
  nearest readable shade (`customAdvice` warns + offers it).
- **Settings → Theme & colours / Page sections** (owners edit, staff view):
  actions in `app/dashboard/settings/design-actions.ts`; extra data
  (items, approved reviews, option types with swatches) from
  `lib/backoffice/design.ts`. Sections: `lib/storefront/section-types.ts`
  (16 types, content shapes, LIMITS, `checkSection`, `resetSections` keeps
  content). Texts saved as `{en, ar, fr}` (English edited now). Section
  photos `shop-assets/<shop>/section-<uuid>`, hero video
  `shop-media/<shop>/hero/<uuid>` (8 MB); unused ones are deleted on the
  next save (old page's files at once, never-saved uploads after 30 min).
  Switching theme never deletes sections: `unused` types stay saved, hidden.
- **Section completeness (ONE rule set):** `sectionNeed()` / `sectionStatus()`
  in `lib/storefront/section-status.ts` (unit tested). The editor shows it as
  a chip (Live / Hidden / Needs …); **10.3 must hide every section that is
  not "live" using the same function** (build its `StatusContext` from the
  storefront data). Editor cards: drawn mini preview `section-thumb.tsx`
  (tokens only, `rtl:-scale-x-100`), ↑ ↓ + "⋯" menu (Hide/Show, Duplicate,
  Remove), tap = edit, drag on computer.
- **"See it on my shop"** (each section's edit form, live + saved sections
  only): `/<shop>?see=<id>#sec-<id>` → `SectionHighlighter` scrolls there and
  outlines it (`sf-highlight`).
- **The shop page (10.3):** `app/[slug]/layout.tsx` = the theme frame (one
  Suspense; `getShopView()` in `lib/storefront/shop-view.ts`: theme or the
  owner's preview, palette, language + `dir`). Only the ACTIVE theme's fonts
  (`THEME_FONT_VARS`), `--sf-font-heading/body` set inline on the frame.
  Palette CSS uses `html:root` (beats the `:root` defaults in globals.css).
  Home `app/[slug]/page.tsx`: live sections (sectionStatus) → "All items"
  (`all-items.tsx`: search, own collections/categories, sort; Menu = sticky
  tabs + groups + "+" quick add). Sections: `components/storefront/
  sections.tsx` (16 renderers), looks per theme in `lib/storefront/skins.ts`,
  shared kit `components/storefront/kit.tsx` (ProductCard 4:5 + badges +
  colour dots + stars, Price + ≈ LBP, SectionTitle, WaveDivider). Helpers
  `lib/storefront/view.ts` (txt/productText/shopText = ownerText, targetHref,
  ratings, rowProducts, relatedProducts, videoEmbed, storeStatusContext).
- **Product page:** `components/storefront/product-view.tsx` (gallery: swipe,
  dots, arrows, full screen `components/photo/photo-viewer.tsx`; video slide
  at its position, preload none, muted + sound button, link embeds load on
  tap; option value photo switches the gallery; colour dots / chips, sold
  out crossed; sticky bar sets `--sf-bar` so the floating WhatsApp sits
  above it). Server part: description, details table (Pulse = specs table),
  In the box, related, reviews (`product_reviews_public`).
- **Images:** `ShopImage` (`components/storefront/shop-image.tsx`) = next/image
  for our Supabase Storage (`images.remotePatterns` from
  NEXT_PUBLIC_SUPABASE_URL), plain <img> for old external photos.
- **Motion:** every animation goes through `sf-*` classes in globals.css and
  is off for prefers-reduced-motion. Animations NEVER hide content (no
  opacity-0 start). Swipe rows: `sf-scroller -mx-4 scroll-px-4 px-4`.
- **Cart / checkout / order / review** pages use the theme tokens (10.4).
  Notices (closed, minimum order, cart changes, sale ends…) = the `sf-notice`
  class, one look per theme in globals.css (`[data-theme]` on the frame).
- **Fresh cart (10.4):** when the cart page or drawer opens,
  `refreshCartAction` → `freshenCart()` (`lib/cart/fresh.ts`, unit-tested)
  updates prices / stock / removed items and shows what changed
  (`components/storefront/fresh-cart.tsx`). place_order still checks.
- **USD / LBP display (10.4):** only for shops with `lbp_rate`. Choice =
  `sf_cur` cookie on the shop's pages (`lib/storefront/currency.ts`), USD by
  default; the frame has `data-cur`, prices render both and CSS
  (`.sf-cur-usd` / `.sf-cur-lbp`) shows one, so the switch
  (`currency-switch.tsx`: item page + footer) is instant. Always charged in USD.
- **Share previews (10.4):** item pages have Open Graph / Twitter tags
  (photo, name, price, canonical = `shopUrl`); the share button shares the
  clean item address.
- **shops.maps_url**: "Get directions" link — the app accepts ONLY Google Maps /
  Waze https links (`lib/storefront/directions.ts`); older other links stay in
  the DB but are hidden on the shop + a notice in Shop info (never cleared).
- **10.3 fix round (migration 20261202100000):**
  - Long owner text: `.sf-root { overflow-wrap: anywhere }` on the frame +
    `overflow-x-clip`; every page stays screen-wide (stress-tested).
  - Hero: text OVER the photo, white on a dark scrim (`lib/storefront/hero.ts`,
    ≥ 0.6 black under the text = 4.5:1 on a white photo, unit-tested), rounded,
    4:5 phone / max 70vh computer. Section/hero/About photos up to 1600 px
    (`prepareImage(…, "section")`), "small photo" warning under 1000 px.
  - New badge: `products.new_mode` auto (20 days after creation) / on / off
    (`lib/storefront/new-badge.ts`, worked out when drawn). "New items" rows +
    the automatic "New in" story circle use it; "Sale" circle = items on sale.
    Old badge_type 'new' → new_mode 'on'.
  - Filters: `shops.filters` (ordered; Settings → Filters), `shops.shop_type`
    (Shop info). Presets for the setup wizard: `lib/storefront/shopTypes.ts`;
    logic `lib/storefront/filters.ts` (only filters with data show).
  - Footer: `components/storefront/shop-footer.tsx`, ALWAYS last on every shop
    page; the Footer links section is pinned last (`pinFooter`) and its links
    are drawn inside the footer. About / Contact / Policy pages:
    `app/[slug]/about|contact|policy`. Contact = numbers (`shops.call_number`,
    landlines allowed), hours (`shops.hours`, `lib/storefront/hours.ts`,
    Open now in Asia/Beirut), address, directions, socials (TikTok / X usernames).
  - Cart drawer (`cart-drawer.tsx`, end side, focus trap) opened by the header
    cart button; fly-to-cart + bounce (`lib/cart/ui.ts`). Share button on item
    pages (`share-button.tsx`). Item rows that swipe = `RowCarousel` (arrows,
    slow auto-scroll, `autoplay` per row). Trust badges never "2 + 1"
    (`lib/storefront/layout-rules.ts`).
- **"Try on my shop":** `create_theme_preview()` (owners) →
  `shop_theme_previews` row (30 min; RLS: only its creator, while still an
  owner) → `<main domain>/<shop>/try/<id>` checks the row with the owner's
  session (RLS), turns it into a SIGNED token (`lib/storefront/
  preview-token.ts`: HMAC with CHECKOUT_FORM_SECRET or a key derived from
  SUPABASE_SECRET_KEY; shop + theme + colours + expiry) and hands it to the
  shop's subdomain (`/try/go?k=…`), which keeps it in the httpOnly `sf_try`
  cookie. The layout only trusts a valid token for that shop. Banner +
  "End preview" (`/try/end`).
- **Subdomains (10.4):** shops live at `<slug>.<NEXT_PUBLIC_ROOT_DOMAIN>`
  (local `kefada-demo.localhost:3000`). `proxy.ts` rewrites a subdomain
  request to `/<slug>/…` and sets the `x-sf-shop` header (incoming copies
  are stripped); old `/<slug>/…` links on the main domain redirect (307 dev,
  308 production; `/try/*` stays on the main domain for the owner login).
  Platform pages (dashboard, login…) on a subdomain go back to the main
  domain. Reserved subdomains: `RESERVED_SUBDOMAINS` in
  `lib/storefront/shop-url.ts` + `shops_slug_not_reserved_subdomains`.
  ALWAYS build shop links with `shopHref(shop.base, path)` (`base` = "" on
  the subdomain, "/slug" otherwise), owner links with `ownLinkHref`, cookie
  paths with `shopCookiePath(base)`, full addresses with `shopUrl(slug)`.
  Without NEXT_PUBLIC_ROOT_DOMAIN everything stays at `/<slug>`. localStorage
  is per address: carts saved on the old `/<slug>` address don't move over.
- **Testing round (10.5, migrations 20261205100000 + 20261205110000):**
  - Sections "Welcome text" (falls back to the old Shop profile text, can
    hide) and "All items" (title + items per load 12/24/48, can't hide):
    ONE of each, never removed/duplicated (`withSingles`, `isSingle`,
    `canHide`); old saved pages get them (Welcome after the hero, All items
    after the sections). The home page draws All items where its card is.
  - Tagline = footer line + every shop page's description
    (`shopDescription`, layout `generateMetadata`).
  - Quantity: `maxQuantity(product, variant, maxPieces)` = lowest of the
    option's stock and the shop's max pieces (99 safety cap,
    `MAX_QTY_PER_ITEM`); options first ("Choose Size first"); place_order's
    per-item cap is 99 (max pieces still limits the order).
  - Links: every link field = "Choose a page" (`LinkPicker`,
    `lib/storefront/link-picker.ts`). `LinkTarget.to = "page"` (home,
    items, all, new, sale, about, contact, policy → `pageHref`); custom
    links https only (older "/…" paths still work, known ones read as
    pages: `linkTarget`). Footer links store a target. Renaming / deleting
    a collection or category rewrites section + Link-in-bio links
    (`private.relabel_shop_links`, owners).
  - Item lists: Load more (`pageSlice`), `<shop>/items` page.
  - Photos: every section photo has `photo_focus` next to it (Adjust =
    `AdjustPhotoDialog` with `frames`), logo/About photo
    `shops.logo_focus` / `about_photo_focus` (`private.focus_ok`).
    Hero = `slides` (≤ 5, older `photo` → slide 1) + video (photo 1 = its
    cover) + `phone_shape` tall/square/whole; `HeroSlideshow` (5 s,
    pauses, swipe, dots, reduced motion = still); helpers in `lib/storefront/hero.ts`.
    The video is its own slide at `video_slide`. Its fit = `videoFit()` (fill
    unless more than 30 % would be cut → the whole video centred over a
    blurred, darkened cover photo); the form notes tall/wide videos
    (`videoNotes`). Banner photos warn under 1200 px (others 1000).
  - Dropdown lists: `.sf-root select option` uses the palette (readable).
  - Size guide: `products.size_guide` (members) / collection
    `shop_catalog_labels.size_guide` (owners), table or photo
    (`lib/storefront/size-guide.ts`, `private.size_guide_ok`); item page
    link "<Option> guide" (`size-guide-sheet.tsx`).
  - Link in bio: `<shop>/links`, `shops.link_bio` (owners, null =
    automatic buttons; `lib/storefront/link-bio.ts`, `private.link_bio_ok`).
  - Item form: soft hint above 60 characters; edit page title = item name.
- **Restaurant mode (10b, part A = migration 20261206100000):** every feature is a
  switch in `shop_restaurant_settings` (one row per shop, made by a trigger;
  owners edit, RLS; `lib/restaurant/settings.ts` + presets for restaurant /
  cafe / sweets / home_food). Settings group "Restaurant": Restaurant (quick
  controls + 5 groups; PLUS features greyed "Coming soon"), Add-on groups,
  Meal deals. Menu fast mode `/dashboard/menu` (nav link only when
  restaurant_on). Item page cards "Menu" + "Meal deal".
  - Tables are READ-ONLY for apps; changes go through functions:
    `save_addon_group`, `delete_addon_group` (owners), `save_item_menu`,
    `save_deal`, `set_sold_out_today`, `set_busy`, `set_orders_paused`,
    `reorder_menu` (members). Costs (`addon_option_costs`,
    `deal_item_costs`, `order_items.extras_cost`) are OWNERS ONLY, never
    granted to staff/anon; staff saves never change them.
  - Meal deal = a product with `kind = 'deal'` + `deal_steps` (2–4) +
    `deal_step_items` (no option types on deals).
  - Owner texts are `{en, ar, fr}`: add-on names, `leave_out`, deal step names.
  - Hours: up to 2 ranges a day (`from2`/`to2`). Time rules live in BOTH
    `lib/storefront/hours.ts` and SQL (`private.next_opening`,
    `is_open_at`, `open_until`, `hour_ranges`) — keep them in step (tested
    with the same cases). Sold out today → back at the next opening; no
    hours → next midnight in Lebanon. Busy ends at closing.
  - Pause = `accepting_orders = false` + `shops.orders_paused_at`; opening
    the shop any way ends a pause; "resume" never re-opens a holiday close.
  - Scheduled orders: ONE moment = existing `fulfil_date` + new
    `fulfil_time` (slot start). Dine-in: `method = 'dine_in'`, table number
    required (A–Z, 0–9, 1–20), no fee, no address (DB checks).
  - Part B (shop page) = done; Part C (migration 20261207100000) = done.
  - **Public data:** `getStoreMenu(shop)` (`lib/restaurant/store-data.ts`, public
    client, null when no restaurant switch is on) = settings, add-on groups +
    options, item → groups, deal steps, category order. Products carry the
    restaurant fields (`kind`, `leaveOut`, `dishBadges`, `soldOutUntil`,
    `avail`, `goesWith`…). `dishState()` / `visibleDishes()` (`lib/restaurant/
    dish.ts`): hidden (outside "hide" hours, incomplete deal, deals off) /
    soldOut / later / ok — home, items and item pages use it.
  - Suggestions (`GoesWith`: Complete your meal / Goes well with) open the
    Menu home's dish sheet (`askOpenDish`, closes the cart drawer); elsewhere
    the item page, where adding a DISH goes back to the shop home.
  - **Picks** (`lib/restaurant/choices.ts`, unit-tested): `LineChoices` =
    add-ons, removals (the leave-out entry's ENGLISH text = its key), note,
    deal picks. Cart lines keep `choices` + `choiceLines` (display) and are
    keyed by `keyOf()` / `lineKey()` (same dish + other picks = another line;
    no picks = the old key). unitPrice includes add-ons + upgrades;
    `freshenCart` re-prices and drops broken / sold-out lines.
  - **UI:** `DishChoices` (item page, all themes, + the Menu dish sheet),
    `DishBadges`, `GoesWith`; Menu home (`components/storefront/menu/`:
    `MenuInfo` under the hero, `MenuList` with tabs / dietary chips /
    specials / rows / `DishSheet` / View order bar) when theme = menu AND
    restaurant_on. Order type remembered in `sf:otype:<slug>`
    (`lib/restaurant/order-type.ts`). Cart drawer: free-delivery bar,
    Complete your meal (`cart_upsell`), greyed discount code (12b).
  - **Orders (Part C):** place_order re-checks everything: add-ons (belong to
    the item, required / max, sold out), leave-out (English key), note
    (only with kitchen_note_on), meal deal steps (one allowed item each,
    orderable), sold out today + item hours (at the chosen time), paused,
    "orders only while open", order for later (`p_extras.slot` {day,
    time} must be a real slot: `private.order_slots` = `lib/restaurant/
    slots.ts`, same rule; slot limit counted under an advisory lock),
    dine-in (`p_extras.table`). Picks are SNAPSHOT on order_items
    (addons, removals, kitchen_note, deal_choices, owner-only extras_cost).
    Clear refusals = SQLSTATE P0010 with a CODE message + JSON details →
    `lib/checkout/order-errors.ts` → `t.checkout.orderErrors`. Price
    changes carry `line` (cart index) → the cart key.
  - **Checkout:** order type (+ Dine-in + table), "As soon as possible" /
    "Schedule for later" slot grid (`slotGrid`, full slots from public
    `full_slots()` — only "full", never counts), pickup card; restaurant
    timing replaces "delivery day". Receipt + WhatsApp message show picks,
    table and time.
  - **Kitchen screen** `/dashboard/kitchen` (members; nav link when
    restaurant_on): New → Preparing → Ready, polls every 8 s,
    "Start kitchen screen" (sound + wake lock; browsers need a tap) and a
    "Sound off" banner. `orders.kitchen_state` (restaurant orders start
    'new'); `kitchen_accept(order, prep)` (= confirm + prep_minutes +
    ready_at), `kitchen_set_state`. 80 mm ticket
    `/dashboard/kitchen/ticket/<id>` (prints itself; the shell is
    `print:hidden`).
  - **Page section "specials"** (Today's specials, Menu theme only, one at
    most): deals + items on sale (`specialItems`), opens the dish sheet via
    the `sf:open-dish` event.
  - **Fix round (migration 20261208100000):**
    - **Delivery areas:** `shops.delivery_mode` = fixed | governorate |
      **areas** (the shop's own list; food shop types start with it).
      `shop_delivery_areas` (name {en,ar,fr}, fee, optional min_order /
      free_over / extra_minutes, position, visible; public reads shown
      areas of active shops; written ONLY by `save_delivery_settings` v2,
      owners). Rules (place_order = `lib/storefront/areas.ts`, unit-tested):
      minimum = the HIGHER of the shop's and the area's; free delivery = the
      area's free_over, else the shop's setting. Orders keep area_id +
      area_name + area_extra_minutes, building / floor / apartment. No
      area_id = an old governorate order. The cart drawer's free-delivery
      bar uses the area chosen last (`sf:area:<slug>`).
      `getDeliveryAreas` returns own areas in the same shape (footer,
      "Delivery from $2"); the checkout uses `getShopAreas`.
    - **Map pin** (optional, every shop type, delivery only):
      `components/storefront/map-pin.tsx` (Leaflet, loaded on tap;
      attribution always shown). Tiles in ONE place `lib/maps/config.ts`
      (env `NEXT_PUBLIC_MAP_TILE_URL` / `_ATTRIBUTION`; OSM's free tiles
      are for testing — switch to a keyed provider before going live,
      Step 19). "Use my location" only in a secure context (https /
      localhost), otherwise "Drop the pin by hand". `orders.lat/lng` inside
      Lebanon's box (DB check). Main button "Share my current location"
      (GPS, one tap); backup "Not at the delivery address? Drop a pin on the
      map". "Open in Google Maps" on the order page,
      WhatsApp text, email, kitchen card + ticket.
    - **Payment words by order type:** `paymentText(method, payment)`
      (`lib/checkout/payment.ts`): Cash on delivery / Cash on pickup /
      "Pay at your table when you ask for the bill" (never "cash on
      delivery" for dine-in); Whish texts ready (no Whish switch yet).
    - **Dine-in only from a table link:** the normal order-type switch is
      Delivery + Pickup. `shop_restaurant_settings.dine_in_no_qr` ("Allow
      dine-in without a table QR", off by default) brings back the typed
      table number at checkout; otherwise place_order refuses
      (`dine_in_qr`). `dineInAllowed()` in `lib/restaurant/order-type.ts`.
    - **Follow-ups (no migration):** ONE wait-time text everywhere =
      `prepRange()` (prep + busy) + `etaText(prep, method, areaMinutes)`
      (`lib/restaurant/slots.ts`): delivery "Arrives in about X–Y min"
      (+ the chosen area's extra minutes), pickup / dine-in "Ready in X–Y
      min" — menu card (remembered area) + checkout (live). The shop's
      delivery note is hidden in areas mode / restaurants. Summary's
      Delivery line before a choice: "Choose your area / governorate"
      (`OrderTotals pendingText`). Free-delivery line = `freeDeliveryHint()`
      (`lib/storefront/areas.ts`). Menu theme: each category is a card
      (`MENU_CARD` + `MenuCardHeader` in `menu-list.tsx`, also Today's
      specials); categories have no cover photo yet (needs a column on
      `shop_catalog_labels`).
  - **Restaurant PLUS part A (migration 20261209100000, place_order v5):**
    - **TVA (every shop type, owners, Settings → Taxes):** `shops.tva_on`
      (off by default), `tva_rate` (0–30, default 11), `tva_included`
      (prices include TVA, default) or added on top, `tva_on_delivery`,
      `tva_number`. Items: `products.tva_exempt` (OWNERS only — trigger
      `private.guard_product_tax`). Math = `private.tva_part` =
      `lib/checkout/tva.ts` (`tvaPart`, `orderTva`; unit-tested with the
      same cases): per line, rounded to the cent half up, then added; delivery
      fee only if `tva_on_delivery`; extra fees (gift wrap) and the table
      service charge are taxed. Orders keep `tva_rate / tva_included /
      tva_on_delivery / tva_amount / tva_items / tva_added / tva_number`,
      lines `tva_amount / tva_exempt`. Total = subtotal − discount + delivery
      + extra fees + `tva_added` (0 when included; `check_order_total`).
      Shown as "TVA 11% (included) $X" / "TVA 11% +$X" (`tvaLabel/tvaValue`)
      on the cart drawer + page (estimate, items only), checkout, receipt /
      order page (+ ≈ LBP), WhatsApp text, email. **TVA is never sales or
      profit:** the dashboard's month sales subtract `tva_items` when
      included; Step 15/16 reports must do the same.
    - **Step 12b (discount codes): TVA is worked out AFTER the discount**
      (on the discounted lines).
    - **"Available for"** (every item + meal deal, every shop type):
      `products.order_types` (delivery / pickup / dine_in, default all; item
      page card `ItemSaleRules`, which also holds TVA exempt). Notes "Delivery
      only" (`orderTypesNote`, cards + item page); the Menu list hides dishes
      not for the chosen type (`ORDER_TYPE_EVENT`); switching type removes
      such cart lines with a notice (`useOrderTypeGuard`); place_order refuses
      them (`item_not_for_type`).
    - **Category cover photo:** `shop_catalog_labels.photo_path / photo_focus`
      (`shop-assets/<shop>/category-…`, owners; Settings → Catalog lists),
      small round image in the Menu category card header.
    - Spicy badge: 1–3 chilies + "Spicy" / "Spicy 2" / "Very spicy".
    - Menu theme WhatsApp: header button (`HeaderWhatsApp`) while the dish
      list is on screen or the View order bar is up (`html[data-wa=header]`,
      set by MenuList); the floating button only elsewhere.
    - **Step 21 (plan order limits): a closed table bill counts as ONE order**,
      not one per round.
  - **Restaurant PLUS part B = tables + open table bills (migration
    20261210100000, place_order v6, same signature):**
    - **Tables:** `shop_tables` (name A–Z/0–9, seats, zone, position,
      visible, `code` = 32 hex, MEMBERS only, never public;
      `waiter_called_at`). Saved ONLY via `save_tables` / `new_table_code`
      (owners; New code = the old QR stops working + its sessions end). QR
      SVGs drawn on the server (`qrcode`, `getTableQrs`), "Print all (A4)"
      `/dashboard/tables/qr`. Settings → Restaurant → "Table ordering"
      (table_ok_first, table_rounds_max per 10 min, table_idle_hours,
      table_hold_minutes 5–60, service_pct 0–25, table_ordering_paused) +
      `TablesEditor`.
    - **Customer:** `<shop>/t/<code>` (route) → signed httpOnly cookie
      `sf_table` (`lib/restaurant/table-token.ts`: shop, code, random
      device id, bill, table; HMAC like preview-token; 12 h; the device id
      itself also lives in the signed year-long `sf_dev` cookie, the SAME for
      every table, so a blocked phone stays blocked on other tables) → table mode:
      Dine-in locked, name/phone optional, no min order / delivery.
      Checkout = `TableRoundForm` → `sendRoundAction` → place_order with
      `p_extras.table_code / device / bill_id`. The DB stores ONLY
      `private.device_hash(device)` (sha256) — never returned, never in a
      public view. Server-only (admin client): `table_session`,
      `table_bill_view` (`<shop>/table` bill page, `readBillView`),
      `table_call` (Ask for the bill / Call waiter — the waiter call lives
      on the TABLE, works before a first round). "Leave table mode" =
      `<shop>/table/leave`.
    - **Bills:** `table_bills` (open/closed/cancelled, check_number,
      service, paid_with cash|card|whish, bill_asked_at, merged_into) +
      `table_bill_devices` (one bill per device, status
      waiting/approved/blocked) + `table_bill_history`. Each round = an
      order (`table_bill_id`, `round_no`, `guest_name`, customer_id may be
      null). Totals: trigger → `private.recalc_bill` (service % taxed when
      TVA is on). A round from a NOT-yet-approved phone (first from each
      phone when table_ok_first) = `kitchen_state 'held'` + unconfirmed;
      held rounds expire after table_hold_minutes (`expire_held_rounds`,
      cancelled, stock back). Limits: 1 waiting round per device, 2 per
      table, table_rounds_max per 10 min. Bill ends when closed, idle
      table_idle_hours, or New code. Table rounds send no e-mail and never
      count as delivery outcomes.
    - **Staff (`/dashboard/tables`, members; nav when restaurant + dine-in):**
      board tiles Free / Needs OK / Open bill / Bill asked / Waiter!
      (`tableState`), 8 s poll + sound. Functions (members): table_round_
      confirm/reject, table_add_items, table_edit_line, table_cancel_line,
      table_move_round, table_move_bill (move or merge), table_set_table,
      table_close_bill, table_clear_call, table_expire_held, block_device,
      set_table_ordering_paused; OWNERS: table_price_line, table_reopen_bill
      (same Beirut day), unblock_device. Every edit adjusts stock (reason
      `order_edit`), recomputes totals, writes history and marks the round
      "Changed" in the kitchen (`kitchen_changed_at/_note`, Reprint).
      Staff adds go through place_order with `app.staff_round` set by
      `private.staff_add` (never from the browser). Check page
      `/dashboard/tables/check/<bill>`.
    - Held rounds also expire IN THE BACKGROUND: pg_cron job
      `expire-held-table-rounds` (every minute, `private.expire_all_held_rounds`,
      migration 20261211100000; skipped with a notice where pg_cron is missing)
      + on every invoices-badge refresh. Until then they count in the badge.
    - Table mode everywhere: cart page = "This round" / "Send this round" (no
      delivery, no minimum), footer + trust badge "cod" + the line under the
      menu = the dine-in payment text, suggestions only items "Available for"
      Dine-in, entering table mode drops other cart lines with the order-type
      message (`TableTypeGuard`).
  - **Palette token `positive`** (+ worked-out `onPositive`, checked like
    the others): Open chip, Vegetarian / Vegan badges.
- **Book a table (WhatsApp, migration 20261212100000):** owner switch
  `shop_restaurant_settings.book_button_on` (Settings → Restaurant → Dine-in &
  kitchen; greyed until a WhatsApp number + opening hours exist). Shown by
  `showBookButton()` (`lib/restaurant/book-table.ts`): Restaurant mode + switch +
  WhatsApp + hours, never in table mode; Pause / Busy don't hide it. Button in
  the Menu contact row + the footer → `BookTable` sheet
  (`components/storefront/book-table.tsx`): people 1–20 ("Bigger group?" = plain
  wa.me), Today / Tomorrow / 30-day calendar, times every 30 min inside opening
  hours (Asia/Beirut, today from now + 30 min, last 1 h before closing), first
  name, note → wa.me message (`bookingMessage`, texts `t.book`, ends "(via
  <shop link>)"). Nothing is saved. Part C (reservations with a board) is parked.
- **Language switcher:** `components/storefront/language-switcher.tsx` —
  round globe button + code (EN / ع / FR) with a menu, on every shop page
  (header: logo + name | language · share · cart) plus a small one in the
  footer; renders nothing while the shop offers one language. On item pages
  ≤ 360px the header shows the logo only when there is one, else the name
  cut with "…" (`header-bits.tsx`). Choice = `sf_lang` cookie on the shop's path;
  `getShopLanguage()` (server) / `pickShopLanguage()`; checkout sends it
  as the order's language. 10.3 uses it for `ownerText` + `dir`.

- Routes: `/[slug]` (shop + products), `/[slug]/p/[productId]`,
  `/[slug]/cart`, `/[slug]/checkout`, `/[slug]/order/[orderNumber]`,
  `/[slug]/review/[token]`, `/[slug]/about|contact|policy`, `/[slug]/items`,
  `/[slug]/links`, `/[slug]/try/…`
  (on the subdomain: the same paths without `/[slug]`).
- **Counts use plural forms:** `plural(n, { one, other })` (`lib/i18n`,
  Intl.PluralRules — Arabic/French get their own forms later).
- **Spam trap field:** always `<Honeypot />` (`components/storefront/honeypot.tsx`).
- **All UI text lives in `lib/i18n/en.ts`** (use `t` and `fill()` from
  `@/lib/i18n`). Arabic (RTL) / French later = new dictionaries with the
  same keys. Never hard-code UI text in components.
- Catalog data: `lib/storefront/data.ts` (public client, `cache()`d per
  request). With Cache Components, read `params`/cookies/DB inside `<Suspense>`.
- Cart: `lib/cart/cart.ts` — localStorage per shop, all access in try/catch.
  Cart prices are display-only; `place_order` decides real prices/stock.
- Checkout: server action `app/[slug]/checkout/actions.ts` → `place_order`
  (admin client). Spam checks before the DB: honeypot field (`website`) and a
  signed "page shown at" token (`lib/checkout/form-token.ts`; under 4 s =
  refuse). Pickup/delivery, governorate → district dropdowns, policy tick
  box when `shops.policy_on`. The success page shows ONLY the receipt
  from a short-lived httpOnly cookie scoped to that order's path — it never
  reads orders from the DB, so other order numbers reveal nothing.
- **Pickup is a per-shop toggle** (`shops.pickup_on`, OFF by default → new
  shops are delivery-only). A shop must keep delivery or pickup on
  (`shops_delivery_or_pickup`). Checkout shows Pickup only when it's on;
  `place_order` refuses pickup otherwise. Free-delivery amount and
  per-governorate availability are each shop's own choice (back-office
  settings) — the demo's $60 / "no Akkar" are just seed examples.
- Shop public settings (columns on `shops`): delivery_on, pickup_on, delivery_mode,
  delivery_fixed, free_delivery_*, delivery_note, pickup_note, description_on,
  policy_on, policy_text, low_stock_at, instagram, facebook, colors, tagline,
  hero_text, description (= link-preview text, max 160), logo_path,
  share_image_path, accepting_orders, closed_message, min_order_amount,
  max_pieces, reviews_on. Per-governorate fees: `shop_delivery_fees` (no row /
  null = no delivery). The shop page's `generateMetadata` builds the link
  preview (Open Graph) from description + share image (or logo).
- Shop colors: `app/[slug]/layout.tsx` (`ShopColors`) sets the palette's
  `--sf-*` tokens (or the owner's private preview) and, for today's simple
  light page, `--brand-primary/-accent/-on-primary` as READABLE shades of the
  palette accents (until 10.3 rebuilds the page on the tokens).
- Closed shop: the shop page shows the message on top, cart/checkout are
  blocked (`lib/storefront/ordering.ts`), and place_order refuses.
- Product photos: `product_photos.storage_path` → `lib/storefront/photos.ts`
  (Supabase Storage bucket `product-photos`, set up in a later step).
- Shop pictures: Storage bucket **`shop-assets`** (public read, 300 KB,
  JPG/PNG/WebP). Files `<shop id>/logo-<uuid>.webp` / `share-<uuid>.webp`;
  upload/replace/delete ONLY by owners of that shop
  (`private.can_manage_shop_asset`). The browser resizes first
  (`lib/settings/image.ts`: logo max 512 px, share image 1200 × 630), uploads
  with the user's session, then `saveShopImageAction` saves the path and
  deletes the old file. URLs: `shopAssetUrl()`.
- The full Kefada-style storefront comes in Step 10; Step 6 kept UI changes
  minimal.

## Back office (/dashboard)

- **Design (approved D1)**: tokens live in ONE place — the `@theme` block
  "BACK-OFFICE DESIGN TOKENS" in `app/globals.css` (`bg-bo-sidebar`,
  `bg-bo-accent`, `text-bo-muted`, `bg-bo-attention-bg`, `rounded-bo-card`,
  `bg-status-*-bg` / `text-status-*-fg`…). Fonts: `lib/backoffice/fonts.ts`
  (`font-bo-heading` Space Grotesk, `font-bo-body` Inter). This is the
  PLATFORM's look; shop branding (storefront) stays separate. Reuse
  `StatusChip`, `Card`, `PageTitle`, `ComingSoonCard` (`components/backoffice/`).
  Buttons/links ≥ 44px tall (`min-h-11`), real `<button>`/`<a>`, labels on inputs.
- **Tabs** for long pages: `components/backoffice/tabs.tsx` (`Tabs`, or
  `useTabState` + `TabBar` + `TabPanel`; pills that wrap, panels stay mounted
  so unsaved changes survive, a tab with an error gets a dot and opens by
  itself). Inside a settings card pass the bar as `SectionCard tabBar=` (outside
  the read-only fieldset) and the fields above it as `head=`. Used by the item
  page (Item / Menu or Meal deal / History, `?tab=`), Settings → Restaurant and
  Shop info (Link in bio = its own page, `link-bio`).
- **Auth**: Supabase email + password. `/login`, `/forgot-password`,
  `/reset-password`, `/auth/confirm` (email links), actions in
  `lib/auth/actions.ts`. `proxy.ts` refreshes the session and sends
  logged-out `/dashboard` visitors to `/login`. No public sign-up (Step 18).
  `next` redirects are limited to `/dashboard…` (`lib/auth/redirect.ts`).
- **Every /dashboard page** gets `getDashboardContext()` (`lib/backoffice/context.ts`):
  not logged in → `/login`; no shop → "No shop yet"; several shops → switcher,
  last choice in the `bo_shop` cookie (only set if the user is a member).
  All reads use the user's own session (RLS) — never the secret key.
- Home numbers: `shop_dashboard_summary(shop_id)` (security invoker, refuses
  non-members). "This month" = calendar month in **Asia/Beirut** time;
  month sales = paid + pending, **subtotal − discount** (no delivery fee, no
  extra fees).
- The `bo_shop` cookie is only a preference: the server loads the user's
  memberships on every request and the cookie can only pick one of them.
- Reserved shop addresses (also "account"): every top-level route (dashboard, login, logout,
  forgot-password, reset-password, auth, api, health, admin, settings,
  signup, www, app, help, terms, privacy, cart, checkout…). Any new
  top-level route → add it to the reserved list in a migration + the test. The unconfirmed badge refreshes on every page change and
  every 60 s (`getUnconfirmedCountAction`).
- Phone (< 768px): top bar + bottom tabs (Home, Invoices, Inventory,
  Customers, More). Computer: dark sidebar.
- **Settings** (Step 8): ONE PAGE PER SECTION — `/dashboard/settings/<slug>`
  (list + groups in `lib/settings/sections.ts`: Shop, Selling, Shop page,
  Messages & invoices, Catalog, Account). Computer: "Settings" in the sidebar
  is a TOGGLE (press = open the grouped list, press again = close; no page
  change); every group heading is collapsible too (`SettingsMenu`,
  `components/backoffice/settings/settings-menu.tsx`, used by the sidebar
  and the phone list; only the current page's group starts open). Phone:
  More → Settings shows the list (`/dashboard/settings`), each section has
  "← Settings". Each section is a card with its own Save
  (`components/backoffice/settings/`). OWNERS edit;
  staff see it read-only (`<fieldset disabled>`) — except "My account"
  (password change, every member; the current password is re-checked with a
  separate session-less client). Every save is a server action in
  `app/dashboard/settings/actions.ts`: it takes the shop from
  `getDashboardContext()` (never from the browser), refuses non-owners,
  validates with `lib/settings/validate.ts` (same rules as the form), and
  saves with the user's session (RLS = owners only, plus table checks).
  Delivery + pickup + fees save together via `save_delivery_settings()`;
  option presets via `save_option_presets()`. Unsaved changes warn on
  leaving (tab close + in-app links).
- Private settings (members read, owners change): `shop_private_settings`
  (invoice_prefix 2–5 A–Z/0–9, deposit_on/type/amount/instructions,
  wa_confirm/deposit/review_template — null = default text in en.ts;
  placeholders in `lib/settings/templates.ts`), `shop_notification_settings`
  (max 3 emails, no duplicates).
- Catalog lists: `shop_catalog_labels` (kind collection/category, public read
  for active shops) — rename/delete ONLY via `rename_catalog_label()` /
  `delete_catalog_label()`, which also update `products.collection` /
  `products.categories` (a guard trigger blocks direct name changes).
  `shop_option_presets` (members only): favourite option types with ordered
  values; Step 9 uses them as one-tap presets. "Smart size order":
  `lib/settings/size-order.ts`.
- **Inventory** (Step 9): `/dashboard/inventory` (list: search, filters,
  sort, quick stock), `/new` (add; `?from=<id>` = duplicate: options copied,
  stock boxes EMPTY, no own prices, no photos, no code), `/[id]` (edit,
  photos, quick stock, Who bought it, Stock history). Members add/edit;
  OWNERS delete (orders keep their copies; photo files used by orders stay).
  - One save = `save_product(shop, product|null, data)` (all or nothing:
    item, option types/values, full stock grid, value photos, cost for
    owners only). Each stock box sends `stock_base` (value when the page
    opened): untouched boxes keep the CURRENT stock, a changed box that also
    changed meanwhile is refused ("reload").
  - Changing option types (browser, `lib/inventory/form.ts`): adding a 2nd
    type puts the old stock under its FIRST value; removing a type adds the
    stock up per remaining value; warning + confirm before saving.
  - Quick stock: `change_stock(product, variant, delta, set)` (never below
    0; untracked → "Start counting" = set 0).
  - Stock history `stock_changes`: written ONLY by triggers on
    products/product_variants stock; the reason comes from
    `set_config('app.stock_reason', …)` (save_product = edit, change_stock =
    quick_stock, place_order = order_placed, cancel/refuse = order_cancelled /
    order_refused, with `app.stock_order_id`). Read-only for members.
  - "Who bought it": `product_buyers(product)` (members, no cancelled).
  - Photos: bucket `product-photos` (public read, 300 KB), files
    `<shop>/<product>/<uuid>.webp`, members of that shop only, and only for a
    product of that shop (`private.can_manage_product_photo`). Max photos per
    item = `plan_limits.max_product_photos` by `shops.plan` (ONE place;
    platform-only: shops can read, never change it or their plan). New items:
    photos upload after the item is saved; failures delete the uploaded files.
    `product_option_values.photo_id` = photo per option value (Step 10 shows it).
  - **Photo position on cards** (Step 9b): cards are **4:5 portrait**.
    `product_photos.focus_x / focus_y` (0–100 %, default 50) + `zoom` (1–3,
    default 1) = what shows; the file is never cropped. ALWAYS draw product
    photos on cards with `FocusedPhoto` (`components/photo/focused-photo.tsx`,
    shared by back office + shop page). "Adjust" frame
    (`components/backoffice/inventory/adjust-photo.tsx`) opens after adding
    photos and from each photo's Adjust button; saved by
    `setPhotoFocusAction` (members). Full view: `photo-viewer.tsx`
    (whole photo, swipe/arrows, pinch/double-tap zoom, X/Esc/Back).
- **Live (Step 11 A1, migration 20261213100000):** `/dashboard/live?tab=orders|kitchen|tables`
  (`/dashboard/kitchen` and `/dashboard/tables` redirect there). Orders = delivery + pickup
  (never table rounds); Kitchen tab only with `shop_restaurant_settings.kitchen_screen_on`
  (default OFF; then order cards / table rounds get Preparing → Ready and
  `kitchen_print_on_confirm` opens the ticket(s): `/dashboard/kitchen/tickets?ids=…`);
  Tables tab with dine-in. Non-restaurant shops: Orders only, no tab bar.
  - **`orders.stage`** (where the order IS) next to `status` (money): new → confirmed →
    preparing → ready → in_transit (company) / out_for_delivery (own) → delivered;
    picked_up; served; returned (Part B); null = off the board (cancelled / refused).
    Trigger `private.sync_order_stage` keeps it in step (confirm → confirmed, kitchen
    preparing/ready, Mark paid → final stage unless `app.keep_stage`, dine-in kitchen
    done → served); history rows by `write_stage_history`. Members move it ONLY via
    `order_stage(order, stage, prep)` / `orders_bulk(shop, ids, confirm|ready|handed|out|delivered)`
    (all or nothing, ≤ 200, own shop) → `private.move_order`. Cash rules: picked up or
    own-driver delivered = paid; company delivered = stays pending ("Cash with the
    delivery company") until Mark paid. Paid orders can't be cancelled from the board.
    `delivery_outcomes` counts stage delivered/picked_up as delivered.
  - `shops.delivery_by` company | own | both (Settings → Delivery, saved with the delivery
    card; restaurants were backfilled to own). Board rules in ONE file
    `lib/orders/stages.ts` (columns, `movesFor`, `bulkFor`, unit-tested), words in
    `lib/orders/labels.ts`, data `lib/orders/live.ts`, actions `app/dashboard/live/actions.ts`.
  - "Needs you" badge on Live = `live_needs(shop)` (new orders + held rounds + bills asked +
    waiters; `tab` = where the oldest is). "Refused N× elsewhere" = `orders_risk`
    (other shops, orders older than 24 h, counts only).
  - ONE sound switch `LiveSoundProvider` (`components/backoffice/live/live-sound.tsx`,
    remembered in localStorage `bo:live-sound`; first tap brings it back): order / round /
    bill sounds from the needs poll; the kitchen tab plays "order" for new dishes.
- **Whish + deposits + WhatsApp messages (Step 11 A2, migration 20261214100000):**
  - Whish settings on `shops` (whish_on/name/number (+961 mobile)/note/minutes 15–120;
    Settings → "Whish & deposits", `validateWhish`). Checkout radio Cash / Whish (never
    dine-in) → hidden `payment` field → the checkout calls **`place_order_pay(p_payment, …same
    params as place_order)`** (server-only): it sets `app.order_payment` and the BEFORE INSERT
    trigger `private.apply_order_payment` makes the order whish / `whish_status 'waiting'` /
    `whish_due_at` (or refuses `whish_off`). place_order itself is unchanged.
  - Order page: `WhishPay` ("Now send $X on Whish", copy number, due time, screenshot upload).
    The upload is allowed only by the signed httpOnly `sf_whish` cookie (`lib/checkout/whish-token.ts`,
    order page path, 6 h) → `uploadWhishProofAction` (admin key) → PRIVATE bucket `payment-proofs`
    `<shop>/<order>/<uuid>.webp` (no upload policy for anyone; members of the shop can SELECT
    → 2-minute signed link) → `whish_proof_saved` (server-only) = `whish_status 'proof'`.
  - **Screenshot limits (migration 20261215100000):** `whish_proof_start(order, ip)` (server-only)
    BEFORE the upload: order still waiting for Whish (never paid / cancelled / cash), < 2 files,
    rate limits 10 tries / hour per IP + 5 / 10 min per order (`private.upload_tries`, sha256
    hashes, 1 day; IP = `clientIp()` `lib/net/client-ip.ts`). Browser: jpg/png/webp/heic →
    WebP (JPEG where the browser can't make WebP), 1600 px, 300 KB (`prepareImage(…, "proof")`);
    server checks the real BYTES (`proofKind`, `lib/checkout/proof-file.ts`); bucket WebP/JPEG
    only. Both files kept in `orders.whish_proofs` (≤ 2; `whish_proof_path` = latest); staff
    get one 2-minute link per file.
  - Members: `whish_received` (= paid at once, `app.keep_stage`, a new order becomes confirmed),
    `whish_to_cash`, `request_deposit(order, amount)`, `deposit_paid`, `order_review_token`.
    Late Whish = only "overdue" on the card. "Needs you" adds Whish screenshots to check.
    Cash to collect = total − a paid deposit (`cashToCollect`).
  - Messages: 6 templates (confirm, deposit, whish, onway_own, onway_company, review;
    columns in `TEMPLATE_COLUMNS`), placeholders incl. shop / to_pay / whish_name /
    whish_number / pay_by. ONE builder `lib/whatsapp-messages.ts` (+ `lib/orders/messages.ts`:
    which messages fit the order, wa.me link): the ORDER's language; Arabic = built-in
    `AR_MESSAGES` (owners edit English only for now). The customer never sees the company's
    name. Panel: Payment box + WhatsApp box; after a bulk hand-over "Tell customers".
  - Message rules (`orderMessage`, unit-tested): nothing left to pay → the sentence with
    {to_pay} in "On its way" becomes "Already paid — nothing to pay on delivery." (EN/AR);
    Whish overdue → "before {pay_by}" becomes "as soon as possible" / "في أقرب وقت"; the
    owner's English notes (Whish note, deposit "how to pay") are NEVER added to Arabic
    messages (Arabic deposit gets a built-in Whish line when Whish is on) until Step 18b.
- **Delivery companies, drivers, hand-overs (Step 11 B1, migration 20261216100000):**
  - `delivery_companies` / `delivery_drivers` (name, phone — drivers Lebanese mobile —, note,
    active, position; members READ, written ONLY by `save_delivery_partners(shop, kind, list)`,
    owners; max 20 / 30; a name used by orders or hand-overs is hidden, never deleted). Editor
    `PartnersEditor` under Settings → Delivery (`lib/orders/partners.ts` = same rules, unit-tested).
  - Handing over ALWAYS goes through `HandoverDialog` (`components/backoffice/live/delivery-bits.tsx`):
    card / panel / bulk "Handed to…" / "Out for delivery" → who takes them (required when the
    shop has a list) + tracking numbers (company) → `orders_handover(shop, ids, kind, partner,
    tracking)` (members, all or nothing, `private.move_order` checks each move) → one
    `order_handovers` row (#N per shop, `partner_name` snapshot). Orders keep `company_id` /
    `driver_id` / `handover_id` / `tracking_number` (`order_set_tracking`, members).
  - Sheets (members, RLS): A4 `/dashboard/live/handover/<id>` (pickup sheet for a company,
    run sheet with map links for a driver; named print page `a4sheet` in globals.css),
    CSV `…/<id>/csv` (`toCsv`: BOM, every cell quoted, formulas neutralised),
    list `/dashboard/live/handovers` (60 days). Data `lib/orders/delivery.ts`.
  - Cash with the company: see **Delivery balances (B3)** below (`orders_mark_paid` was replaced).
  - ONE address formatter `lib/orders/address.ts` (`addressLines` / `addressLine` /
    `uniqueParts`: never repeats a part, e.g. district = governorate) — panel, WhatsApp,
    e-mail, receipt, kitchen ticket, sheets.
- **Returned / failed deliveries (Step 11 B2, migration 20261217100000):** `order_return(order,
  reason, restock, note)` (members; delivery orders in_transit / out_for_delivery / delivered,
  status pending or paid). Reasons refused_door | no_answer | wrong_address | damaged | other
  (other needs a note). Rules in `lib/orders/returns.ts` (unit-tested) = the SQL:
  - unpaid → stage `returned` + status refused (refused_door, no_answer — B3) or cancelled (cancel_reason
    "Returned: …"); a PAID deposit stays with the shop → `orders.deposit_kept` ("Deposit kept $X";
    **Step 15 money reports must count it**).
  - already PAID (Whish received / marked paid) → stays paid, stage returned, `refund_owed` = total
    ("Refund owed $X"; **refunds are Step 12**). Never offers "Ask for a review".
  - "Put items back in stock" ticked by default, UNticked for damaged: `restocked`; unticked =
    `app.no_restock` skips the stock-back in `private.on_order_status_change`; paid returns give
    stock back with reason `order_returned` (`private.order_stock_back`).
  - Refusal record (`delivery_outcomes`): a returned order counts as refused for refused_door AND
    no_answer (B3); wrong address / damaged / other are not counted.
  - UI: panel `ReturnForm` + `ReturnChips` (cards, panel, invoice page) in `delivery-bits.tsx`.
- **Company fees + Delivery balances (Step 11 B3, migration 20261218100000):**
  - `delivery_companies.fee_delivery` (null = the delivery fee the customer paid) / `fee_return`
    (null = free) — Settings → Delivery (`validatePartners` + `parseFee`). Snapshot on the order:
    `orders.company_fee` at hand-over, `company_return_fee` at return; editable in the panel with
    `order_set_company_fee` (members) while `orders.balance_open`.
  - `balance_open` = the order still has to be settled with its company (set by `orders_handover`
    for kind company; a return opens it only when there is a return fee). Own drivers never.
  - Lines (`private.balance_line` = `lib/orders/balances.ts`, unit-tested): delivered → collect =
    total − paid deposit (0 when paid, e.g. Whish), fee, due = collect − fee (negative = "You owe
    $X"); returned → −return fee. Pickup sheet + CSV show Collect / Company fee / Due to you + totals.
  - Pages (members): `/dashboard/live/balances` (one card per company + every previous collection;
    linked from the Live header and the Orders banner), `…/balances/<company id | none>` (totals,
    `CollectForm`: all ticked, amount received prefilled, a different amount needs a note),
    `…/balances/collection/<id>` (lines as saved, print, owner undo). Data `lib/orders/balances-data.ts`.
  - `company_collect(shop, company|null, ids, received, note)` (members, all or nothing, ≤ 500):
    one `company_collections` row (#N per shop, company name, who, expected, received, generated
    difference, note) + `company_collection_lines` (collect / fee / due / made_paid snapshots); cash
    orders become paid (stage kept). `mark_paid` refuses balance_open orders.
  - `company_collection_delete(collection, reason)` (OWNERS, same Beirut day, not posted): soft
    delete, made_paid orders back to pending (`app.reopen_paid_order`), balance open again.
  - **Step 15:** post each collection into the cash box and set `company_collections.money_entry_id`
    (a posted collection can't be undone); skip undone ones.
- **Tracking + My orders, server side (Step 11 C1, migration 20261219100000):**
  - `orders.track_token` (48 hex, unique; members can read it for the WhatsApp links). Reserved shop
    addresses/subdomains: my, orders, track, review(s), try.
  - SERVER-ONLY functions (admin client, after the app reads the IP with `clientIp()`):
    `order_track(token, ip)` (= `private.track_view`: a FIXED list of fields — courier company/own,
    driver first name + phone only while out for delivery, Whish box data, to_pay, lines, address,
    review token when paid; never the company name, tracking number, costs, full phone or hashes;
    table rounds → null), `public_hit(review|review_send, ip)` for the review page + send. (The
    phone-based `my_*` functions were replaced by My account, email + code.)
  - Rate limits `private.hit` (sha256 IP, 1 day): track 60/10 min, my 60/10 min, my_open 20/h,
    review 30/10 min, review_send 10/h → error `rate_limited`.
  - `customer_addresses` (server only): a trigger keeps each delivery order's address (same
    city/area/street/building/floor/apartment = one row, max 5). Never pre-fill by phone.
- **Tracking page (Step 11 C2):** `<shop>/track/<token>` (`app/[slug]/track/[token]`, noindex, no
  referrer, shop theme). Data `getTrack(shopId, token)` (`lib/storefront/track-data.ts`, admin client +
  IP, the token's order must belong to the route's shop). Steps per mode = `lib/orders/track.ts`
  (unit-tested): company received → confirmed → packed → in transit → delivered (never the company
  name / tracking number), own driver … out for delivery (driver card: first name, cash to have
  ready or "Nothing to pay", Call), not decided yet "On its way", pickup … ready (address +
  Directions) → picked up, dine-in … served; cancelled / refused / returned = a notice. Refreshes every
  30 s while moving (`TrackRefresh`). Whish waiting = `WhishPay` with `uploadTrackProofAction` (the
  link is the proof); both upload paths use `saveWhishProof` (`lib/checkout/proof-upload.ts`). Done:
  Rate your order (review token) + Order again (`ReorderButton`: base items, the cart refreshes prices).
  WhatsApp confirm / Whish / on-its-way messages end with "Follow your order: <link>" (EN/AR) unless
  the shop's text places `{track_link}` itself (`MsgSetup.shopBase` + `MsgOrder.trackToken`).
- **My account = email + code sign-in (migrations 20270101100000 + 20270101110000; replaced the Step 11 C3
  phone "My orders" link):** checkout keeps the phone REQUIRED + an optional "Email (to collect rewards and see
  your orders)" (`orders.customer_email`, `private.email_ok` = `cleanEmail` in `lib/account/email.ts`). Orders
  and loyalty belong to the EMAIL, per shop: `customer_accounts(shop, email)` → `orders.account_id`, loyalty
  accounts / ledger / wallet / table bills by `account_id` (old phone rows stay in the DB, never shown or moved:
  a typed phone proves nothing). Page `<shop>/account` (`app/[slug]/account`): signed out = email → 6-digit code
  (`account_code_send`: 10 min, 5 tries, salted hash in `private.account_codes`; ALWAYS "If this email has orders,
  a code is on its way" — never says whether an account exists; limits `private.hit_key`: send 30/h per IP,
  3/15 min + 10/day per email; check 60/h per IP) → `account_code_check` → session (`private.account_sessions`,
  sha256 only) in the httpOnly `sf_acct` cookie on the shop path, 90 days (`lib/account/session.ts`); Sign out
  ends it. Signed in: rewards (`account_view` → `readLoyalty`), the order in progress, past orders, saved
  addresses (`customer_addresses.account_id`, kept from orders with an email; edit / remove =
  `account_save_address` / `account_delete_address`). All account functions are SERVER-ONLY (admin client +
  the cookie's token + `clientIp()`). Kept apart from owners' Supabase auth. Code email = `buildCodeEmail`
  (`lib/account/code-email.ts`) through `sendEmail`; without RESEND_API_KEY in development every email lands in
  the **dev inbox** `/dev/inbox` (`.dev-mail/`, git-ignored, 404 outside development; "dev" is a PLATFORM path
  in proxy.ts). Header "Rewards" button (loyalty on) + footer "My account". Old `/my` and `/my/<token>` links
  redirect to `/account` (`customer_my_links` is left unused; the user drops it before Step 19).
  - Checkout signed in: "Signed in as … · Not you? Sign out" (the email is sent with the order) + "Your saved
    addresses" (tap = fill the form). Order-placed page with an email: "See your rewards and orders: My account"
    (never signs anyone in). Rewards (checkout + table bill) ONLY when signed in on THIS device AND the order's
    email = the signed-in email (P0010 `reward_signin` / `reward_email`). Table: a signed-in phone joins the bill
    (`table_link_account`); staff add an email (`table_bill_add_email`) and pick who earns (`table_bill_set_account`).
  - WhatsApp confirm ends "See your orders and rewards: <shop>/account" when the order has an email (placeholders
    `{my_link}` / `{account_link}`). Live panel shows the email; OWNERS can correct it (`order_set_email`,
    `order_email_info` = why it's locked: earned / reward / table) until the order has earned; history "Email
    corrected by <name>". The tracking page shows "All my orders" only on a signed-in device.
  - Customer pages never use window.confirm / alert (blocked in Instagram / Facebook in-app browsers): ask in the page (`ConfirmButton`). Whish box past its time: "as soon as possible" (`whishOverdue`).
- **Verified reviews (Step 11 D, migration 20261222100000):** ONE review per order, only once it is
  delivered or picked up (`private.can_review`: never cancelled / refused / returned / table rounds;
  shop active + reviews_on). `order_reviews` (1–5 stars, text ≤ 1000, ≤ 3 photos, `name_shown` "Rami K."
  = `private.short_name` = `shortName()` (`lib/reviews/review.ts`) or null = Anonymous; status
  pending / approved / hidden — pending first when `reviews_need_approval`; owner `reply` ≤ 500) +
  `order_review_items` (thumbs up / down per item). Members READ; written ONLY by the server-only
  `review_send(token, …)` and the OWNERS' `review_decide` / `review_reply`. Public =
  `order_reviews_public` (approved; `liked` = thumbs-up items; never the order or customer). Photos:
  public bucket `review-photos` `<shop>/<uuid>.webp|jpg` (300 KB, real bytes checked), uploaded ONLY by
  the server (no policy for anyone). Review page `<shop>/review/<token>` (`ReviewForm`, `ThankYou`
  preview with "✓ Verified order"; limits `public_hit` review / review_send). `ReviewCard` on item
  pages (reviews that LIKED the item; item stars = `ratings()` over `liked`), `<shop>/reviews` (footer
  link), Review highlight. Back office `/dashboard/reviews` (To check / Shown / Hidden; owners Show /
  Hide / Reply, staff read). "Ask for a review" (`order_review_token`) once delivered / picked up and
  not reviewed yet. The old per-item `product_reviews` / `submit_review` were converted and dropped
  (the older notes about them above are history).
  **Fix round (migration 20261223100000):** a review in ANY state ends "Ask for a review" (Live,
  `MsgOrder.reviewed`) and "Rate it" (My orders). Item stars + the item page list = reviews that rated
  the item 👍 OR 👎 (`order_reviews_public.rated`); "👍 Liked: <item>" only for 👍. Average shown as
  "4.3 ★★★★☆ (3 reviews)" (`AverageStars`). Owner replies are plain text like reviews (no HTML refusal,
  always drawn as text, ≤ 500). Back office shows the real name ("Tony · shown as Anonymous").
  `review_remove_photos` (OWNERS) empties the photos + history line; the app deletes the files with the
  server key. The floating WhatsApp hides on the review page. Every Live poll uses `usePoll`
  (`lib/backoffice/use-poll.ts`: one timer, skip while busy, paused while the tab is hidden).
- **Track button + "Your order · Track" bar (Step 11 add-on, no migration):** the order-placed page shows
  "Track your order" (Whish: "Pay and follow your order here" under the Whish box) → `/track/<token>` (the
  checkout reads the token with the admin client; `Receipt.trackToken`). The checkout also saves the order in the
  signed httpOnly `sf_placed` cookie on the shop path (`lib/storefront/placed-orders.ts`, unit-tested: max 5,
  30 days, bound to the shop; `placed-data.ts` reads states ONLY for the cookie's own tokens, never table rounds).
  `PlacedBar` (layout, never in table mode, hidden on order / track / review pages) lists orders still on their
  way; finished ones leave the list 24 h after `stage_at`. NEVER links My orders (a typed phone proves nothing).
- **Review highlight = several reviews (migration 20261224100000):** content `{ title, review_ids: [], all }` (title optional, blank = no heading) (older
  `{ review_id }` reads as a list of one; new sections pick nothing). `all` = every approved review, new ones too
  (newest first, max 30 = `LIMITS.reviews`). `private.sections_problem` checks review_ids: ≤ 30, each a review of
  THIS shop in any state (hiding one never blocks saving); the shop draws only approved ones. 1 review = the big
  card; 2+ = `RowCarousel` (swipe, `every = REVIEW_SLIDE_MS` = 70 % of the banner photo time, resumes after a swipe).
- **Whish = items only (migrations 20261225100000 + 20261226100000):** `shops.whish_items_only` (owners, default ON;
  Settings → Whish & deposits) works ONLY when `delivery_by = company` (own / both: Whish = everything; the toggle is
  replaced by a note). At checkout (`private.apply_order_payment`) the delivery fee LEAVES the shop's order:
  `delivery_fee` 0, total = the items (TVA on delivery removed), the fee kept in `orders.courier_fee` — the back office
  never shows it (panel / receipt hide the delivery line: `ReceiptOrder.courier`). The customer's pages add it back
  (place_order_pay reply, track_view, my_orders: delivery = courier_fee, total + courier_fee, "pay it in cash to the
  driver"). Whish received = paid. The company collects nothing for the shop and keeps its fee: balance line 0/0/0
  (`itemsOnlyWhish`). On-its-way message: "paid — just pay the delivery fee to the driver" (`courierPays`). Rules:
  `private.whish_cash / cash_part / balance_line` = `lib/orders/whish-split.ts` + `balances.ts` (unit-tested).
  **W-fix (migration 20261227100000):** customers NEVER see one mixed total: "On Whish $14" (+ "Paid ✓") +
  "Cash to the driver (delivery fee) $4" (`customerSplit`, `OrderTotals split`) on checkout, How it works
  (`stepsItems`), order page (Whish = "The shop confirms your order when your Whish payment arrives."), tracking,
  My orders (`my_orders` v3: whish_amount / whish_received) and the customer's WhatsApp ("Items … (Whish) ·
  Delivery … (cash to the driver)"). Whish reminder adds "Delivery fee $X: pay it in cash to the driver." (EN/AR,
  `MsgOrder.courierFee`). Company sheet / CSV / balances: collect = the courier fee "delivery fee, keep it",
  company fee = its fee (hand-over default = the fee the customer pays), due = collect − fee (free delivery = a
  minus line). "Customer pays cash instead" (`whish_to_cash`) puts the fee (+ its TVA) back into the order. No TVA
  on the courier's fee (`taxedDelivery`). Refund owed on a returned paid order = the Whish amount (items).
  Sliding rows (`RowCarousel`): visible Pause / Play; single-review stars have no "(1)" (`Stars count={null}`).
- **Delivery price lists (migration 20261228100000):** one `delivery_price_lists` row per delivery company +
  ONE own-drivers list per shop (mode fixed / governorate / areas, fixed_fee, free_on / free_above,
  return_fee (companies), `customized`); fees per governorate in `delivery_price_fees`, areas =
  `shop_delivery_areas.list_id`. `shops.main_company_id` = the Main company. **What customers pay = the
  ACTIVE list** (`private.active_list` = `activeListOwner` in `lib/delivery/price-lists.ts`): own drivers →
  own list; company / both → the active Main company's list (else own). Members READ lists, OWNERS write
  (`price_list_save`, `set_main_company`, `save_delivery_basics`; old `save_delivery_settings` still works).
  **The storefront never reads the delivery tables:** only `public.delivery_prices(shop)` (anon: mode, fees,
  free-from, shown areas — never a company name, return fee or other list) via `getDeliveryPrices`
  (`lib/storefront/data.ts`, overrides the shop's delivery fields). Hand-over snapshots the company's OWN fee
  from its list (`private.list_fee` = `listFee`: area id or name in any language / governorate / fixed;
  free delivery still pays the company) → no match = the customer's fee + `orders.company_fee_check`
  ("Check fee" chip on the Live panel, pickup sheet, CSV note, Delivery balances; saving the fee clears it).
  Return fee from the list. Main can't be removed / made inactive; a company with orders in transit or open
  balances can't be removed (only "not in use"). Switching to own drivers pre-fills the own list from the
  Main list unless the owner already saved it; nothing is lost switching back. Remembered area
  (`sf:area:<slug>` = {id, name}) re-matches by name in today's list, else the customer picks again
  (`readArea` / `matchArea`). **Settings → Delivery = ONE flow** (`components/backoffice/settings/delivery-page.tsx`,
  DL-1): delivery on → who delivers → "Your delivery companies" (one card each: details, Main / Make main, price
  list summary + Edit price list, Set inactive / Remove; Add a company) and/or "Your delivery areas and fees"
  (own drivers, or no Main company yet) + "Your drivers" (own / both) → delivery note → pickup LAST. One sticky
  "Save changes" (`saveDeliveryPageAction`: basics + own list + changed companies / drivers); price lists, Make
  main and Add a company / driver (`addPartnerAction`) save on their own. Items-only Whish: the
  "Cash to the driver" line gets "≈ X LBP" (order page, tracking, My orders).
- **Owner test fixes (migration 20261229100000):**
  - **Coverage:** a company only takes orders it DELIVERS TO: `private.list_reach(list, order)` = `listReach`
    (`lib/delivery/price-lists.ts`, same cases): fixed = everywhere; per governorate = has a fee there; areas = a
    SHOWN area matches (id or any-language name); no list / place unreadable (old orders) = unknown → still goes,
    "check fee". `orders_handover` refuses "no" (P0010 `company_no_coverage`, detail {company, orders}). Live
    `HandoverDialog` (`setup.reach` = `getCompanyReach`, `LiveCard.place`): a company that delivers to none of
    the chosen orders is greyed "Doesn't deliver to Akkar"; in bulk it lists the blocked ones and hands over the
    rest. Price-list editor: "Delivers here" / "Doesn't deliver" per governorate and area.
  - **Whish amount = `whishDue()`** (`lib/orders/whish-split.ts`) from the order's SNAPSHOT: reminder (EN/AR),
    Live panel ("Whish: $19" + delivery fee in cash, or "$23 — full amount (incl. delivery)" for orders placed
    before the setting / own drivers / setting off), tracking + order pages.
  - **Printing without a new tab:** any back-office page with `?sheet=1` shows only the sheet (`AppShell`;
    `[data-sheet] .print\:hidden` hidden too). `PrintButton` (`components/backoffice/print-sheet.tsx`) = in-page
    popup (frame with `&preview=1`, Print / Close); `printSilently(url)` = hidden frame for automatic prints
    (kitchen ticket on confirm). In-app browsers open the sheet page instead. CSV stays a download.
  - **Delivery balances** link / pages only when `balancesAvailable()` (an active company, an open balance or a
    past collection); otherwise "Not available".
- **Loyalty (Step 10b++, Part 1 = migration 20261230100000; parts 2–5 = using rewards, customers list, game, demo):**
  every value is an OWNER setting. `shop_loyalty_settings` (one row per shop, trigger; OWNERS read, saved ONLY by
  `loyalty_save_settings(shop, settings, rewards)`): kind off | stamps | points, stamp_min, stamps_per_card, card reward
  (free item + option / $ off / % off, valid days), points_per_usd, earn_types / use_types (delivery, pickup, dine_in —
  dine-in only for restaurants with dine-in), expiry_months. `loyalty_rewards` = the points rewards list (owners).
  `loyalty_accounts` (stamps AND points kept, so switching type / Off loses nothing), `loyalty_ledger` (history),
  `customer_rewards` (wallet: ready / held / used / expired / revoked): NO direct access for anyone (functions only).
  **Earning = trigger `orders_loyalty` → `private.loyalty_settle`:** done = PAID and delivered / picked up (dine-in
  without a bill: served), whichever comes last; once only (per-customer advisory lock + ledger rows); not ticked /
  below the minimum = a "skip" line (type_off / below_min / zero); an earned order that stops being done (returned,
  cancelled, refused, collection undone) gives it back, never below 0, and an unused card it filled is revoked.
  Table rounds never earn here (a closed bill = 1 dine-in order, Part 2). Base = subtotal − discount (rewards will sit
  in `discount`). Points = `private.loyalty_points` = `pointsFor()` (`lib/loyalty/rules.ts`, cents, rounded down).
  Expiry: pg_cron `loyalty-expire` daily + before `loyalty_month`. Settings → Loyalty (`loyalty-page.tsx`, sticky
  Save, warnings before switching type / Off / stamps per card; This month = `loyalty_month`, owners). Staff see only
  "Customers with rewards" (Part 3, see below). Live panel line = `loyalty_brief(order)` (members) + `loyaltyLine()`.
- **Loyalty Part 2 = using rewards (migration 20261231100000, place_order_pay v2, same signature):**
  - A reward is ONE per order / per bill and lives in `orders.discount` (+ `reward_id / reward_label / reward_amount`,
    lines `order_items.reward_free`), so totals, Whish (`whishDue`), cash to collect, deposit, sheets and balances follow
    by themselves. place_order decides the minimum BEFORE the reward; free delivery counts the items AFTER it
    (migration 20270101170000: `private.reward_delivery_back` puts the normal fee back — courier_fee for items-only
    Whish — when the reward takes the items under the free-delivery amount; the checkout estimate does the same); stamp minimum / points use the
    products after it. TVA is worked out again after the reward (`private.order_tva_recalc`: the free line takes its
    unit first, the rest spread by line value in cents, remainder on the biggest line = `allocateDiscount` in
    `lib/loyalty/reward.ts`, unit-tested). Free item = the item must be in the cart (`private.free_unit`: unit price
    without add-ons), stock goes down as usual, printed "FREE (reward)".
  - ONLY a customer signed in to My account on this device can use rewards, and the order's email must be the
    signed-in one (`reward_signin` / `reward_email`; see My account). Checkout sends `p_extras.reward` ({wallet|points:
    id}) + `account_token` (from the `sf_acct` cookie) + `email`; `place_order_pay` (v3) strips them, calls place_order, then `private.apply_order_reward`.
    Errors P0010 reward_type / reward_gone / reward_points / reward_min / reward_item / reward_not_linked / reward_phone /
    reward_bill_taken. Wallet reward = `held` on the order → `used` once the order is done → back to ready (or expired)
    when it's cancelled / refused / returned (`private.release_reward`); points = spent at checkout (ledger spend),
    refunded the same way.
  - Customer: checkout "Your rewards" (`components/storefront/checkout-rewards.tsx`, only use_types; blocked ones
    greyed with a reason; "Add <item>" when the free item isn't in the cart), My account → Rewards (`my-rewards.tsx`,
    `account_view` loyalty via `readLoyalty` in `lib/loyalty/my.ts`: card / points, ready, points rewards,
    "Stamp/Points coming soon" for delivered-but-unpaid, history), receipt + WhatsApp reward line.
  - **Table bills:** a bill earns ONLY with a customer: customers signed in to My account who sent a round join it
    (`table_link_account`, server-only), staff can add an email (`table_bill_add_email`, history "added by <name>")
    and pick who earns (`table_bill_set_account`; default the first). `table_bill_accounts` (no grants). Earn on
    close (`private.loyalty_settle_bill`, ledger `bill_id`), take back on reopen. Reward on a bill:
    `table_bill_reward` (server-only, table page "Use a reward on this bill") → spread over the live rounds by
    `private.bill_reward_sync` (trigger on rounds), used at close, released when the bill is cancelled or staff press
    Remove (`table_bill_reward_remove`). Tables board box `components/backoffice/tables/bill-loyalty.tsx`
    (`table_bill_loyalty`, members). Reward line on Live panel, receipt, kitchen ticket, table check.
- **Loyalty Part 3 = Customers with rewards (migration 20270101150000):** Settings → Loyalty → "Customers with rewards"
  (`components/backoffice/settings/loyalty-customers.tsx`; staff see ONLY this tab). `loyalty_customers(shop, ready_only,
  search)` (members) = {kind, per_card, customers}: email accounts with stamps / points / ready rewards, latest name /
  phone / language from their orders, sorted ready rewards → their value → progress → last order, search name / email /
  phone digits, max 300. Row: Message on WhatsApp (`rewardsMessage`, the customer's language EN / AR, ends with the
  shop's `/account` link), History (`loyalty_customer_history`, members: ledger with Adjust reason + who, wallet),
  Adjust (OWNERS: `loyalty_adjust(shop, account, qty, reason)`, the shop's current unit, reason 3–200, never below 0,
  added stamps fill cards). Rules + texts in `lib/loyalty/customers.ts` (unit-tested), actions in
  `app/dashboard/settings/loyalty-actions.ts`.
- **Loyalty Part 4 = the game after an order (migration 20270101160000):** Settings → Loyalty → "Game" tab (OWNERS;
  `components/backoffice/settings/loyalty-game.tsx`, `saveGameAction` → `loyalty_save_game(shop, game, prizes)`, all or
  nothing). `shop_loyalty_settings`: game_kind off | wheel | scratch, game_types, game_min (products after discounts +
  rewards), game_days (1–30), game_budget ($ per Beirut month, null = none), prize_days (null = never ends), prize_min.
  `game_prizes` (owners read): label {en,…} ≤ 40, kind amount | percent | free_item | bonus (stamps / points in the shop's
  current type) | nothing ("Next time") — NEVER cash —, value, item + option, chance %, month_max, active, position, ≤ 12.
  Chances of the prizes that are on = exactly 100 when the game is on ("✓ 100%" / "Missing 15%": `chanceText`).
  - `game_plays` (no grants; ONE per order, unique): made by trigger `orders_game` → `private.game_settle` when the order
    is DONE (= loyalty_done), has an email account, its type is ticked and `loyalty_base` ≥ game_min; table rounds never.
    Not done any more → an unplayed play is deleted, a READY prize from it is revoked.
  - `game_play(shop, track_token, ip)` SERVER ONLY (admin client, `lib/loyalty/game-data.ts`, rate limit 'game' 30 / 10
    min per IP): per-shop advisory lock, roll 0–9999 from `gen_random_bytes`, walk the ON prizes in order; a prize at its
    monthly max / over the budget / item gone keeps its slice but gives "Next time" and the wheel stops on the first
    "Next time" slice (other odds never go up). Budget = `private.game_spent`: $ off + free item counted when WON
    (`game_plays.budget_value`), % off when USED (used_amount); bonus never. Wins → `customer_rewards` source 'game'
    (min_order = prize_min, expires prize_days) or bonus stamps / points (ledger kind 'game', fills cards). Pressing again
    = the same result. `game_state` (page data: slices = labels only, never chances), `game_mine` (My account).
    Same pick rule in TS `pickPrize` (`lib/loyalty/game.ts`, unit-tested with fixed rolls).
  - Customer: tracking page (finished order with a play) `GamePlay` (`components/storefront/game-play.tsx`): SVG wheel
    (theme tokens; spins with the Web Animations API ~5 turns, stops on the slice + outlines it; off for reduced motion) / scratch card (canvas + "Show my prize"); result
    "$3 off your next order! Saved in My account → Rewards · until 12 Jan" (`resultText`, `gameDate`). My account →
    "Your plays" (links to each order's tracking page). Owners turning the game Off hide unplayed plays (kept).
- **Loyalty demo (seed.sql, Part 5):** menu-demo = Stamp card (from $10, 8 stamps = free Kunafa Box) + Spin the wheel,
  Delivery + Dine-in (Pickup off); glow-demo = Points (10 / $1, 3 rewards) + Scratch card, Delivery + Pickup. Demo
  customers (made-up @example.com emails) have stamps / points + ready rewards so "Customers with rewards" sorts
  visibly; one finished order per shop has a play waiting (rami@example.com on menu-demo, rana@example.com on glow-demo).
- **Loyalty fix round LF-1 (migration 20270102100000):**
  - **Free item rewards and options:** picking the item in Settings (card reward, points rewards, game prizes) selects its
    CHEAPEST option (`cheapestVariant`); keeping "Any option" shows "Customers can pick any size, up to $25"
    (`anyOptionWarning`, `lib/loyalty/rules.ts`). A reward for one option used on a bigger one covers the reward option's
    price + that piece's add-ons; the customer pays the difference (`private.reward_free_amount` = `freeLineIn` /
    `freeUnitIn` in `lib/loyalty/reward.ts`; a line with the reward's own option is used first; checkout notes "Your
    reward covers $12 (Small) — you pay the difference"). Values: `private.free_item_value` (option price, any = the
    dearest) for Customers with rewards + game budget; used rewards = the real used_amount.
  - ONE date helper for every loyalty / game date: `loyaltyDate()` (year only when it isn't this year, Asia/Beirut).
  - My account lists rewards HELD on an open order ("On your order MEND-0009": `account_loyalty.held`).
  - Checkout: an order type that can't use rewards = one line "Rewards can't be used on pickup orders" (only when the
    customer has something usable).
  - Customers with rewards: "orders" + "Last order" skip cancelled / refused / returned orders.
  - Checkout signed in: name + phone of the email's latest order pre-filled (`account_view.contact`, ONLY in the
    checkout view p_orders = false; My account never returns the phone).
  - Shop page fallbacks = `PageLoading` (three dots, aria-label only): no "Loading…" text left in a background tab.
  - Seed: finished demo orders earn for real (`loyalty_settle` after the settings), then an "adjust" tops up to the demo number.
- **Step 12 Part 1 = groundwork (migration 20270103100000):**
  - `orders.source` = website | table | whatsapp | instagram | phone | other | counter (`lib/orders/sources.ts`,
    labels `t.backoffice.orderSources`). Table rounds are 'table' (BEFORE INSERT trigger `orders_aa_source`), old
    'manual' = 'other'. website + table start unconfirmed; orders the SHOP enters start pending.
  - **Rights: ONE helper** `private.can(shop, action)` / `private.require_right` (42501 `right_missing: …`) =
    `can(role, action)` in `lib/backoffice/rights.ts` (UI only). Actions create_order, edit_order, change_price,
    give_discount, change_delivery_fee, exchange, refund. For now price / discount / delivery fee = owners, the rest
    = owners + staff. Later an owner setting replaces the rule INSIDE can(); every Step 12 function calls it.
  - **Loyalty only for orders the customer places online** (`private.online_order` = `isOnlineOrder`: website, table):
    orders the shop enters never earn, never get a game play, never use a reward, no "Stamp coming soon".
  - **Table bills earn only for customers who joined from their own signed-in phone** (`table_bill_accounts.added_by`
    null). `table_bill_add_email` is gone; staff still pick who earns among those who joined.
  - `shops.exchange_days` (default 3, null = no limit, 1–365; Settings → Orders comes with the Exchange part).
  - **ONE price engine (Part 2, migration 20270103110000):** `private.cart_shape_check(items)` + `private.price_lines(shop,
    restaurant settings, restaurant on, method, at, language, items, max pieces)` = place_order's cart rules (options,
    sale, add-ons, leave-outs, deals, stock, "Available for", sold out, item hours, TVA per line, price changes).
    place_order calls them; every Step 12 function (new order, edit, exchange) MUST too — never copy the rules.
  - **"+ New order" (Part 3, migration 20270103120000):** Live button + the phone top bar "+" → `/dashboard/live/new`
    (`components/backoffice/new-order/`: Type → Customer → Items photo grid → Review, sticky totals bar; item sheet =
    option chips + the storefront's `DishChoices` inside `.bo-sf` (shop tokens in back-office colours)). Math =
    `lib/orders/new-order.ts` (unit-tested: lines, discount as new total or %, `deliveryQuote` from the ACTIVE list,
    minimum = warning). `order_create(shop, order)` (members; give_discount / change_delivery_fee for those fields)
    calls place_order in SHOP MODE (one-time key in `app.shop_order`): same address / coverage / stock / price /
    "Available for" rules; skips spam limits, hours, paused / closed, policy, minimum, delivery day, gifts, slots,
    pickup_on. Starts pending + stage confirmed, `orders.created_by`, `orders.shop_discount` (discount = all
    discounts), no "new order" email. `customer_lookup(shop, phone)` (members, own shop): name, latest email,
    delivery addresses (latest first, max 5), orders, refused elsewhere. After saving: `/dashboard/live?open=<id>`.
  - New order screen: missing boxes = red border + message under them (`Problem {field, text}`, `data-invalid`), the
    first one scrolls into view. A new total ABOVE the order (owners, migration 20270103125000) = `markup`:
    `private.order_markup` spreads it over the item prices (whole cents per piece), right change_price.
  - **Counter sale (Part 4, migration 20270103130000):** Pickup + "Customer is here — pay now" → `order_create`
    {counter: true}: source 'counter', customer optional (`orders_customer_or_table` allows it), paid at once —
    Cash (`received_usd` / `received_lbp` at `shops.lbp_rate`, too little = P0010 `cash_short`; kept in
    `orders.cash_received / cash_received_lbp / cash_rate / cash_change`) or Whish (received now). Other shops: stage
    picked_up; Restaurant mode: paid, stage kept (kitchen → Ready → Done on Live; the kitchen ticket prints). Math
    `lib/orders/counter.ts` (change in $ + LBP rounded to 1,000, unit-tested). Done screen: Print receipt (80 mm
    receipt shows discount, cash received, change), New sale (next form starts as a counter sale), Open in Live.
  - **Dine in on "+ New order"** (Restaurant + dine-in, no migration): Delivery / Pickup / Dine in → the Table step
    (visible tables: Free / Open bill · $X = sum of its live rounds) → Items → Review (no discount / fee / payment:
    paid at the table) → "Send to the kitchen" = `table_add_items(table, null, items)` (staff round on the open bill,
    or opens one) → Live → Tables.
  - **Edit an open order (Part 5, migration 20270103140000):** Live panel "Edit order" (`LiveDetail.editable` =
    `canEditOrder`, `lib/orders/edit.ts`) → `/dashboard/live/edit/<id>` = the New order screen in edit mode
    (`EditData`: Customer (fixed) + address → Items → Review; the order's own pieces count as stock again). Saved by
    `order_edit(order, data)` (members, right edit_order; give_discount / change_delivery_fee when they change): only
    before the hand-over (unconfirmed / pending / paid, stage new…ready, no hand-over / open balance, never a table
    round — P0010 `edit_locked`); STOCK FIRST (removed / lowered lines give back, then raised + new lines take); kept
    lines keep their price, new lines = `private.price_lines` (problems → P0010 `edit_problems` + JSON lists); another
    area / governorate = `private.delivery_quote` (ACTIVE list, `edit_not_covered`) unless an owner typed the fee;
    a held reward is re-checked (minimum, free item still there) or released; TVA + total again (`order_tva_recalc`).
    Money: a PAID order going up → pending + `orders.paid_amount` ("Customer owes $X" chip, `owedAfterEdit`; counted
    in `private.cash_part`, `cashToCollect`, WhatsApp to-pay, Whish helper, tracking `to_pay`); a WHISH-paid order edited up asks the rest on Whish AGAIN (migration 20270103141000:
    whish_status waiting, new due time, old screenshots cleared) → Live panel "Whish received" (= paid) or "Customer
    pays cash instead" (`whish_to_cash`: items-only puts the delivery fee back, so the pickup sheet / balances collect
    the rest + the fee); sheets / balances / cash to collect subtract `paid_amount`; going down → paid +
    `refund_owed` ("Refund owed $X") — same maths `editMoney` (unit-tested). One history line "Order edited: …" (+ the
    optional note); restaurant orders in the kitchen get "Changed". The Live panel lists the order's history.
    Data for both screens: `loadNewOrderSetup` (`lib/orders/new-order-setup.ts`).
  - **Invoices tab (Part 6, migration 20270103150000):** `/dashboard/invoices` = FINISHED orders only (delivered /
    picked up / served / returned, or cancelled / refused; never table rounds; open orders stay on Live). Search name /
    email / phone (any way typed) / number; filters Status (paid / unpaid / cancelled / refused / returned), Where from,
    Date (Beirut days) — all in the address (GET form). `invoices_find` (members, security invoker) = `lib/orders/invoices.ts`
    (`isFinished`, `invoiceState`, `dateRange`, `readFilters`, unit-tested); data `lib/orders/invoices-data.ts`. The invoice
    page `/dashboard/invoices/<id>` (any order; open ones link to Live) reuses `getLiveDetail`: customer, address, items,
    totals, payment, delivery, returns, history, Print receipt.
    Closed / cancelled TABLE BILLS are invoices too (migration 20270103151000: one row per bill, `kind` bill, source
    "table", total = live rounds + service (+ its TVA when added), never single rounds or merged / open bills; search
    table name, "#12", round customers) → `/dashboard/invoices/bill/<id>` (rounds, totals, paid with, bill history, Print check).
  - **Exchange (Part 7, migration 20270103160000):** Invoices → a delivered / picked-up order → "Exchange"
    (`/dashboard/invoices/<id>/exchange` = the New order screen in exchange mode: Gives back → Items → Review). NEVER in
    Restaurant mode (restaurants give a FREE ORDER instead: "+ New order" → discount "Free order" = items + delivery $0, owners;
    the cost counts as a loss in Step 15/16 profit reports). Within `shops.exchange_days` of `stage_at` (Settings → Taking
    orders; empty = no limit). `order_exchange(order, data)` (members, right exchange): returned pieces (≤ line quantity −
    `order_items.exchanged_qty`) back in stock unless damaged (reason `order_exchange`); credit per piece = unit price ×
    (subtotal − discount + tva_added) / subtotal; new items through place_order shop mode → a NEW order, source `exchange`,
    `exchange_of`, `exchange_credit`, same customer / address / method; credit off the items (discount), then off the
    exchange delivery fee, the rest = `refund_owed`. Earns no loyalty; can't be edited. Rules `lib/orders/exchange.ts`
    (unit-tested). Fixes (migration 20270103170000): returned pieces go back in stock only when the EXCHANGE order is done
    (delivered / picked up AND paid; `order_exchange_lines.restocked_at`, trigger `private.exchange_settle`); the exchange order
    cancelled / refused / returned = undone (exchanged_qty back, out of stock again if restocked, history line); ONE open
    exchange per order (P0010 `exchange_open`, `exchangeOpen`). Its discount shows as "Exchange credit (KF-0012)" (Live panel,
    invoice, receipt: `ReceiptOrder.exchangeOf`).
  - **Refunds + exchange display (migration 20270103180000):** screens show the FULL credit "Exchange credit (KF-0012)
    −$19" + "Exchange delivery $3" (`orders.exchange_fee` = fee as typed; `totalsView` in `lib/orders/exchange.ts`) — the DB
    keeps discount ≤ items and the rest off the fee. Exchange review tick box "No refund allowed" (`p_data.no_refund`): a
    cheaper exchange = no refund_owed, the difference in `orders.exchange_kept` (**Step 15/16: income / profit**). Refunds are
    WHISH ONLY: `refund_sent(order, note)` (members, right refund) → `order_refunds` row (amount, method whish, who), 
    `orders.refunded` += amount, refund_owed cleared, history. `RefundBox` (`components/backoffice/refund-box.tsx`) on the Live
    panel + invoice page; receipt lists refund owed / refunded / kept. **Step 15/16 read order_refunds as money going out.**
  - **Fix round S12-1 (migrations 20270103190000 / 191000 / 192000):** phone auto-fill = latest order WITH an address
    (+ "Use this address" list, "New address"); New order + Edit share `DISCOUNT_MODES` (Free order = owners, every shop
    type); WhatsApp `{items}` ends with money lines (`itemsText(lines, money)`) that add up to the total; kitchen "Changed"
    = items only (`private.kitchen_text` = `kitchenChangeText`); back-office payment words = `shopPaymentText` (counter:
    "Paid in cash at the counter" / "Paid by Whish", total 0 = "Nothing to pay"), change = `changeText` ($ or LBP);
    no name = "Walk-in customer"; shop-entered orders: "From: … · entered by the shop · no rewards" + "Shop note"; free
    orders "Free order −$X" (`totalsView().free`); history "Waiting for the extra $X".
- **Fix round S12-2 (migrations 20270103200000 + 201000):** an order that ends (cancelled / refused / returned) with
    money received gets `refund_owed` = what the shop holds (paid: total + refund owed; else paid_amount + a paid deposit
    when the SHOP cancels; refused / returned keep the deposit = deposit_kept) — trigger `private.refund_on_end`, history
    "Refund owed $X (money already received)". Exchange money back waits in `orders.exchange_refund` and opens as
    refund_owed only when the exchange is picked up / delivered (`orders_zz_exchange_refund_open`, runs after
    sync_stage); undone = nothing owed. Edit Review = `editReview()` (same `whishDue` as the panel). `changedLine()`.
- Payment methods = ONE list `PAYMENT_METHODS` (`lib/checkout/payment.ts`) + the DB check; no Card yet.
- **Live sound:** rings when the NEWEST new order / Whish screenshot time moves on (`LiveNeeds.latest`), not only
  when a count grows; the sound is woken up again when the screen comes back (phones put it to sleep).
- Making someone a shop owner (until shop sign-up exists):
  `supabase/snippets/make_shop_owner.sql` (email typed there, never in code).
  Re-running `seed.sql` removes the demo shops' members → run it again.

- **Step 13 = invoices (13.1 done):** ONE builder `buildInvoice(raw)` (`lib/invoices/invoice.ts`, pure, unit-tested: lines add
    up to the total; `InvoiceRaw` = a FIXED field list, never costs / profit) → `InvoiceA4` / `GiftSlip`
    (`components/invoices/invoice-a4.tsx`, Kefada KF-0005 layout, palette via `invoiceColors()` 4.5:1, theme fonts, logical CSS,
    print page `invoicepage` A4 margin 0). Data for members `getInvoiceData` (`lib/invoices/data.ts`); sheets
    `/dashboard/invoices/<id>/print|gift` (`lib/invoices/sheet.tsx`; restaurants → their 80 mm receipt = the invoice, no policy).
    Words `invoiceWords(lang)` (`lib/invoices/words.ts`; Arabic in 13.6). Settings → Invoices → "Your invoice": tagline
    (= shops.tagline), `shops.invoice_policy` {en,ar,fr} ≤ 1200 (null = `builtPolicy()`: the shop's `policy_text` — even with the checkout tick box off — + "Exchanges within N days of delivery."; shown in the box, editable; "Use my policy text again" = null), `invoice_show_codes`, live preview
    (`sampleInvoice`). Rights: every invoice action has its OWN name in `private.can` / `can()`: invoice_settings_view,
    invoice_settings_edit (owners for now, like Settings), invoice_share, invoice_print, invoice_download, email_resend
    (members). Any new action later = its own name, no new owner/staff decision.
  - **13.2 PDFs:** `/dashboard/invoices/<id>/pdf` (?kind=gift; restaurants = the 80 mm receipt `ReceiptSheet`, `components/invoices/receipt-80.tsx`),
    right invoice_download. `lib/invoices/pdf.ts`: headless Chrome (`puppeteer-core`; Vercel/AWS = `@sparticuz/chromium`, this computer =
    `PDF_CHROME_PATH` or the installed Chrome / Edge) opens `/render/invoice/<id>?k=<signed 2-min token>` (`render-token.ts`; the page
    loads with the admin client `render-data.ts`; refused = 404, and the maker prints only a page with `[data-pdf]`). Cache = PRIVATE
    bucket `invoices` (no policies, server only) `<shop>/<order>/<kind>-<fingerprint>.pdf`; fingerprint = sha256 of EVERYTHING drawn
    (`pdf-key.ts`, unit-tested: any change = a new PDF; bump `PDF_LAYOUT_VERSION` when the drawing changes); older files deleted.
    Reserved: render, invoice, invoices.
  - **13.3 private link:** `<shop>/invoice/<token>` (`app/[slug]/invoice/[token]`, noindex, no referrer; + `/pdf`). `orders.invoice_token`
    (48 hex, members read it); SERVER-ONLY `invoice_open(token, ip)` (rate limit `invoice` 60/10 min, active shops, never table
    rounds) → `openInvoice()` (`lib/invoices/public.ts`) → same data / PDF cache as the back office. FULL invoice (no masking), so the
    link only goes to the customer. Phone screens: `FitSheet` (CSS zoom). Back office "Send invoice on WhatsApp" (order's language,
    `invoiceShareText`, `lib/invoices/share.ts`) or "Copy invoice link" without a phone (`ShareInvoice`, right invoice_share).
    "Invoice" link on the tracking page (track_view) and My account (account_view). Table bills have no invoice link yet.
  - **13.4 packing slips:** `/dashboard/live/packing?ids=a,b,c` (≤ 200, own shop, RLS; right `packing_print` = its own name, members)
    → `PackingSlip` (invoice-a4.tsx): ship to, Delivery / Pickup, pieces, gift wrap / gift slip reminders, shop note (`orders.notes`),
    tick box + code (always shown) + options + quantity per line, "Packed by". NEVER prices: it draws only `packingLines()` (no price
    fields, unit-tested). One A4 page per order (`.invoice-page + .invoice-page` page break). Buttons: Live panel "Packing slip" and
    the bulk bar "Packing slips (N)" ONLY in the Confirmed column (Ready and later = already packed), + always on the full
    invoice page (reprint); never in Restaurant mode. Data `lib/invoices/packing-data.ts`.
  - **13.5 invoice email (migration 20270105120000):** the SAME outbox: event `order.confirmed` (to `orders.customer_email`),
    queued by trigger `private.enqueue_order_confirmed` when an order leaves unconfirmed (website) or is inserted pending / paid
    (shop-entered, counter); never table rounds. `claim_notifications` takes due rows (`next_attempt_at`, < 4 tries); server-only
    `notification_sent(id)` (history "Invoice emailed to …") / `notification_failed(id, error, final)` (back-off 1 / 10 / 60 min, then
    failed; final = cancelled order / suspended shop). Email = `buildInvoiceEmail` (`lib/invoices/invoice-email.ts`, from the invoice
    VIEW so it matches the PDF; words `invoiceDoc.email`) + `invoiceMailFor` (`invoice-email-data.ts`: PDF attached — restaurants the
    receipt —, tracking / invoice / My account links; no PDF = sent without). Sent by `processOutbox`; `kickOutbox()` (≤ every 10 s)
    runs it after Live polls / actions and new orders. `email_resend(order)` (members, right email_resend) → `InvoiceMail` line on
    the Live panel + invoice page. `orders.email_status` = the shop alert only. Test addresses (example.com, .test…) are never
    really emailed (`isTestAddress`); without RESEND_API_KEY everything lands in the dev inbox (attachments too).
    Fix (migration 20270105130000): the trigger also fires on `customer_email` when the email is ADDED in the same save
    (order_create adds it right after the insert); an email added / corrected later never sends by itself (Resend).
  - **13.6 Arabic:** invoice, gift slip, 80 mm receipt and the email follow the ORDER's language (`customer_language`, else the
    shop's default): `invoiceWords(lang)` (`lib/invoices/words.ts`) = EN from en.ts + a built-in AR set with the SAME keys
    (unit-tested), incl. payment words (`invoicePayment`), TVA label (`invoiceTvaLabel`) and receipt words (`W.receipt`). Values
    inside Arabic sentences are wrapped in first-strong isolates (U+2068…U+2069) so "$23.00" never flips. `dir` rtl + logical
    CSS; owner / customer texts get `dir="auto"` (one `<p>` per policy line); no letter-spacing / italics in Arabic. Font: Noto
    Naskh Arabic (`lib/invoices/fonts.ts`, no next/font fallback) listed AFTER the theme font BY NAME (`'Manrope'`, never
    `var(--font-…)`, whose Arial fallback would catch Arabic on Windows). The packing slip stays English (for packers).
    `ReceiptOrder.lang / paymentMethod`. PDF_LAYOUT_VERSION 2. Owner texts stay as typed (ownerText; `invoice_policy.ar` used).
  - **13.6 demo:** glow-demo has an Arabic GIFT order with an email (gift wrap + message; its invoice email is queued) and an
    `invoice_policy` in en + ar; the seed's last table lists one `invoice_link` per demo shop. `npm run demo:photos` also draws
    each demo shop's LOGO (initials circle) when missing.
  - **S13-1:** the private invoice link is checked in `proxy.ts` (`gateInvoice`, `lib/invoices/gate.ts`) BEFORE the page streams
    → real 404 / 429 statuses; the page reads the result from the `x-sf-invoice` header (stripped from requests; one
    invoice_open try per visit). Its frame ("Invoice GLOD-0013", Download PDF) follows the order's language + dir; the
    floating WhatsApp hides there. The DEFAULT gift wrap fee line is translated (`feeLabel`); owner labels stay as typed.

- **Step 14 = Customers (14.1 done, migration 20270106100000):** `shop_customers` (one PERSON per shop: private `note`,
    `linked_to` = head of a linked group, 14.2) + `shop_customer_keys` (person ↔ phone record `customers` or email
    account `customer_accounts`; made by triggers on their insert, so nothing to set up) + `customer_history` (who changed
    what). No direct access: functions only. NUMBERS ARE NEVER STORED: `private.customer_orders` / `customer_rows` work them
    out live from the orders (an order belongs to its email account's person, else its phone's; closed table bills = one
    order for the earning account). Counted = not cancelled / refused / returned; **exchange orders never count as an order**,
    their money back (refund owed / refunded / exchange_refund) lowers total spent. Phones of a group = its phone records +
    the phones on its orders. `customers_find(shop, q, filters, sort, offset, limit)` (filters ready / kind new|returning /
    quiet 60 days / refused elsewhere / area / source; sorts last / spent / orders / rewards), `customer_view(person)`,
    `customer_note_save` (≤ 2000, history line), `customer_of_order` ("Customer page" link on the invoice page). Search =
    `private.search_norm` = `normalizeSearch()` (same test cases). Without `customers_contact_view` phone / email come
    masked (`private.mask_phone` "70 ••• 456"). Rights (own names, every member for now): customers_view,
    customers_contact_view, customers_export, customer_note_edit, customer_link, customer_block, back_in_stock_view,
    settings_search. Pages `/dashboard/customers` (filters in the address, `lib/customers/filters.ts`, Load more) and
    `/dashboard/customers/<person>` (WhatsApp, "+ New order for this customer" = `/dashboard/live/new?phone=…` → the phone
    lookup fills the rest, rewards card with the SAME History / Adjust windows as Settings → Loyalty, private note,
    addresses, every order with Invoice + Private link, history). Data `lib/customers/data.ts`.
  - **14.2 link + export (migration 20270106110000):** `customer_link(person, other)` / `customer_unlink(person)` (right
    customer_link; same shop only, one level: every record's `linked_to` = the head). A group holds AT MOST ONE email account
    (P0010 `two_accounts`); the group with the email account stays the head; notes are joined on the head; history lines.
    Unlinking a head hands the group (+ note) to the oldest other record. `customer_links(person)` = the group's records +
    "Maybe the same person" (same phone on their orders, or same name; max 5) — NEVER linked automatically. Customer page
    box `CustomerLinks` (asks inside the page; search "Link with another customer"). `customers_export(shop, q, filters,
    sort)` (right customers_export, max 5000) writes ONE shop-level `customer_history` line (person_id null) "Exported N
    customers"; `customers_exports(shop)` = last 20 ("Export history" on the list). Both list + export use
    `private.customers_query`; the page list never carries notes. CSV `/dashboard/customers/export?<same filters>` =
    `customersCsv` (`lib/customers/csv.ts`): without customers_contact_view the Phone / Email COLUMNS are left out.
  - **14.3 blocking (migration 20270106120000):** `shop_customers.blocked_at / blocked_reason (3–200) / blocked_by`; a
    GROUP is blocked when ANY of its records is (`private.group_block`, so link / unlink never loses a block).
    `customer_block(person, reason)` / `customer_unblock` (right customer_block, history lines), `customer_status(person)`
    (block + times refused HERE → "Refused 3× at your shop — block?" hint from 3). Trigger `orders_zb_blocked_customer`
    (BEFORE INSERT / UPDATE OF customer_id, account_id, only while the order is being placed: `created_at >= now()`)
    refuses source website / table from a blocked phone OR email account (P0010 `customer_blocked` → the neutral "We
    can't take this order online. Please contact the shop on WhatsApp." — never says blocked); shop-entered orders and
    staff table rounds (`app.staff_round`) are allowed. `customer_lookup` returns `blocked` + `person` → red
    "Blocked: <reason>" chip on + New order (links to the customer); list chip "Blocked" (customers_find rows `blocked`).
    **Fix (migration 20270106125000):** a block covers EVERY phone + email shown on the customer's page: `customer_block`
    saves the group's phones / emails (`private.group_contacts`: records + their orders) in `blocked_phones / blocked_emails`;
    `private.group_block` also counts a customer whose phone record / email account is in such a list (checkout,
    list, + New order, customer page); Unblock from either page lifts it (`private.group_blockers`).
  - **14.4 back in stock (migration 20270106130000):** `shops.back_in_stock_on` (owners, default OFF; Settings → Taking
    orders; never Restaurant mode = `private.back_in_stock_live`). OFF = button hidden, new requests refused, lists empty —
    requests KEPT. `stock_waits` (item + option or any option, +961 phone, account when signed in on that device, language,
    60 days; ONE open per item + option + phone; no direct access). SERVER-ONLY `stock_wait_add` (admin client,
    `askBackInStockAction` in `app/[slug]/p/[productId]/actions.ts`; honeypot; limits `stock_ip` 60/h, `stock_phone`
    10/day via `private.hit_key`; only when `private.wait_in_stock` is false). Item page `BackInStock`
    (`soldOutChoices` in `lib/storefront/back-in-stock.ts`: counted stock 0 only, never deals; all options sold out → "any"
    first; a quiet link while other options can be bought). Back office (right back_in_stock_view): `/dashboard/back-in-stock`
    (`stock_waits_list`: back first with WhatsApp (`backInStockMessage`, EN/AR, `lib/stock/waits.ts`) + "Notified"
    (`stock_wait_notified`) + "Email them" (`stock_wait_email` → outbox event `stock.back`: `order_id` null +
    `wait_id`; sent by processOutbox, skipped when sold out again / shop suspended), then "Still sold out"), notice on Home +
    Live (`stock_waits_back`, `BackInStockNotice`), link from Inventory, "Waiting for" on the customer page (`customer_waits`).
  - **14.5 settings search (no migration):** "Search settings" box in the computer SIDEBAR above Home (every dashboard
    page, `AppShell search`, dark `variant="sidebar"`); on a phone on Settings home + every section page (right
    settings_search). ONE list `lib/settings/search-registry.ts`: cards (SectionCard ids) + fields, title = an en.ts PATH,
    EN + AR keywords, `owner` (staff never see it), `only` restaurant / shop. Every kit field (TextField / Toggle / Choice /
    Field) in the settings files carries `find="<id>"` (or `find={null}` = found through its card) → `data-find`; a NEW
    settings field needs its find + a registry entry (tests/settings-search.test.ts fails otherwise). Matching
    `lib/settings/search.ts` (normalizeSearch, word starts, typos 1–2 letters). `?find=<id>` → `FindHighlighter` opens the
    hidden tab panel(s), scrolls, highlights (`.bo-find`), focuses; a field not on screen (switch off) → its card.
    "/" focuses the box, Esc clears / closes, "Recently opened" (localStorage `bo:settings-recent`, 5).
  - **S14-1 (migration 20270107100000):** Customers search also takes an order number ("GLOD-0015" exactly, "0015" / "#15");
    customer history lines name records by the FULL phone (`private.local_phone` "70 111 014"). Customer actions (note, link,
    unlink, block, unblock, loyalty adjust) call `refresh()` from next/cache (Next 16: the page updates in the same reply —
    don't rely on router.refresh() after an action). Settings search: "&" = "and", punctuation ignored (`words()`); phones get
    a 🔍 in the top bar (`AppShell` search screen, `variant="sheet"`); computers unchanged. CSV phones = `phonesCell`
    (" +961 70 111 014": a leading space keeps Excel from reading "+…" as a formula).

## Notifications

How it works:
1. A new order is inserted → trigger `private.enqueue_order_created()` adds
   one `notification_outbox` row per enabled channel + recipient, in the
   SAME transaction (no order can be missed).
   - email: one row per address in `shop_notification_settings.order_emails`
     (if `email_enabled`)
   - push: one row per `device_push_tokens` row of a shop member (if
     `push_enabled`; off for now)
2. After checkout, `after()` runs `processOutbox()` (`lib/notifications/outbox.ts`)
   in the background — never slows down or breaks the checkout.
3. `processOutbox` calls `claim_notifications()` (service_role only; SKIP
   LOCKED, so no double sends), sends, then marks rows `sent`, back to
   `pending` (retry) or `failed` after 3 attempts (`last_error` saved).
4. Email follows **`EMAIL_MODE`** (`lib/notifications/email-mode.ts`, unit-tested): `inbox` (default: never sent, dev
   inbox only), `resend-test` (Resend from onboarding@resend.dev, ALWAYS to `EMAIL_TEST_TO`, subject "[to <recipient>]",
   + a dev inbox copy), `live` (production only, real APP_URL, verified `RESEND_FROM_EMAIL`; skips example.com…). A broken
   setup stops the server at start (`instrumentation.ts`); the dev inbox page shows the mode. Resend refusals go to
   `last_error` (Live: "Email failed: <Resend's message>", `emailErrorText`). Push: stub in `lib/notifications/push.ts`.

Server-only secrets: `SUPABASE_SECRET_KEY` (admin client
`lib/supabase/admin.ts`, bypasses RLS — only for the notification sender,
the checkout's `place_order` call and the review page's `review_order` / `submit_review`), `RESEND_API_KEY`, `CHECKOUT_FORM_SECRET`
(optional). Never `NEXT_PUBLIC_`.

Plan (no redesign needed):
- **Web push (PWA):** service worker + VAPID keys; save the browser
  subscription in `device_push_tokens` (platform `web`); implement `sendPush`.
- **Native app push:** the app saves its FCM/APNs (or Expo) token in
  `device_push_tokens` (platform `ios`/`android`); `sendPush` sends via
  FCM/APNs; delete tokens the provider reports as invalid.
- **Scheduled retries:** run `processOutbox()` on a cron (e.g. every minute)
  so failed sends retry without waiting for the next order.
- New event types (e.g. `order.status_changed`, customer emails) = new
  `event_type` value + template; same outbox.

## Known risks / later

- **Refusal-list abuse:** a shop could mark fake "refused" orders to make a
  phone number look risky everywhere. Plan: in `get_phone_risk`, count
  refusals only from **distinct shops**, and only for orders **older than
  24h** (so a just-created fake order doesn't count).
- **Order spam:** done in Step 6 (server-only place_order, honeypot,
  4-second token, per-shop limits). Still missing: a per-IP limit.
- **Phone lookups:** any member of an active shop can call `get_phone_risk`
  for any number. Add per-user rate limiting before launch.
- **Never pre-fill customer details by phone on public pages:** `customers`
  stores names/addresses; showing them to anyone who types a phone number
  would leak personal data.
- **No shop sign-up yet:** shops/owners are created by admin SQL for now
  (`supabase/snippets/make_shop_owner.sql`).
- **Password reset emails** need Supabase → Authentication → URL
  Configuration: Site URL = APP_URL and `<APP_URL>/auth/confirm` in Redirect
  URLs (localhost now, the real domain at launch). Supabase's built-in email
  sender is rate-limited; set up custom SMTP before launch.
- **Imports (Step 20):** `display_number` accepts imported numbers like
  OLD-0001, but imported orders still take the next `order_number`; the
  import step must decide how old numbers and statuses are inserted (the
  status guard only allows unconfirmed/pending on insert).
- **Stock back for deleted options:** if an option is deleted, its order
  lines lose `variant_id`; cancelling such an order can't return that stock.
- **Photos:** `product-photos` and `shop-assets` buckets are set up. The shop
  page doesn't switch photos per option value yet (Step 10).
- **Unsaved-changes warning** covers tab close and in-app links, not the
  browser's Back button.
- **Before going live:** remove or protect the `/health` page.
- **Outbox retries run after a checkout and on Live polls** (`kickOutbox`); a cron would also cover quiet hours.
- **DB error messages are English only** (place_order); translate later by
  mapping them to error codes.

## Commands

- `npm run dev` — start the dev server at http://localhost:3000
- `npm run build` — production build (also catches type errors)
- `npm run lint` — check code style
- `npm test` — unit tests (`tests/*.test.ts`, run with tsx + node:test:
  palettes/contrast, sections, theme form, language)

## Rules (always follow)

1. **The user is a beginner.** Before each step, explain simply what you are
   about to do and why, then do it.
2. **One feature at a time.** Build one feature, check it works, commit it,
   then move to the next. Don't start features that weren't asked for.
3. **Never put secret keys in code.** Secrets go in `.env.local` (ignored by
   git). List each variable name, with no real value, in `.env.example`.
   Only variables prefixed `NEXT_PUBLIC_` reach the browser — never give that
   prefix to a secret (e.g. the Supabase service-role key).
4. **All branding lives in `config/brand.ts`.** Never hard-code the product
   name, tagline, logo path or brand colors anywhere else — import `brand`
   from `@/config/brand` instead. The logo image file is in `public/`.
5. **Never put the brand name in database table or column names.** Use
   generic names like `shops`, `products`, `orders`.

@AGENTS.md
