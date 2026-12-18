-- =====================================================================
-- Starter data (run AFTER all migrations, in the Supabase SQL Editor).
--
--   1. Shop categories for the mall directory (safe to re-run).
--   2. FIVE demo shops, one per theme, each with mixed items:
--        kefada-demo  Atelier  clothes, supplements, toys (the original demo)
--        glow-demo    Glow     beauty: shades with colour dots, perfume
--        pulse-demo   Pulse    electronics: flash deal, specs
--        menu-demo    Menu     restaurant: add-ons, meal deal, time slots, dine-in
--        (Step 11 D: glow-demo + menu-demo each have 2 approved reviews + 1 delivered order to review)
--        (Step 12: both have orders the shop entered — WhatsApp / Instagram / Phone — and a counter sale;
--         glow-demo has an open EXCHANGE, menu-demo a FREE order)
--        bloom-demo   Bloom    gifts: gift wrap, occasions
--        (Loyalty: menu-demo = Stamp card + Spin the wheel, glow-demo = Points + Scratch card,
--         with demo customers that already have rewards)
--      Each one has filled page sections. Photos: run `npm run demo:photos`
--      afterwards (drawn placeholder photos for items + sections).
--
-- SAFETY: this file ONLY deletes / changes the 5 demo shops above
-- (by their exact addresses). Every other shop (your real shops) is never
-- touched — a check at the end stops everything if that ever changed.
--
-- Safe to re-run: it deletes the demo shops first (with their products,
-- customers, orders AND MEMBERS), then recreates them. Afterwards, run
-- supabase/snippets/make_shop_owner.sql again to get back in.
-- =====================================================================

-- ---------- 1. Shop categories ----------
insert into public.shop_categories (slug, name, sort_order) values
  ('fashion',        'Fashion & Clothing',   1),
  ('kids-toys',      'Kids & Toys',          2),
  ('health-beauty',  'Health & Beauty',      3),
  ('supplements',    'Sports & Supplements', 4),
  ('electronics',    'Electronics',          5),
  ('home',           'Home & Kitchen',       6),
  ('food',           'Food & Sweets',        7),
  ('accessories',    'Accessories & Gifts',  8),
  ('other',          'Other',                99)
on conflict (slug) do update
  set name = excluded.name, sort_order = excluded.sort_order;

-- Remember how many OTHER shops exist, to prove at the end nothing else changed.
create or replace function pg_temp.others_fingerprint() returns text language sql stable as $$
  select md5(coalesce((select string_agg(to_jsonb(s)::text, '|' order by s.id) from public.shops s
                        where s.slug not in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo')), '')
             || coalesce((select string_agg(to_jsonb(p)::text, '|' order by p.id) from public.products p
                          join public.shops s on s.id = p.shop_id
                          where s.slug not in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo')), ''))
$$;
drop table if exists pg_temp.seed_guard;
create temp table seed_guard as select pg_temp.others_fingerprint() as fp;

-- ---------- 2. Demo shops (ONLY these 5 addresses) ----------
delete from public.shops where slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo');

-- Small helpers for this file only (pg_temp = gone when the session ends).
create or replace function pg_temp.l(p text) returns jsonb language sql immutable
as $$ select jsonb_build_object('en', p) $$;

create or replace function pg_temp.sec(p_id text, p_type text, p_content jsonb) returns jsonb language sql immutable
as $$ select jsonb_build_object('id', p_id, 'type', p_type, 'visible', true, 'content', p_content) $$;

-- One demo shop with friendly defaults; returns its id.
create or replace function pg_temp.demo_shop(
  p_slug text, p_name text, p_category text, p_theme text, p_palette text, p_type text,
  p_tagline text, p_hero text, p_about text, p_instagram text
) returns uuid language plpgsql as $$
declare v uuid;
begin
  if p_slug not in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo') then
    raise exception 'seed: % is not a demo shop', p_slug;
  end if;
  insert into public.shops (
    name, slug, description, category_id, whatsapp_number, is_listed, plan,
    delivery_on, delivery_mode, delivery_fixed, free_delivery_on, free_delivery_above,
    delivery_note, description_on, policy_on, policy_text, low_stock_at,
    instagram, tagline, hero_text, reviews_on, reviews_need_approval,
    theme, theme_settings, shop_type, about_text, address_text, call_number,
    hours, lbp_on, lbp_rate
  )
  select p_name, p_slug, left(p_tagline || ' A demo shop.', 160), c.id, '+96170000000', true, 'free',
         true, 'fixed', 4.00, true, 60.00,
         'Delivery in 2–3 working days.', true, true,
         'Exchanges within 3 days with the receipt. Sale items are final.', 3,
         p_instagram, p_tagline, p_hero, true, true,
         p_theme, jsonb_build_object('palette', p_palette), p_type, pg_temp.l(p_about),
         pg_temp.l('Hamra Street, Beirut'), '+9611123456',
         '{"mon": {"open": true, "from": "09:00", "to": "19:00"}, "tue": {"open": true, "from": "09:00", "to": "19:00"},
           "wed": {"open": true, "from": "09:00", "to": "19:00"}, "thu": {"open": true, "from": "09:00", "to": "19:00"},
           "fri": {"open": true, "from": "09:00", "to": "19:00"}, "sat": {"open": true, "from": "10:00", "to": "16:00"},
           "sun": {"open": false}}'::jsonb,
         true, 89500
  from public.shop_categories c where c.slug = p_category
  returning id into v;
  update public.shop_private_settings set invoice_prefix = upper(left(replace(p_slug, '-demo', ''), 3)) || 'D'
   where shop_id = v;
  return v;
end $$;

-- One item with 0 or 1 option type; returns its id.
--   p_values / p_stocks / p_swatches / p_prices: one entry per option value
create or replace function pg_temp.demo_item(
  p_shop uuid, p_name text, p_desc text, p_price numeric, p_sale numeric, p_stock int,
  p_collection text, p_categories text[], p_age interval,
  p_option text default null, p_values text[] default null, p_stocks int[] default null,
  p_swatches text[] default null, p_prices numeric[] default null,
  p_brand text default null, p_cost numeric default null
) returns uuid language plpgsql as $$
declare v_prod uuid; v_type uuid; i int;
begin
  insert into public.products (shop_id, name, description, price, sale_price, stock, collection, categories,
                               brand, created_at, details)
  values (p_shop, p_name, p_desc, p_price, p_sale, case when p_option is null then p_stock end,
          p_collection, p_categories, p_brand, now() - p_age, '[]'::jsonb)
  returning id into v_prod;
  if p_cost is not null then
    insert into public.product_costs (shop_id, product_id, wholesale_price) values (p_shop, v_prod, p_cost);
  end if;
  if p_option is not null then
    insert into public.product_option_types (shop_id, product_id, position, name)
    values (p_shop, v_prod, 1, p_option) returning id into v_type;
    for i in 1 .. array_length(p_values, 1) loop
      insert into public.product_option_values (shop_id, product_id, option_type_id, value, position, swatch)
      values (p_shop, v_prod, v_type, p_values[i], i, p_swatches[i]);
    end loop;
    insert into public.product_variants (shop_id, product_id, value1_id, label, stock, price_override, sort_order)
    select p_shop, v_prod, ov.id, ov.value, p_stocks[ov.position], p_prices[ov.position], ov.position
    from public.product_option_values ov where ov.option_type_id = v_type;
  end if;
  return v_prod;
end $$;

-- Catalog lists (Settings) from the items' own collections / categories.
create or replace function pg_temp.demo_labels(p_shop uuid) returns void language sql as $$
  insert into public.shop_catalog_labels (shop_id, kind, name, position)
  select p_shop, 'collection', c, row_number() over (order by c)
  from (select distinct collection c from public.products where shop_id = p_shop and collection is not null) x;
  insert into public.shop_catalog_labels (shop_id, kind, name, position)
  select p_shop, 'category', c, row_number() over (order by c)
  from (select distinct unnest(categories) c from public.products where shop_id = p_shop) x;
$$;

-- Page sections, checked with the same rules as the editor's save.
create or replace function pg_temp.demo_sections(p_shop uuid, p jsonb) returns void language plpgsql as $$
declare v_problem text := private.sections_problem(p_shop, p);
begin
  if v_problem is not null then raise exception 'seed sections: %', v_problem; end if;
  update public.shops set sections = p where id = p_shop;
end $$;

-- ===================== kefada-demo · Atelier =====================
do $$
declare
  v_shop  uuid;
  v_prod  uuid;
  v_type  uuid;
  v_type2 uuid;
begin
  v_shop := pg_temp.demo_shop('kefada-demo', 'Kefada Demo', 'other', 'atelier', 'ivory-rust', 'kids',
    'Everything for kids & families.', 'Everything for kids & families — delivered across Lebanon.',
    'A small family shop in Beirut. We pick every piece ourselves and deliver all over Lebanon, cash on delivery.',
    'kefada.demo');
  update public.shops set delivery_mode = 'governorate', reviews_on = false where id = v_shop;
  update public.shop_private_settings set invoice_prefix = 'KF', initial_investment = 1000 where shop_id = v_shop;

  -- Delivery per governorate: Beirut $3, Mount Lebanon $4, Akkar not
  -- available (empty fee), everywhere else $5.
  insert into public.shop_delivery_fees (shop_id, governorate, fee)
  select v_shop, g.name,
         case g.name when 'Beirut' then 3 when 'Mount Lebanon' then 4 when 'Akkar' then null else 5 end
  from public.lebanon_governorates g;

  -- Cotton T-Shirt: Size, on sale ($12 → $10), 6Y sold out
  v_prod := pg_temp.demo_item(v_shop, 'Cotton T-Shirt', 'Soft 100% cotton kids tee.', 12, 10, null,
    'Summer 2026', '{Boys,Girls}', interval '40 days', 'Size', '{2Y,4Y,6Y}', '{5,8,0}', null, null, null, 5);
  update public.products set code = 'TS-1001' where id = v_prod;

  -- Whey Protein 1kg: Flavor (one costs more), brand, weight, expiry
  v_prod := pg_temp.demo_item(v_shop, 'Whey Protein 1kg', 'Whey protein powder, 33 servings.', 35, null, null,
    'Fitness', '{Supplements,Sports}', interval '30 days', 'Flavor', '{Chocolate,Vanilla,"Cookies & Cream"}',
    '{10,3,2}', null, '{null,null,38}', 'NutriMax', 20);
  update public.products set code = 'WP-2001', weight = '1 kg', expiry_date = date '2027-06-30' where id = v_prod;

  -- Building Blocks Set: no options, stock on the item
  v_prod := pg_temp.demo_item(v_shop, 'Building Blocks Set', '120-piece building blocks set, ages 4+.', 25, null, 4,
    'Toys', '{Kids,Gifts}', interval '5 days', null, null, null, null, null, null, 12);
  update public.products set code = 'TY-3001', barcode = '5901234123457' where id = v_prod;

  -- Kids Hoodie: TWO options, Color × Size (Red/M and Navy/L sold out)
  insert into public.products (shop_id, name, description, price, code, collection, categories, created_at)
  values (v_shop, 'Kids Hoodie', 'Warm fleece hoodie with a front pocket.', 22.00,
          'HD-4001', 'Winter 2026', '{Boys,Girls}', now() - interval '2 days')
  returning id into v_prod;
  insert into public.product_option_types (shop_id, product_id, position, name)
  values (v_shop, v_prod, 1, 'Color') returning id into v_type;
  insert into public.product_option_types (shop_id, product_id, position, name)
  values (v_shop, v_prod, 2, 'Size') returning id into v_type2;
  insert into public.product_option_values (shop_id, product_id, option_type_id, value, position, swatch)
  values (v_shop, v_prod, v_type, 'Red', 1, '#C0392B'), (v_shop, v_prod, v_type, 'Navy', 2, '#1F2A44'),
         (v_shop, v_prod, v_type2, 'S', 1, null), (v_shop, v_prod, v_type2, 'M', 2, null), (v_shop, v_prod, v_type2, 'L', 3, null);
  insert into public.product_variants (shop_id, product_id, value1_id, value2_id, label, stock, sort_order)
  select v_shop, v_prod, c.id, s.id, c.value || ' / ' || s.value,
         case c.value || '/' || s.value
           when 'Red/S' then 2 when 'Red/M' then 0 when 'Red/L' then 3
           when 'Navy/S' then 4 when 'Navy/M' then 1 else 0 end,
         c.position * 10 + s.position
  from public.product_option_values c, public.product_option_values s
  where c.option_type_id = v_type and s.option_type_id = v_type2;

  perform pg_temp.demo_item(v_shop, 'Linen Summer Dress', 'Light linen dress with a tie belt.', 28, null, null,
    'Summer 2026', '{Girls}', interval '1 day', 'Size', '{4Y,6Y,8Y}', '{3,4,2}');
  perform pg_temp.demo_item(v_shop, 'Denim Jacket', 'Classic washed denim, unisex.', 34, 27, null,
    'Winter 2026', '{Boys,Girls}', interval '60 days', 'Size', '{4Y,6Y,8Y}', '{2,0,5}');
  update public.products set sale_ends_at = now() + interval '5 days' where shop_id = v_shop and name = 'Denim Jacket';

  perform pg_temp.demo_labels(v_shop);
  insert into public.shop_option_presets (shop_id, name, "values", position) values
    (v_shop, 'Size', array['2Y', '4Y', '6Y', 'S', 'M', 'L'], 1),
    (v_shop, 'Flavor', array['Chocolate', 'Vanilla', 'Cookies & Cream'], 2),
    (v_shop, 'Color', array['Red', 'Navy', 'Black', 'White'], 3);

  perform pg_temp.demo_sections(v_shop, jsonb_build_array(
    pg_temp.sec('announce', 'announcement', jsonb_build_object('speed', 'normal', 'texts',
      jsonb_build_array(pg_temp.l('Free delivery above $60'), pg_temp.l('Cash on delivery all over Lebanon')))),
    pg_temp.sec('circles', 'highlights', jsonb_build_object('auto_new', true, 'auto_sale', true, 'items', jsonb_build_array(
      jsonb_build_object('title', pg_temp.l('Summer'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Summer 2026')),
      jsonb_build_object('title', pg_temp.l('Toys'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Toys'))))),
    pg_temp.sec('hero', 'hero', jsonb_build_object('photo', null, 'label', pg_temp.l('New season'),
      'headline', pg_temp.l('Soft basics for busy little days'), 'button', pg_temp.l('Shop summer'),
      'target', jsonb_build_object('to', 'collection', 'collection', 'Summer 2026'))),
    pg_temp.sec('tiles', 'category_tiles', jsonb_build_object('title', pg_temp.l('Shop by category'), 'tiles', jsonb_build_array(
      jsonb_build_object('label', pg_temp.l('Boys'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Boys')),
      jsonb_build_object('label', pg_temp.l('Girls'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Girls')),
      jsonb_build_object('label', pg_temp.l('Gifts'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Gifts'))))),
    pg_temp.sec('row-new', 'product_row', jsonb_build_object('title', pg_temp.l('Just in'), 'source', 'new', 'count', 8, 'layout', 'scroll', 'autoplay', true)),
    pg_temp.sec('lookbook', 'lookbook', jsonb_build_object('title', pg_temp.l('The summer edit'), 'items', jsonb_build_array(
      jsonb_build_object('title', pg_temp.l('Beach day'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Summer 2026')),
      jsonb_build_object('title', pg_temp.l('Cosy nights'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Winter 2026'))))),
    pg_temp.sec('trust', 'trust_badges', jsonb_build_object('badges', jsonb_build_array('cod', 'all_governorates', 'exchange'), 'custom', '[]'::jsonb)),
    pg_temp.sec('about', 'about', jsonb_build_object('title', pg_temp.l('Our story'))),
    pg_temp.sec('contact', 'contact', jsonb_build_object('title', pg_temp.l('Visit us'))),
    pg_temp.sec('footer', 'footer_links', jsonb_build_object('links', jsonb_build_array(
      jsonb_build_object('label', pg_temp.l('Delivery & returns'), 'target', jsonb_build_object('to', 'page', 'page', 'policy')))))
  ));
end $$;

-- ===================== glow-demo · Glow (beauty) =====================
do $$
declare v_shop uuid; v_prod uuid;
begin
  v_shop := pg_temp.demo_shop('glow-demo', 'Glow Beauty Demo', 'health-beauty', 'glow', 'rose', 'beauty',
    'Makeup, skincare & perfume.', 'Your glow, delivered.',
    'Original makeup and skincare, picked for Lebanese weather. Ask us on WhatsApp to find your shade.',
    'glow.demo');
  update public.shops set gift_wrap_on = true, gift_wrap_price = 2, gift_message_on = true where id = v_shop;

  perform pg_temp.demo_item(v_shop, 'Velvet Matte Lipstick', 'Long-lasting matte colour, 8 hours.', 14, null, null,
    'Lips', '{Makeup}', interval '3 days', 'Shade', '{Rosewood,Coral,Berry,Nude}', '{6,4,0,8}',
    '{#A0525C,#F27F6C,#7B2346,#C99A86}', null, 'Lumi', 6);
  v_prod := pg_temp.demo_item(v_shop, 'Hydrating Face Serum 30ml', 'Hyaluronic acid serum for all skin types.', 24, 19, 12,
    'Skincare', '{Skincare}', interval '45 days', null, null, null, null, null, 'Lumi', 9);
  update public.products set sale_ends_at = now() + interval '2 days', weight = '30 ml' where id = v_prod;
  perform pg_temp.demo_item(v_shop, 'Eau de Parfum', 'Warm vanilla and amber.', 45, null, null,
    'Perfume', '{Perfume}', interval '20 days', 'Size', '{50ml,100ml}', '{5,3}', null, '{null,65}', 'Maison L', 22);
  perform pg_temp.demo_item(v_shop, 'Makeup Brush Set', '8 soft brushes in a travel pouch.', 18, null, 7,
    'Tools', '{Makeup,Gifts}', interval '1 day');
  perform pg_temp.demo_item(v_shop, 'Skin Tint Foundation', 'Light coverage with SPF 20.', 22, null, null,
    'Face', '{Makeup}', interval '10 days', 'Shade', '{Fair,Light,Medium,Tan}', '{3,5,5,2}',
    '{#F1D3BC,#E3B796,#C68E67,#9A6440}', null, 'Lumi', 10);
  perform pg_temp.demo_labels(v_shop);

  perform pg_temp.demo_sections(v_shop, jsonb_build_array(
    pg_temp.sec('announce', 'announcement', jsonb_build_object('speed', 'slow', 'texts',
      jsonb_build_array(pg_temp.l('100% original products'), pg_temp.l('Free gift wrap on request')))),
    pg_temp.sec('hero', 'hero', jsonb_build_object('photo', null, 'label', pg_temp.l('New shades'),
      'headline', pg_temp.l('Find the lipstick made for you'), 'button', pg_temp.l('See lips'),
      'target', jsonb_build_object('to', 'collection', 'collection', 'Lips'))),
    pg_temp.sec('shades', 'shade_finder', jsonb_build_object('title', pg_temp.l('Find your shade'), 'option_name', 'Shade')),
    pg_temp.sec('row-skin', 'product_row', jsonb_build_object('title', pg_temp.l('Skincare'), 'source', 'collection',
      'collection', 'Skincare', 'count', 8, 'layout', 'grid', 'autoplay', false)),
    pg_temp.sec('row-new', 'product_row', jsonb_build_object('title', pg_temp.l('New in'), 'source', 'new', 'count', 8, 'layout', 'scroll', 'autoplay', true)),
    pg_temp.sec('promo', 'promo_banner', jsonb_build_object('text', pg_temp.l('Perfume week: the 100ml bottle is back'),
      'button', pg_temp.l('Shop perfume'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Perfume'))),
    pg_temp.sec('trust', 'trust_badges', jsonb_build_object('badges', jsonb_build_array('original', 'cod', 'gift_wrap'), 'custom', '[]'::jsonb)),
    pg_temp.sec('about', 'about', jsonb_build_object('title', pg_temp.l('About us'))),
    pg_temp.sec('contact', 'contact', jsonb_build_object('title', pg_temp.l('Contact')))
  ));
end $$;

-- ===================== pulse-demo · Pulse (electronics) =====================
do $$
declare v_shop uuid; v_prod uuid;
begin
  v_shop := pg_temp.demo_shop('pulse-demo', 'Pulse Tech Demo', 'electronics', 'pulse', 'neon-night', 'electronics',
    'Gadgets & accessories.', 'Tech that keeps up with you.',
    'Chargers, audio and smart gadgets with a real warranty. Tested before delivery.',
    'pulse.demo');

  v_prod := pg_temp.demo_item(v_shop, 'Smart Watch S2', 'Heart rate, sleep and 7-day battery.', 79, 59, 6,
    'Wearables', '{Watches}', interval '15 days', null, null, null, null, null, 'Voltix', 40);
  update public.products set sale_ends_at = now() + interval '20 hours',
         details = '[{"label": {"en": "Battery"}, "value": {"en": "7 days"}}, {"label": {"en": "Water"}, "value": {"en": "IP68"}}]'::jsonb
   where id = v_prod;
  perform pg_temp.demo_item(v_shop, 'Wireless Earbuds', 'Noise cancelling, 30 h with the case.', 49, null, null,
    'Audio', '{Audio}', interval '2 days', 'Color', '{Black,White,Lime}', '{9,4,0}',
    '{#111111,#F2F2F2,#C6FF3D}', null, 'Voltix', 25);
  perform pg_temp.demo_item(v_shop, 'Fast Charger 20W', 'USB-C power adapter for phones and tablets.', 15, null, 25,
    'Charging', '{Chargers}', interval '50 days', null, null, null, null, null, 'Voltix', 6);
  perform pg_temp.demo_item(v_shop, 'Power Bank', 'Slim power bank with two ports.', 29, null, null,
    'Charging', '{Chargers}', interval '8 days', 'Capacity', '{10000mAh,20000mAh}', '{7,3}', null, '{null,39}', 'Voltix', 14);
  perform pg_temp.demo_item(v_shop, 'Gaming Mouse', 'RGB, 6 buttons, 16000 DPI.', 25, null, 2,
    'Gaming', '{Gaming}', interval '1 day');
  perform pg_temp.demo_labels(v_shop);

  perform pg_temp.demo_sections(v_shop, jsonb_build_array(
    pg_temp.sec('announce', 'announcement', jsonb_build_object('speed', 'fast', 'texts',
      jsonb_build_array(pg_temp.l('1-year warranty on every gadget'), pg_temp.l('Delivery in 24 h in Beirut')))),
    pg_temp.sec('hero', 'hero', jsonb_build_object('photo', null, 'label', pg_temp.l('Just dropped'),
      'headline', pg_temp.l('Wireless. Fast. Yours.'), 'button', pg_temp.l('See audio'),
      'target', jsonb_build_object('to', 'collection', 'collection', 'Audio'))),
    pg_temp.sec('deal', 'flash_deal', jsonb_build_object('title', pg_temp.l('Flash deal'),
      'product_id', (select id::text from public.products where shop_id = v_shop and name = 'Smart Watch S2'))),
    pg_temp.sec('tiles', 'category_tiles', jsonb_build_object('title', pg_temp.l('Shop by type'), 'tiles', jsonb_build_array(
      jsonb_build_object('label', pg_temp.l('Audio'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Audio')),
      jsonb_build_object('label', pg_temp.l('Chargers'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Chargers')),
      jsonb_build_object('label', pg_temp.l('Gaming'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Gaming')),
      jsonb_build_object('label', pg_temp.l('Watches'), 'photo', null, 'target', jsonb_build_object('to', 'category', 'category', 'Watches'))))),
    pg_temp.sec('row-new', 'product_row', jsonb_build_object('title', pg_temp.l('New arrivals'), 'source', 'new', 'count', 8, 'layout', 'scroll', 'autoplay', true)),
    pg_temp.sec('steps', 'steps', jsonb_build_object('title', pg_temp.l('How it works'), 'steps', jsonb_build_array(
      pg_temp.l('Order on the site'), pg_temp.l('We confirm on WhatsApp'), pg_temp.l('Pay cash when it arrives')))),
    pg_temp.sec('trust', 'trust_badges', jsonb_build_object('badges', jsonb_build_array('warranty', 'original', 'cod', 'all_governorates'), 'custom', '[]'::jsonb)),
    pg_temp.sec('about', 'about', jsonb_build_object('title', pg_temp.l('About'))),
    pg_temp.sec('contact', 'contact', jsonb_build_object('title', pg_temp.l('Contact')))
  ));
end $$;

-- ===================== menu-demo · Menu (restaurant) =====================
-- Restaurant mode switched on, with every feature filled so it can be
-- tried: lunch + dinner hours, add-on groups (a required sauce), leave-out
-- lists, kitchen notes, badges, a breakfast-hours dish, a dish sold out
-- today, "Goes well with", "Complete your meal", a 3-step meal deal,
-- order for later (time slots), dine-in (needs "Allow dine-in without a
-- table QR" until table links exist) and 4 own delivery areas.
do $$
declare
  v_shop uuid;
  v_burger uuid; v_shawarma uuid; v_falafel uuid; v_halloumi uuid; v_zaatar uuid; v_foul uuid;
  v_fries uuid; v_kunafa uuid; v_lemon uuid; v_cola uuid; v_ayran uuid; v_meal uuid;
  v_sauce uuid; v_extras uuid; v_step uuid;
begin
  v_shop := pg_temp.demo_shop('menu-demo', 'Menu Bites Demo', 'food', 'menu', 'tomato', 'restaurant',
    'Burgers, wraps & manakeesh.', 'Hot, fresh and fast.',
    'Burgers, wraps, manakeesh and sweets made fresh every day in Achrafieh. Order for delivery, pick it up, or eat with us.',
    'menu.demo');
  update public.shops set pickup_on = true, pickup_note = 'Pick up from our counter in Achrafieh.',
         day_choice_on = false, day_max_ahead = 2, landmark_on = true,
         -- Own delivery areas (below) instead of governorates.
         delivery_mode = 'areas', delivery_fixed = 3, free_delivery_on = true, free_delivery_above = 25,
         maps_url = 'https://maps.google.com/?q=Achrafieh+Beirut',
         filters = '[{"kind": "category"}]'::jsonb,
         -- Lunch + dinner, every day (two time ranges).
         hours = (select jsonb_object_agg(d, '{"open": true, "from": "08:00", "to": "15:30", "from2": "17:00", "to2": "23:30"}'::jsonb)
                  from unnest(array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) d)
   where id = v_shop;

  -- ---- delivery areas (own areas, different fees) ----
  insert into public.shop_delivery_areas (shop_id, name, fee, min_order, free_over, extra_minutes, position) values
    (v_shop, pg_temp.l('Hamra'), 2, null, null, 0, 1),
    (v_shop, pg_temp.l('Ras Beirut'), 2.5, null, null, 0, 2),
    (v_shop, pg_temp.l('Achrafieh'), 3, null, 25, 0, 3),
    (v_shop, pg_temp.l('Verdun'), 3.5, 15, null, 10, 4);

  -- ---- items (category = the menu tab) ----
  v_burger   := pg_temp.demo_item(v_shop, 'Classic Burger', 'Beef patty, lettuce, tomato and pickles in a soft bun.', 7.5, null, null, 'Burgers', '{Burgers}', interval '30 days');
  v_shawarma := pg_temp.demo_item(v_shop, 'Chicken Shawarma Wrap', 'Garlic sauce, pickles and fries inside.', 6, null, null,
    'Wraps', '{Wraps}', interval '30 days', 'Size', '{Regular,Large}', '{null,null}', null, '{null,8}');
  v_falafel  := pg_temp.demo_item(v_shop, 'Falafel Wrap', 'Crispy falafel, tahini, tomato, parsley and pickles.', 4.5, null, null, 'Wraps', '{Wraps}', interval '30 days');
  v_halloumi := pg_temp.demo_item(v_shop, 'Halloumi Manakeesh', 'Halloumi, tomato and mint on fresh dough.', 4, null, null, 'Manakeesh', '{Manakeesh}', interval '30 days');
  v_zaatar   := pg_temp.demo_item(v_shop, 'Zaatar Manakeesh', 'Classic zaatar and olive oil.', 2.5, null, null, 'Manakeesh', '{Manakeesh}', interval '30 days');
  v_foul     := pg_temp.demo_item(v_shop, 'Breakfast Foul Plate', 'Fava beans, lemon, garlic and olive oil, with bread.', 5, null, null, 'Breakfast', '{Breakfast}', interval '10 days');
  v_fries    := pg_temp.demo_item(v_shop, 'Fries', 'Golden and crispy, lightly salted.', 2.5, null, null, 'Sides', '{Sides}', interval '30 days');
  v_kunafa   := pg_temp.demo_item(v_shop, 'Kunafa Box', 'Warm kunafa with ashta, for sharing.', 12, null, null,
    'Sweets', '{Sweets}', interval '6 days', 'Box size', '{Small,Medium,Large}', '{null,null,null}', null, '{null,18,25}');
  v_lemon    := pg_temp.demo_item(v_shop, 'Lemon Mint Juice', 'Freshly squeezed, no sugar added.', 3, 2.5, null, 'Drinks', '{Drinks}', interval '1 day');
  v_cola     := pg_temp.demo_item(v_shop, 'Cola', 'Chilled can, 330 ml.', 1.5, null, null, 'Drinks', '{Drinks}', interval '30 days');
  v_ayran    := pg_temp.demo_item(v_shop, 'Ayran', 'Cold salted yoghurt drink.', 1.5, null, null, 'Drinks', '{Drinks}', interval '30 days');

  update public.products set sort_order = x.o * 10
  from (values (v_burger, 1), (v_shawarma, 2), (v_falafel, 3), (v_halloumi, 4), (v_zaatar, 5), (v_foul, 6),
               (v_fries, 7), (v_kunafa, 8), (v_lemon, 9), (v_cola, 10), (v_ayran, 11)) x(id, o)
  where products.id = x.id;

  update public.products set dish_badges = '{halal,chefs_pick}', calories = 650, kitchen_note_on = true,
         leave_out = '[{"en": "Onions"}, {"en": "Pickles"}, {"en": "Tomato"}]'
   where id = v_burger;
  update public.products set dish_badges = '{halal}', spicy = 1, kitchen_note_on = true,
         leave_out = '[{"en": "Garlic sauce"}, {"en": "Pickles"}, {"en": "Fries"}]'
   where id = v_shawarma;
  update public.products set dish_badges = '{vegetarian,vegan}', leave_out = '[{"en": "Tahini"}, {"en": "Pickles"}, {"en": "Tomato"}]'
   where id = v_falafel;
  update public.products set dish_badges = '{vegetarian}', serves = 1 where id = v_halloumi;
  update public.products set dish_badges = '{vegan,sesame}' where id = v_zaatar;
  -- Breakfast only (shown with "Available 7:00–11:30" outside those hours).
  update public.products set dish_badges = '{vegan}', avail_from = '07:00', avail_to = '11:30', avail_mode = 'show' where id = v_foul;
  update public.products set dish_badges = '{nuts,chefs_pick}', serves = 4 where id = v_kunafa;
  -- Sold out today: back at the next opening.
  update public.products set sold_out_until = private.next_opening((select hours from public.shops where id = v_shop), now()) where id = v_ayran;
  -- "Available for" example (10b+): the sharing box is delivery only.
  update public.products set order_types = array['delivery'] where id = v_kunafa;
  -- "Goes well with" (same shop).
  update public.products set goes_with = array[v_fries, v_cola, v_lemon] where id in (v_burger, v_shawarma, v_falafel);
  update public.products set goes_with = array[v_lemon, v_ayran] where id in (v_halloumi, v_zaatar);

  -- ---- add-on groups ----
  insert into public.addon_groups (shop_id, name, required, min_choices, max_choices, position)
  values (v_shop, pg_temp.l('Choose your sauce'), true, 1, 1, 1) returning id into v_sauce;
  insert into public.addon_options (shop_id, group_id, name, price, position) values
    (v_shop, v_sauce, pg_temp.l('Garlic'), 0, 1), (v_shop, v_sauce, pg_temp.l('Ketchup'), 0, 2),
    (v_shop, v_sauce, pg_temp.l('BBQ'), 0, 3), (v_shop, v_sauce, pg_temp.l('Spicy mayo'), 0.5, 4);
  insert into public.addon_groups (shop_id, name, required, min_choices, max_choices, position)
  values (v_shop, pg_temp.l('Extras'), false, 0, 3, 2) returning id into v_extras;
  insert into public.addon_options (shop_id, group_id, name, price, position, sold_out_until) values
    (v_shop, v_extras, pg_temp.l('Extra cheese'), 1, 1, null), (v_shop, v_extras, pg_temp.l('Jalapeños'), 0.5, 2, null),
    (v_shop, v_extras, pg_temp.l('Fried egg'), 1.25, 3, null),
    (v_shop, v_extras, pg_temp.l('Bacon'), 2, 4, private.next_opening((select hours from public.shops where id = v_shop), now()));
  -- Owner-only costs (profit later; never shown to staff or customers).
  insert into public.addon_option_costs (option_id, shop_id, cost)
  select id, v_shop, round(price * 0.3, 2) from public.addon_options where group_id = v_extras;
  insert into public.product_addon_groups (shop_id, product_id, group_id, position) values
    (v_shop, v_burger, v_sauce, 1), (v_shop, v_burger, v_extras, 2),
    (v_shop, v_shawarma, v_extras, 1), (v_shop, v_fries, v_sauce, 1);

  -- ---- meal deal: 3 steps ----
  insert into public.products (shop_id, name, description, price, kind, collection, categories, sort_order, created_at, details)
  values (v_shop, 'Burger Meal', 'A burger or wrap, fries and a drink.', 10.5, 'deal', 'Meal deals', '{}', 0, now() - interval '5 days', '[]'::jsonb)
  returning id into v_meal;
  insert into public.deal_steps (shop_id, deal_id, name, position) values (v_shop, v_meal, pg_temp.l('Choose your main'), 1) returning id into v_step;
  insert into public.deal_step_items (shop_id, step_id, product_id, upgrade_price, position) values
    (v_shop, v_step, v_falafel, 0, 1), (v_shop, v_step, v_burger, 1.5, 2);
  insert into public.deal_steps (shop_id, deal_id, name, position) values (v_shop, v_meal, pg_temp.l('Choose your side'), 2) returning id into v_step;
  insert into public.deal_step_items (shop_id, step_id, product_id, upgrade_price, position) values (v_shop, v_step, v_fries, 0, 1);
  insert into public.deal_steps (shop_id, deal_id, name, position) values (v_shop, v_meal, pg_temp.l('Choose your drink'), 3) returning id into v_step;
  insert into public.deal_step_items (shop_id, step_id, product_id, upgrade_price, position) values
    (v_shop, v_step, v_cola, 0, 1), (v_shop, v_step, v_ayran, 0, 2), (v_shop, v_step, v_lemon, 1, 3);

  perform pg_temp.demo_labels(v_shop);
  -- Menu tabs in this order.
  update public.shop_catalog_labels l set position = x.o
  from (values ('Burgers', 1), ('Wraps', 2), ('Manakeesh', 3), ('Breakfast', 4), ('Sides', 5), ('Sweets', 6), ('Drinks', 7)) x(n, o)
  where l.shop_id = v_shop and l.kind = 'category' and l.name = x.n;

  -- Live → Orders: our own drivers (Out for delivery).
  update public.shops set delivery_by = 'own' where id = v_shop;

  -- ---- Restaurant settings: every feature on ----
  update public.shop_restaurant_settings
     set restaurant_on = true, addons_on = true, badges_on = true, upsells_on = true, deals_on = true,
         hours_ordering_on = true, closed_mode = 'later', later_on = true, slot_minutes = 30, slot_max_orders = 3,
         prep_min = 15, prep_max = 25, dine_in_on = true, kitchen_sound_on = true, book_button_on = true,
         kitchen_screen_on = true,
         cart_upsell = array[v_fries, v_cola, v_lemon, v_kunafa]
   where shop_id = v_shop;

  perform pg_temp.demo_sections(v_shop, jsonb_build_array(
    pg_temp.sec('announce', 'announcement', jsonb_build_object('speed', 'normal', 'texts',
      jsonb_build_array(pg_temp.l('Free delivery from $25'), pg_temp.l('Order now or for later')))),
    pg_temp.sec('hero', 'hero', jsonb_build_object('photo', null, 'label', pg_temp.l('Today'),
      'headline', pg_temp.l('Hot food, straight from the kitchen'), 'button', pg_temp.l('See the menu'),
      'target', jsonb_build_object('to', 'page', 'page', 'all'))),
    pg_temp.sec('specials', 'specials', jsonb_build_object('title', null)),
    pg_temp.sec('menu', 'all_items', jsonb_build_object('title', pg_temp.l('Our menu'), 'per_load', 24)),
    pg_temp.sec('trust', 'trust_badges', jsonb_build_object('badges', jsonb_build_array('cod'), 'custom',
      jsonb_build_array(pg_temp.l('Made fresh daily'), pg_temp.l('Halal')))),
    pg_temp.sec('about', 'about', jsonb_build_object('title', pg_temp.l('Our kitchen'))),
    pg_temp.sec('contact', 'contact', jsonb_build_object('title', pg_temp.l('Find us')))
  ));
end $$;

-- ---- menu-demo: tables T1–T8 + an open bill on T5 + a round waiting for an OK on T3 (Part B) ----
do $$
declare
  v_shop uuid := (select id from public.shops where slug = 'menu-demo');
  r      jsonb;
  v_bill uuid;
  v_r1   uuid;
  item   text := 'select id from public.products where shop_id = $1 and name = $2';
  f      uuid; h uuid; c uuid; l uuid;
begin
  insert into public.shop_tables (shop_id, name, seats, zone, position)
  select v_shop, 'T' || g, case when g <= 4 then 2 else 4 end, case when g <= 4 then 'Terrace' else 'Inside' end, g
  from generate_series(1, 8) g;
  execute item into f using v_shop, 'Falafel Wrap';
  execute item into h using v_shop, 'Halloumi Manakeesh';
  execute item into c using v_shop, 'Cola';
  execute item into l using v_shop, 'Lemon Mint Juice';
  -- The demo rounds are placed even when the restaurant is closed right now.
  update public.shop_restaurant_settings set hours_ordering_on = false where shop_id = v_shop;

  -- T5, phone A (demo device): round 1 (already served), round 2 (in the kitchen).
  r := public.place_order('menu-demo', 'Rami', '', 'dine_in', null, null, null, null, null, null, null,
    jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 2),
                      jsonb_build_object('product_id', c, 'variant_id', null, 'quantity', 2)), false,
    jsonb_build_object('table_code', (select code from public.shop_tables where shop_id = v_shop and name = 'T5'), 'device', repeat('a1', 16)));
  v_bill := (r -> 'table' ->> 'bill_id')::uuid;
  v_r1 := (r ->> 'order_id')::uuid;
  update public.table_bill_devices set status = 'approved', approved_at = now() where bill_id = v_bill;
  update public.orders set status = 'pending' where id = v_r1;
  update public.orders set kitchen_state = 'done', created_at = now() - interval '35 minutes' where id = v_r1;
  update public.table_bills set opened_at = now() - interval '35 minutes' where id = v_bill;
  r := public.place_order('menu-demo', 'Rami', '', 'dine_in', null, null, null, null, null, null, null,
    jsonb_build_array(jsonb_build_object('product_id', h, 'variant_id', null, 'quantity', 1),
                      jsonb_build_object('product_id', l, 'variant_id', null, 'quantity', 1)), false,
    jsonb_build_object('table_code', (select code from public.shop_tables where shop_id = v_shop and name = 'T5'),
                       'device', repeat('a1', 16), 'bill_id', v_bill));

  -- Two delivery orders for Live: one new (to confirm), one already in the kitchen.
  r := public.place_order('menu-demo', 'Omar', '70222001', 'delivery', null, null, null, null, 'Bliss Street', null, null,
    jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 3)), true,
    jsonb_build_object('area_id', (select id from public.shop_delivery_areas where shop_id = v_shop and visible order by position limit 1)));
  r := public.place_order('menu-demo', 'Lina', '70222002', 'delivery', null, null, null, null, 'Makdessi Street', null, null,
    jsonb_build_array(jsonb_build_object('product_id', h, 'variant_id', null, 'quantity', 2),
                      jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 1)), true,
    jsonb_build_object('area_id', (select id from public.shop_delivery_areas where shop_id = v_shop and visible order by position limit 1)));
  update public.orders set status = 'pending', prep_minutes = 20, ready_at = now() + interval '15 minutes' where id = (r ->> 'order_id')::uuid;

  -- Step 11 D: three delivered orders (own driver = paid): two with an approved review
  -- (one with the owner's reply), Nour's ready to review.
  declare
    x record;
  begin
    for x in select * from (values
      ('Rami Khoury', '70222003', 5, 'Hot, fresh and on time. The wrap was perfect.', 'Thank you Rami, see you soon!', 3),
      ('Joelle',      '70222004', 4, 'Tasty food, the delivery took a bit longer than said.', null, 5),
      ('Nour Saad',   '70222005', null, null, null, 0)
    ) as v(name, phone, stars, txt, reply, days)
    loop
      r := public.place_order('menu-demo', x.name, x.phone, 'delivery', null, null, null, null, 'Hamra Street', null, null,
        jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 2),
                          jsonb_build_object('product_id', c, 'variant_id', null, 'quantity', 1)), true,
        jsonb_build_object('area_id', (select id from public.shop_delivery_areas where shop_id = v_shop and visible order by position limit 1)));
      update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid;
      update public.orders set status = 'paid' where id = (r ->> 'order_id')::uuid;   -- → delivered
      update public.orders set created_at = now() - make_interval(days => x.days, hours => 2) where id = (r ->> 'order_id')::uuid;
      if x.stars is not null then
        insert into public.order_reviews (shop_id, order_id, stars, text, name_shown, status, decided_at, reply, replied_at, created_at)
        values (v_shop, (r ->> 'order_id')::uuid, x.stars, x.txt, private.short_name(x.name), 'approved', now(),
                x.reply, case when x.reply is not null then now() end, now() - make_interval(days => x.days - 1));
        insert into public.order_review_items (review_id, shop_id, product_id, thumb)
        select id, v_shop, f, 'up' from public.order_reviews where order_id = (r ->> 'order_id')::uuid;
      end if;
    end loop;
  end;

  -- T3, phone B: a first round waiting for a staff OK (cancelled by itself after 15 min).
  r := public.place_order('menu-demo', 'Maya', '', 'dine_in', null, null, null, null, null, null, null,
    jsonb_build_array(jsonb_build_object('product_id', h, 'variant_id', null, 'quantity', 1)), false,
    jsonb_build_object('table_code', (select code from public.shop_tables where shop_id = v_shop and name = 'T3'), 'device', repeat('b2', 16)));

  update public.shop_restaurant_settings set hours_ordering_on = true where shop_id = v_shop;
end $$;

-- ---- glow-demo: Live → Orders with a delivery company, orders in every column ----
-- (Stages are set directly here, as the platform; staff move them with buttons.)
do $$
declare
  v_shop  uuid := (select id from public.shops where slug = 'glow-demo');
  v_serum uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Hydrating Face Serum 30ml');
  v_brush uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Makeup Brush Set');
  v_kef   uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'kefada-demo') and name = 'Building Blocks Set');
  r       jsonb;
  o       record;
begin
  update public.shops set pickup_on = true, pickup_note = 'Pick up from our studio in Achrafieh.', delivery_by = 'company',
         whish_on = true, whish_items_only = true, whish_name = 'Glow Beauty Demo', whish_number = '+96170000000', whish_minutes = 30,
         whish_note = 'Write your order number in the Whish note.' where id = v_shop;
  update public.shop_private_settings set deposit_on = true, deposit_type = 'fixed', deposit_amount = 5,
         deposit_instructions = 'Send it on Whish to 70 000 000 (Glow Beauty Demo).' where shop_id = v_shop;

  -- A phone that refused an order at ANOTHER demo shop 3 days ago → "Refused 1× elsewhere" on glow-demo.
  r := public.place_order('kefada-demo', 'Rita', '70999001', 'delivery', 'Beirut', 'Beirut', 'Hamra', null, 'Street 9', null, null,
    jsonb_build_array(jsonb_build_object('product_id', v_kef, 'variant_id', null, 'quantity', 1)), true, '{}'::jsonb);
  update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid;
  update public.orders set status = 'refused' where id = (r ->> 'order_id')::uuid;
  update public.orders set created_at = now() - interval '3 days' where id = (r ->> 'order_id')::uuid;

  -- who · phone · method · item · qty · where it is now
  for o in select * from (values
    ('Lara',  '70111001', 'delivery', v_serum, 1, 'new',        30),
    ('Rita',  '70999001', 'delivery', v_brush, 1, 'new',        12),
    ('Nour',  '71111003', 'pickup',   v_serum, 2, 'new',         5),
    ('Hadi',  '76111004', 'delivery', v_serum, 1, 'confirmed',  95),
    ('Sara',  '78111005', 'delivery', v_brush, 1, 'confirmed',  80),
    ('Joe',   '79111006', 'delivery', v_serum, 1, 'ready',     150),
    ('Mira',  '81111007', 'pickup',   v_brush, 1, 'ready',     140),
    ('Karim', '03111008', 'delivery', v_serum, 1, 'in_transit', 240),
    ('Dana',  '70111009', 'delivery', v_brush, 1, 'in_transit', 230),
    ('Tony',  '70111010', 'delivery', v_serum, 1, 'delivered', 300),
    ('Rana',  '71111011', 'pickup',   v_brush, 1, 'picked_up', 200)
  ) as x(name, phone, method, product, qty, stage, minutes)
  loop
    r := public.place_order('glow-demo', o.name, o.phone, o.method,
      case when o.method = 'delivery' then 'Beirut' end, case when o.method = 'delivery' then 'Beirut' end,
      case when o.method = 'delivery' then 'Achrafieh' end, null, case when o.method = 'delivery' then 'Street 1' end, null, null,
      jsonb_build_array(jsonb_build_object('product_id', o.product, 'variant_id', null, 'quantity', o.qty)), true, '{}'::jsonb);
    update public.orders set created_at = now() - make_interval(mins => o.minutes) where id = (r ->> 'order_id')::uuid;
    if o.stage <> 'new' then
      update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid; -- → confirmed
    end if;
    if o.stage = 'picked_up' then
      update public.orders set status = 'paid' where id = (r ->> 'order_id')::uuid;   -- → picked up
    elsif o.stage in ('ready', 'in_transit', 'delivered') then
      update public.orders set stage = 'ready' where id = (r ->> 'order_id')::uuid;
      if o.stage <> 'ready' then
        update public.orders set stage = 'in_transit' where id = (r ->> 'order_id')::uuid;
      end if;
      if o.stage = 'delivered' then
        -- Delivered by the company, cash still with them (paid later with "Mark paid").
        update public.orders set stage = 'delivered' where id = (r ->> 'order_id')::uuid;
      end if;
    end if;
    if o.name = 'Hadi' then
      -- A deposit asked from this customer (not paid yet).
      update public.orders set deposit_status = 'requested', deposit_amount = 5 where id = (r ->> 'order_id')::uuid;
    end if;
  end loop;

  -- A Whish order that wasn't paid in time (Arabic customer): "Whish · overdue".
  r := public.place_order_pay('whish', 'glow-demo', 'Maya', '70111012', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 4', null, null,
    jsonb_build_array(jsonb_build_object('product_id', v_serum, 'variant_id', null, 'quantity', 1)), true, '{"language": "ar"}'::jsonb);
  update public.orders set created_at = now() - interval '45 minutes', whish_due_at = now() - interval '15 minutes', customer_language = 'ar'
   where id = (r ->> 'order_id')::uuid;

  -- Step 13.6: a GIFT order in Arabic with an email: gift wrap + message (→ the gift slip), the invoice + receipt + email
  -- in Arabic, right to left. Confirmed → its "Order confirmed" email is queued (example address: never really sent;
  -- in development it lands in the dev inbox).
  r := public.place_order('glow-demo', 'نادين', '70111013', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 5', null, null,
    jsonb_build_array(jsonb_build_object('product_id', v_serum, 'variant_id', null, 'quantity', 1)), true,
    jsonb_build_object('language', 'ar', 'gift_wrap', true, 'gift_message', 'عيد ميلاد سعيد يا ريم!'));
  perform private.set_order_email((r ->> 'order_id')::uuid, 'nadine@example.com');
  update public.orders set created_at = now() - interval '35 minutes', customer_language = 'ar' where id = (r ->> 'order_id')::uuid;
  update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid; -- → confirmed

  -- Step 13.6: the invoice's own policy in English AND Arabic (the other demo shops build it from their policy text).
  update public.shops
     set invoice_policy = jsonb_build_object(
           'en', 'Exchanges within 3 days of delivery, unused and in the original packaging. Sale items are final.',
           'ar', 'الاستبدال خلال 3 أيام من التوصيل، غير مستعمل وبتغليفه الأصلي. القطع المخفّضة لا تُستبدل.')
   where id = v_shop;

  -- Step 11 B1: two delivery companies; the orders on the way went out in hand-over #1
  -- (with tracking numbers); Tony's cash is still with City Express.
  -- Step 11 B3: City Express charges $3 a delivery and $2 a returned parcel; Fast Lane
  -- has no fee saved (= the delivery fee the customer paid).
  insert into public.delivery_companies (shop_id, name, phone, note, position, fee_delivery, fee_return) values
    (v_shop, 'City Express', '01 555 100', 'Picks up at 4 pm', 1, 3, 2),
    (v_shop, 'Fast Lane Delivery', '01 555 200', null, 2, null, null);
  insert into public.order_handovers (shop_id, number, kind, company_id, partner_name, created_at)
  values (v_shop, 1, 'company', (select id from public.delivery_companies where shop_id = v_shop and name = 'City Express'), 'City Express', now() - interval '4 hours');
  update public.orders ord
     set company_id = (select id from public.delivery_companies where shop_id = v_shop and name = 'City Express'),
         handover_id = (select id from public.order_handovers where shop_id = v_shop and number = 1),
         tracking_number = 'CE-' || (1000 + ord.order_number)
   where ord.shop_id = v_shop and ord.stage in ('in_transit', 'delivered');

  -- A Whish order already PAID, now with the company: its "On its way" message says
  -- "Already paid — nothing to pay on delivery."
  r := public.place_order_pay('whish', 'glow-demo', 'Zeina', '70111013', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 5', null, null,
    jsonb_build_array(jsonb_build_object('product_id', v_brush, 'variant_id', null, 'quantity', 1)), true, '{}'::jsonb);
  update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid;
  perform set_config('app.keep_stage', 'on', true);
  update public.orders set status = 'paid', whish_status = 'received' where id = (r ->> 'order_id')::uuid;
  perform set_config('app.keep_stage', '', true);
  update public.orders
     set stage = 'in_transit', created_at = now() - interval '3 hours',
         company_id = (select id from public.delivery_companies where shop_id = v_shop and name = 'City Express'),
         handover_id = (select id from public.order_handovers where shop_id = v_shop and number = 1),
         tracking_number = 'CE-2001'
   where id = (r ->> 'order_id')::uuid;

  -- Step 11 B3: every City Express order is open on its balance with the $3 fee
  -- (Tony = due to the shop; Zeina, already paid by Whish = the shop owes the fee).
  update public.orders
     set balance_open = true, company_fee = 3
   where shop_id = v_shop and company_id is not null;

  -- Step 11 D: two older picked-up orders with an approved review (one with the owner's
  -- reply). Tony's delivered order above is ready to review.
  for o in select * from (values
    ('Lea Haddad', '70111014', v_serum, 5, 'My skin feels so soft after a week. Will buy again!', 'Thank you Lea, so happy you love it!', 4),
    ('Nadim',      '71111015', v_brush, 4, 'Good brushes, well packed.', null, 6)
  ) as x(name, phone, product, stars, txt, reply, days)
  loop
    r := public.place_order('glow-demo', o.name, o.phone, 'pickup', null, null, null, null, null, null, null,
      jsonb_build_array(jsonb_build_object('product_id', o.product, 'variant_id', null, 'quantity', 1)), true, '{}'::jsonb);
    update public.orders set status = 'pending' where id = (r ->> 'order_id')::uuid;
    update public.orders set status = 'paid' where id = (r ->> 'order_id')::uuid;      -- → picked up
    update public.orders set created_at = now() - make_interval(days => o.days) where id = (r ->> 'order_id')::uuid;
    insert into public.order_reviews (shop_id, order_id, stars, text, name_shown, status, decided_at, reply, replied_at, created_at)
    values (v_shop, (r ->> 'order_id')::uuid, o.stars, o.txt, private.short_name(o.name), 'approved', now(),
            o.reply, case when o.reply is not null then now() end, now() - make_interval(days => o.days - 1));
    insert into public.order_review_items (review_id, shop_id, product_id, thumb)
    select id, v_shop, o.product, 'up' from public.order_reviews where order_id = (r ->> 'order_id')::uuid;
  end loop;
end $$;

-- ---- menu-demo: its own drivers (Step 11 B1) ----
insert into public.delivery_drivers (shop_id, name, phone, position)
select s.id, x.name, x.phone, x.pos
from public.shops s, (values ('Ali', '+96170333001', 1), ('Sami', '+96171333002', 2)) as x(name, phone, pos)
where s.slug = 'menu-demo';

-- ---- Step 12 demo: orders the SHOP entered ("+ New order"), a counter sale, an exchange, a free order ----
-- The seed runs as the admin (not a shop member), so it uses the same path "+ New order" uses inside:
-- place_order in SHOP MODE (one-time key in app.shop_order) → confirmed at once, source kept.
--   glow-demo: a WhatsApp delivery, an Instagram pickup, a Phone order with a $2 discount, a counter sale
--              (paid cash, picked up), and an EXCHANGE: Leila's delivered order (1 serum) → a linked
--              "Exchange of …" order (1 brush set + a $3 exchange delivery fee), still open on Live, so the
--              original invoice shows "Exchange … is still open". Her serum goes back in stock once the
--              exchange is delivered and paid.
--   menu-demo: a WhatsApp delivery, a Phone order, a counter sale (picked up) and a FREE ORDER
--              (Restaurant mode never exchanges food: everything $0, "on the house").
create or replace function pg_temp.shop_order(
  p_slug text, p_name text, p_phone text, p_method text, p_source text, p_items jsonb,
  p_place jsonb default '{}'::jsonb, p_extras jsonb default '{}'::jsonb, p_notes text default null
) returns uuid language plpgsql as $$
declare
  v_key text := encode(extensions.gen_random_bytes(16), 'hex');
  r     jsonb;
begin
  perform set_config('app.shop_order', v_key, true);
  perform set_config('app.order_payment', 'cod', true);
  r := public.place_order(p_slug, p_name, p_phone, p_method, p_place ->> 'governorate', p_place ->> 'district',
         p_place ->> 'city', null, p_place ->> 'street', null, p_notes, p_items, true,
         p_extras || jsonb_build_object('shop_order', v_key, 'source', p_source));
  perform set_config('app.shop_order', '', true);
  perform set_config('app.order_payment', '', true);
  if not coalesce((r ->> 'ok')::boolean, false) then
    raise exception 'seed: demo order refused: %', r;
  end if;
  return (r ->> 'order_id')::uuid;
end $$;

-- A counter sale: paid in cash at once (rounded up to the next $5), picked up.
create or replace function pg_temp.counter_paid(p_id uuid) returns void language plpgsql as $$
declare v_total numeric := (select total from public.orders where id = p_id);
begin
  update public.orders set status = 'paid', kitchen_state = case when kitchen_state is null then null else 'done' end,
         cash_received = ceil(v_total / 5) * 5, cash_received_lbp = 0, cash_change = ceil(v_total / 5) * 5 - v_total
   where id = p_id;
  insert into public.order_history (shop_id, order_id, text, actor_label)
  select shop_id, id, 'Paid at the counter (cash)', 'Shop' from public.orders where id = p_id;
end $$;

do $$
declare
  v_glow  uuid := (select id from public.shops where slug = 'glow-demo');
  v_menu  uuid := (select id from public.shops where slug = 'menu-demo');
  v_serum uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Hydrating Face Serum 30ml');
  v_brush uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Makeup Brush Set');
  v_area  uuid := (select id from public.shop_delivery_areas where shop_id = (select id from public.shops where slug = 'menu-demo') and visible order by position limit 1);
  f uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'menu-demo') and name = 'Falafel Wrap');
  h uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'menu-demo') and name = 'Halloumi Manakeesh');
  c uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'menu-demo') and name = 'Cola');
  beirut jsonb := '{"governorate": "Beirut", "district": "Beirut", "city": "Achrafieh", "street": "Street 7"}';
  v_id   uuid;
  v_orig public.orders%rowtype;
  v_new  public.orders%rowtype;
  v_line public.order_items%rowtype;
  v_credit numeric;
  v_disc numeric;
  v_spill numeric;
  v_feeoff numeric;
  item   jsonb;
begin
  -- ---------------- glow-demo ----------------
  -- A delivery of new stock first (the Live demo orders above sold most of it).
  update public.products set stock = stock + 10 where id in (v_serum, v_brush) and stock is not null;
  v_id := pg_temp.shop_order('glow-demo', 'Celine', '70111020', 'delivery', 'whatsapp',
            jsonb_build_array(jsonb_build_object('product_id', v_serum, 'variant_id', null, 'quantity', 1)), beirut);
  update public.orders set created_at = now() - interval '25 minutes' where id = v_id;

  v_id := pg_temp.shop_order('glow-demo', 'Yara', '71111021', 'pickup', 'instagram',
            jsonb_build_array(jsonb_build_object('product_id', v_brush, 'variant_id', null, 'quantity', 1)));
  update public.orders set created_at = now() - interval '50 minutes' where id = v_id;

  v_id := pg_temp.shop_order('glow-demo', 'Fadi', '76111022', 'delivery', 'phone',
            jsonb_build_array(jsonb_build_object('product_id', v_serum, 'variant_id', null, 'quantity', 2)), beirut,
            '{"discount": 2}'::jsonb, 'Call before coming');
  update public.orders set shop_discount = 2, created_at = now() - interval '70 minutes' where id = v_id;
  perform private.order_tva_recalc(v_id);

  v_id := pg_temp.shop_order('glow-demo', '', '', 'pickup', 'counter',
            jsonb_build_array(jsonb_build_object('product_id', v_brush, 'variant_id', null, 'quantity', 1)));
  perform pg_temp.counter_paid(v_id);
  update public.orders set created_at = now() - interval '2 hours' where id = v_id;

  -- The exchange: Leila's order, delivered + paid yesterday …
  v_id := pg_temp.shop_order('glow-demo', 'Leila', '70111023', 'delivery', 'whatsapp',
            jsonb_build_array(jsonb_build_object('product_id', v_serum, 'variant_id', null, 'quantity', 1)), beirut);
  update public.orders set status = 'paid' where id = v_id;                       -- → delivered (company cash collected)
  update public.orders set created_at = now() - interval '2 days', stage_at = now() - interval '1 day' where id = v_id;
  select * into v_orig from public.orders where id = v_id;
  select * into v_line from public.order_items where order_id = v_id limit 1;
  -- … she gives back the serum and takes the brush set (+ $3 exchange delivery fee): the same steps as order_exchange.
  v_credit := round(v_line.unit_price * (v_orig.subtotal - v_orig.discount + coalesce(v_orig.tva_added, 0)) / v_orig.subtotal, 2);
  update public.order_items set exchanged_qty = 1 where id = v_line.id;
  v_id := pg_temp.shop_order('glow-demo', 'Leila', '70111023', 'delivery', 'other',
            jsonb_build_array(jsonb_build_object('product_id', v_brush, 'variant_id', null, 'quantity', 1)), beirut,
            '{"delivery_fee": 3}'::jsonb, 'Exchange of ' || v_orig.display_number);
  select * into v_new from public.orders where id = v_id;
  v_disc := least(v_credit, v_new.subtotal);
  v_spill := v_credit - v_disc;
  v_feeoff := least(v_spill, v_new.delivery_fee);
  update public.orders
     set source = 'exchange', exchange_of = v_orig.id, exchange_credit = v_credit, discount = v_disc, shop_discount = 0,
         delivery_fee = v_new.delivery_fee - v_feeoff, exchange_fee = v_new.delivery_fee, refund_owed = nullif(round(v_spill - v_feeoff, 2), 0),
         created_at = now() - interval '3 hours'
   where id = v_id;
  perform private.order_tva_recalc(v_id);
  insert into public.order_exchange_lines (shop_id, exchange_id, order_id, line_id, quantity, damaged, credit)
  values (v_glow, v_id, v_orig.id, v_line.id, 1, false, v_credit);
  select * into v_new from public.orders where id = v_id;
  insert into public.order_history (shop_id, order_id, text, actor_label) values
    (v_glow, v_orig.id, 'Exchange → ' || v_new.display_number || ': 1 × ' || v_line.name || ' — back in stock when delivered + paid; credit $'
                        || to_char(v_credit, 'FM999990.00'), 'Shop'),
    (v_glow, v_new.id, 'Exchange of ' || v_orig.display_number || ': 1 × ' || v_line.name || ' — back in stock when delivered + paid; credit $'
                       || to_char(v_credit, 'FM999990.00') || '; customer pays $' || to_char(v_new.total, 'FM999990.00'), 'Shop');

  -- ---------------- menu-demo (Restaurant mode) ----------------
  v_id := pg_temp.shop_order('menu-demo', 'Hassan', '70222010', 'delivery', 'whatsapp',
            jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 2),
                              jsonb_build_object('product_id', c, 'variant_id', null, 'quantity', 2)),
            '{"street": "Clemenceau Street"}'::jsonb, jsonb_build_object('area_id', v_area));
  update public.orders set created_at = now() - interval '10 minutes' where id = v_id;

  v_id := pg_temp.shop_order('menu-demo', 'Rola', '71222011', 'delivery', 'phone',
            jsonb_build_array(jsonb_build_object('product_id', h, 'variant_id', null, 'quantity', 2)),
            '{"street": "Sadat Street"}'::jsonb, jsonb_build_object('area_id', v_area), 'Extra napkins please');
  update public.orders set created_at = now() - interval '18 minutes' where id = v_id;

  v_id := pg_temp.shop_order('menu-demo', '', '', 'pickup', 'counter',
            jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 1),
                              jsonb_build_object('product_id', c, 'variant_id', null, 'quantity', 1)));
  perform pg_temp.counter_paid(v_id);
  update public.orders set created_at = now() - interval '90 minutes' where id = v_id;

  -- A free order (on the house): the customer complained yesterday, the restaurant sends it again for $0.
  v_id := pg_temp.shop_order('menu-demo', 'Karim', '76222012', 'delivery', 'whatsapp',
            jsonb_build_array(jsonb_build_object('product_id', f, 'variant_id', null, 'quantity', 2)),
            '{"street": "Hamra Street"}'::jsonb, jsonb_build_object('area_id', v_area, 'delivery_fee', 0),
            'On the house — sorry about yesterday''s cold wraps');
  update public.orders set discount = subtotal, shop_discount = subtotal, created_at = now() - interval '5 minutes' where id = v_id;
  perform private.order_tva_recalc(v_id);
end $$;

-- ===================== bloom-demo · Bloom (gifts) =====================
do $$
declare v_shop uuid;
begin
  v_shop := pg_temp.demo_shop('bloom-demo', 'Bloom Gifts Demo', 'accessories', 'bloom', 'sunny', 'gifts',
    'Gifts that make people smile.', 'Little gifts, big smiles.',
    'Hand-packed gifts for birthdays, new babies and every "just because". We add your card message for free.',
    'bloom.demo');
  update public.shops set gift_wrap_on = true, gift_wrap_price = 0, gift_message_on = true,
         day_choice_on = true, day_today_until = 12, day_max_ahead = 7
   where id = v_shop;

  perform pg_temp.demo_item(v_shop, 'Teddy Bear', 'Super soft bear, 35 cm.', 18, null, null,
    'Plush', '{Birthday,"New baby"}', interval '25 days', 'Color', '{Honey,Cream,Pink}', '{5,3,6}',
    '{#C68B3E,#F3E6CF,#F4A6C0}');
  perform pg_temp.demo_item(v_shop, 'Fresh Flower Bouquet', 'Seasonal flowers, wrapped by hand.', 30, null, null,
    'Flowers', '{Birthday,"Thank you"}', interval '3 days', 'Size', '{Small,Large}', '{null,null}', null, '{null,45}');
  perform pg_temp.demo_item(v_shop, 'Scented Candle', 'Soy wax, 40 hours.', 12, null, null,
    'Home', '{"Thank you"}', interval '40 days', 'Scent', '{Vanilla,Rose,"Fresh linen"}', '{8,2,0}');
  perform pg_temp.demo_item(v_shop, 'Birthday Gift Box', 'Chocolates, a candle and a card.', 35, 29, 6,
    'Boxes', '{Birthday}', interval '12 days');
  perform pg_temp.demo_item(v_shop, 'Baby Welcome Basket', 'Blanket, rattle and a tiny hat.', 42, null, 4,
    'Boxes', '{"New baby"}', interval '1 day');
  perform pg_temp.demo_labels(v_shop);

  perform pg_temp.demo_sections(v_shop, jsonb_build_array(
    pg_temp.sec('announce', 'announcement', jsonb_build_object('speed', 'normal', 'texts',
      jsonb_build_array(pg_temp.l('Free gift wrap + card message'), pg_temp.l('Choose your delivery day')))),
    pg_temp.sec('hero', 'hero', jsonb_build_object('photo', null, 'label', pg_temp.l('Gift ideas'),
      'headline', pg_temp.l('Send a smile across Lebanon'), 'button', pg_temp.l('Find a gift'),
      'target', jsonb_build_object('to', 'collection', 'collection', 'Boxes'))),
    pg_temp.sec('occasions', 'occasions', jsonb_build_object('title', pg_temp.l('Shop by occasion'), 'chips', jsonb_build_array(
      jsonb_build_object('label', pg_temp.l('Birthday'), 'target', jsonb_build_object('to', 'category', 'category', 'Birthday')),
      jsonb_build_object('label', pg_temp.l('New baby'), 'target', jsonb_build_object('to', 'category', 'category', 'New baby')),
      jsonb_build_object('label', pg_temp.l('Thank you'), 'target', jsonb_build_object('to', 'category', 'category', 'Thank you'))))),
    pg_temp.sec('tiles', 'category_tiles', jsonb_build_object('title', pg_temp.l('Our favourites'), 'tiles', jsonb_build_array(
      jsonb_build_object('label', pg_temp.l('Flowers'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Flowers')),
      jsonb_build_object('label', pg_temp.l('Plush'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Plush'))))),
    pg_temp.sec('row-new', 'product_row', jsonb_build_object('title', pg_temp.l('New gifts'), 'source', 'new', 'count', 8, 'layout', 'scroll', 'autoplay', true)),
    pg_temp.sec('promo', 'promo_banner', jsonb_build_object('text', pg_temp.l('Birthday box: now $29 instead of $35'),
      'button', pg_temp.l('Get it'), 'photo', null, 'target', jsonb_build_object('to', 'collection', 'collection', 'Boxes'))),
    pg_temp.sec('steps', 'steps', jsonb_build_object('title', pg_temp.l('How gifting works'), 'steps', jsonb_build_array(
      pg_temp.l('Pick a gift'), pg_temp.l('Write your card message'), pg_temp.l('We deliver on your day')))),
    pg_temp.sec('trust', 'trust_badges', jsonb_build_object('badges', jsonb_build_array('gift_wrap', 'cod', 'all_governorates'), 'custom', '[]'::jsonb)),
    pg_temp.sec('about', 'about', jsonb_build_object('title', pg_temp.l('About us'))),
    pg_temp.sec('contact', 'contact', jsonb_build_object('title', pg_temp.l('Contact')))
  ));
end $$;

-- ---------- Delivery price lists (demo shops) ----------
-- glow-demo: City Express = Main company (its list = the shop's delivery settings, $2 return fee);
-- Fast Lane = a copy. menu-demo: own drivers = the own list (its areas).
select private.lists_from_shop_settings(id) from public.shops
 where slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo');

-- ---------- Demo customers' emails (My account sign-in) ----------
-- Every demo delivery / pickup order gets a made-up email from the customer's first name
-- (omar@example.com, lina@example.com…: example.com never receives mail). Sign in on the shop's
-- My account page with one of them; in development the code shows in the dev inbox (/dev/inbox).
-- Table rounds stay without an email.
select private.set_order_email(o.id,
         lower(regexp_replace(split_part(btrim(c.name), ' ', 1), '[^A-Za-z]', '', 'g')) || '@example.com')
  from public.orders o
  join public.customers c on c.id = o.customer_id
  join public.shops s on s.id = o.shop_id
 where s.slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo')
   and o.table_bill_id is null
   and regexp_replace(split_part(btrim(c.name), ' ', 1), '[^A-Za-z]', '', 'g') <> ''
 order by o.created_at;

-- ---------- Loyalty + game (demo shops, Step 10b++ Part 5) ----------
-- menu-demo: Stamp card (1 stamp per order from $10, 8 stamps = a free Kunafa Box) + Spin the wheel;
--            Delivery + Dine-in earn and give a play, Pickup doesn't.
-- glow-demo: Points (10 per $1, 3 rewards) + Scratch card; Delivery + Pickup.
-- A few demo customers already have stamps / points and ready rewards, so Settings → Loyalty →
-- "Customers with rewards" shows the sort (ready rewards → their value → progress). One finished order
-- per shop has a play waiting: sign in on My account as rami@example.com (menu-demo) or rana@example.com
-- (glow-demo) → "Your plays".
do $$
declare
  v_menu  uuid := (select id from public.shops where slug = 'menu-demo');
  v_glow  uuid := (select id from public.shops where slug = 'glow-demo');
  v_kun   uuid; v_fries uuid; v_brush uuid; v_lip uuid;
  x       record;
  v_acc   uuid;
  v_unit  text;
  v_have  integer;
begin
  if v_menu is null or v_glow is null then return; end if;
  select id into v_kun from public.products where shop_id = v_menu and name = 'Kunafa Box';
  select id into v_fries from public.products where shop_id = v_menu and name = 'Fries';
  select id into v_brush from public.products where shop_id = v_glow and name = 'Makeup Brush Set';
  select id into v_lip from public.products where shop_id = v_glow and name = 'Velvet Matte Lipstick';

  insert into public.shop_loyalty_settings (shop_id) values (v_menu), (v_glow) on conflict (shop_id) do nothing;
  update public.shop_loyalty_settings set
    kind = 'stamps', stamp_min = 10, stamps_per_card = 8, card_reward_kind = 'free_item', card_reward_value = null,
    card_reward_product_id = v_kun, card_reward_variant_id = null, card_reward_days = 90,
    earn_types = array['delivery', 'dine_in'], use_types = array['delivery', 'dine_in'], expiry_months = 12,
    game_kind = 'wheel', game_types = array['delivery', 'dine_in'], game_min = 10, game_days = 3,
    game_budget = 150, prize_days = 30, prize_min = 0
  where shop_id = v_menu;
  update public.shop_loyalty_settings set
    kind = 'points', points_per_usd = 10,
    earn_types = array['delivery', 'pickup'], use_types = array['delivery', 'pickup'], expiry_months = 12,
    game_kind = 'scratch', game_types = array['delivery', 'pickup'], game_min = 15, game_days = 3,
    game_budget = 100, prize_days = 30, prize_min = 10
  where shop_id = v_glow;

  insert into public.loyalty_rewards (shop_id, name, kind, value, product_id, cost, min_order, position) values
    (v_glow, pg_temp.l('$5 off'), 'amount', 5, null, 200, 0, 1),
    (v_glow, pg_temp.l('15% off'), 'percent', 15, null, 350, 30, 2),
    (v_glow, pg_temp.l('Free Makeup Brush Set'), 'free_item', null, v_brush, 600, 0, 3);

  insert into public.game_prizes (shop_id, position, label, kind, value, product_id, chance, month_max) values
    (v_menu, 1, pg_temp.l('$2 off'), 'amount', 2, null, 15, 30),
    (v_menu, 2, pg_temp.l('Free Fries'), 'free_item', null, v_fries, 10, 20),
    (v_menu, 3, pg_temp.l('+1 stamp'), 'bonus', 1, null, 15, null),
    (v_menu, 4, pg_temp.l('10% off'), 'percent', 10, null, 10, 15),
    (v_menu, 5, pg_temp.l('Next time'), 'nothing', null, null, 50, null),
    (v_glow, 1, pg_temp.l('$3 off'), 'amount', 3, null, 20, 20),
    (v_glow, 2, pg_temp.l('+50 points'), 'bonus', 50, null, 20, null),
    (v_glow, 3, pg_temp.l('Free lipstick'), 'free_item', null, v_lip, 5, 5),
    (v_glow, 4, pg_temp.l('Next time'), 'nothing', null, null, 55, null);

  -- The demo orders that are already finished earn now (they were finished before loyalty was on):
  -- real "+1 stamp" / "+N points" history lines.
  perform private.loyalty_settle(o) from public.orders o
   where o.shop_id in (v_menu, v_glow) and o.account_id is not null and o.table_bill_id is null and private.loyalty_done(o)
   order by o.created_at;

  -- email · shop · stamps or points · ready rewards ('card' = the full card's free Kunafa, 'game2' = $2 off,
  -- 'game3' = $3 off, 'lip' = a free lipstick from the game)
  for x in select * from (values
    ('rami@example.com',   v_menu, 3,   array['card', 'game2']),
    ('joelle@example.com', v_menu, 7,   array['card']),
    ('omar@example.com',   v_menu, 5,   array['game2']),
    ('nour@example.com',   v_menu, 6,   array[]::text[]),
    ('lina@example.com',   v_menu, 2,   array[]::text[]),
    ('lara@example.com',   v_glow, 640, array['game3', 'lip']),
    ('tony@example.com',   v_glow, 420, array['game3']),
    ('rana@example.com',   v_glow, 380, array[]::text[]),
    ('hadi@example.com',   v_glow, 120, array[]::text[]),
    ('dana@example.com',   v_glow, 50,  array[]::text[])
  ) as v(email, shop, qty, ready)
  loop
    select id into v_acc from public.customer_accounts where shop_id = x.shop and email = x.email;
    continue when v_acc is null;
    v_unit := case when x.shop = v_menu then 'stamp' else 'point' end;
    -- Top up to the demo number (an "adjust" line for what the real orders didn't earn).
    v_have := coalesce((select case when v_unit = 'stamp' then a.stamps else a.points end
                          from public.loyalty_accounts a where a.shop_id = x.shop and a.account_id = v_acc), 0);
    insert into public.loyalty_accounts (shop_id, account_id, stamps, points, cards_done, last_earn_at, expires_at)
    values (x.shop, v_acc, case when v_unit = 'stamp' then x.qty else 0 end, case when v_unit = 'point' then x.qty else 0 end,
            case when 'card' = any (x.ready) then 1 else 0 end, now() - interval '2 days', now() + interval '12 months')
    on conflict (shop_id, account_id) do update
      set stamps = excluded.stamps, points = excluded.points, cards_done = excluded.cards_done, expires_at = excluded.expires_at;
    if x.qty > v_have then
      insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, reason, created_at)
      values (x.shop, v_acc, v_unit, 'adjust', x.qty - v_have, x.qty, 'Demo data', now() - interval '20 days');
    end if;
    if 'card' = any (x.ready) then
      insert into public.customer_rewards (shop_id, account_id, source, kind, product_id, item_name, expires_at, created_at)
      values (x.shop, v_acc, 'card', 'free_item', v_kun, 'Kunafa Box', now() + interval '80 days', now() - interval '10 days');
    end if;
    if 'game2' = any (x.ready) then
      insert into public.customer_rewards (shop_id, account_id, source, kind, value, name, expires_at, created_at)
      values (x.shop, v_acc, 'game', 'amount', 2, pg_temp.l('$2 off'), now() + interval '20 days', now() - interval '10 days');
    end if;
    if 'game3' = any (x.ready) then
      insert into public.customer_rewards (shop_id, account_id, source, kind, value, name, min_order, expires_at, created_at)
      values (x.shop, v_acc, 'game', 'amount', 3, pg_temp.l('$3 off'), 10, now() + interval '25 days', now() - interval '5 days');
    end if;
    if 'lip' = any (x.ready) then
      insert into public.customer_rewards (shop_id, account_id, source, kind, product_id, item_name, name, min_order, expires_at, created_at)
      values (x.shop, v_acc, 'game', 'free_item', v_lip, 'Velvet Matte Lipstick', pg_temp.l('Free lipstick'), 10,
              now() + interval '12 days', now() - interval '18 days');
    end if;
  end loop;

  -- A play waiting on one finished order per shop (the newest done order of that email).
  insert into public.game_plays (shop_id, order_id, account_id, play_until)
  select distinct on (o.shop_id) o.shop_id, o.id, o.account_id, now() + interval '3 days'
    from public.orders o
    join public.customer_accounts a on a.id = o.account_id
   where (o.shop_id, a.email) in ((v_menu, 'rami@example.com'), (v_glow, 'rana@example.com'))
     and private.loyalty_done(o)
   order by o.shop_id, o.created_at desc
  on conflict (order_id) do nothing;
end $$;

-- ---------- Step 14 demo: Customers (glow-demo) ----------
-- Dashboard → Customers on glow-demo shows:
--   Lea Haddad  = a regular: 4 orders (pickup, paid, all with lea@example.com) + a private note + waiting for Berry.
--   Rana        = her email account (rana@example.com) LINKED with a second phone (71 111 016).
--   Nour        = two records with the same name (two phones) → "Maybe the same person" on her page.
--   Samir       = refused 3 orders here → "Refused 3× at your shop — block?" hint.
--   Ziad        = BLOCKED ("Refused 2 orders at the door"): his phone can't order online any more.
-- Back in stock (Settings → Taking orders, ON for glow-demo): 3 people wait for the sold-out Berry lipstick;
-- 2 waited for Skin Tint "Tan", which is in stock → the "customers are waiting" notice on Home + Live.
-- Orders here are entered as the SHOP ("+ New order" path: WhatsApp / Instagram / Phone) — they never earn loyalty.
do $$
declare
  v_shop  uuid := (select id from public.shops where slug = 'glow-demo');
  v_lip   uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Velvet Matte Lipstick');
  v_tint  uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Skin Tint Foundation');
  v_perf  uuid := (select id from public.products where shop_id = (select id from public.shops where slug = 'glow-demo') and name = 'Eau de Parfum');
  v_place jsonb := '{"governorate": "Beirut", "district": "Beirut", "city": "Achrafieh", "street": "Street 7"}';
  v_id    uuid;
  v_head  uuid;
  v_other uuid;
  o       record;
begin
  -- name · phone · method · source · item · option · days ago · what happened
  for o in select * from (values
    ('Lea Haddad', '70111014', 'pickup',   'whatsapp',  v_lip,  'Rosewood', 20, 'paid'),
    ('Lea Haddad', '70111014', 'pickup',   'instagram', v_tint, 'Light',    45, 'paid'),
    ('Lea Haddad', '70111014', 'pickup',   'phone',     v_perf, '50ml',     75, 'paid'),
    ('Rana',       '70111016', 'pickup',   'whatsapp',  v_lip,  'Nude',     30, 'paid'),
    ('Nour',       '71111017', 'pickup',   'instagram', v_lip,  'Rosewood', 15, 'paid'),
    ('Samir',      '70111019', 'delivery', 'whatsapp',  v_lip,  'Nude',     10, 'refused'),
    ('Samir',      '70111019', 'delivery', 'phone',     v_tint, 'Medium',   25, 'refused'),
    ('Samir',      '70111019', 'delivery', 'whatsapp',  v_lip,  'Rosewood', 50, 'refused'),
    ('Ziad',       '70111018', 'delivery', 'instagram', v_tint, 'Medium',   12, 'refused'),
    ('Ziad',       '70111018', 'delivery', 'phone',     v_lip,  'Nude',     33, 'refused')
  ) as x(name, phone, method, source, product, opt, days, outcome)
  loop
    v_id := pg_temp.shop_order('glow-demo', o.name, o.phone, o.method, o.source,
      jsonb_build_array(jsonb_build_object('product_id', o.product, 'quantity', 1,
        'variant_id', (select id from public.product_variants where product_id = o.product and label = o.opt))),
      case when o.method = 'delivery' then v_place else '{}'::jsonb end);
    if o.name = 'Lea Haddad' then
      perform private.set_order_email(v_id, 'lea@example.com');   -- her email account, like her first order
    end if;
    update public.orders set status = o.outcome where id = v_id;   -- paid pickup → picked up; refused → stock back
    update public.orders set created_at = now() - make_interval(days => o.days), stage_at = now() - make_interval(days => o.days)
     where id = v_id;
  end loop;

  -- Lea: a private note (Customers → Lea → Private note).
  update public.shop_customers sc
     set note = 'Prefers pickup after 5 pm. Loves the serum — tell her when the 100ml perfume is on sale.',
         note_at = now() - interval '6 days', note_by = 'Shop'
   where sc.id = (select k.person_id from public.shop_customer_keys k join public.customer_accounts a on a.id = k.account_id
                   where a.shop_id = v_shop and a.email = 'lea@example.com');

  -- Rana: her email account's record is the head; her second phone joins it.
  v_head  := (select k.person_id from public.shop_customer_keys k join public.customer_accounts a on a.id = k.account_id
               where a.shop_id = v_shop and a.email = 'rana@example.com');
  v_other := (select k.person_id from public.shop_customer_keys k join public.customers c on c.id = k.customer_id
               where c.shop_id = v_shop and c.phone = '+96170111016');
  if v_head is null or v_other is null then
    raise exception 'seed: Rana''s records not found';
  end if;
  update public.shop_customers set linked_to = v_head where id = v_other;
  insert into public.customer_history (shop_id, person_id, text, actor_label, at)
  values (v_shop, v_head, 'Linked Rana (70 111 016) with Rana (rana@example.com)', 'Shop', now() - interval '3 days');

  -- Ziad: blocked (his phone is in the block list, like "Block" does).
  update public.shop_customers sc
     set blocked_at = now() - interval '2 days', blocked_reason = 'Refused 2 orders at the door', blocked_by = 'Shop',
         blocked_phones = array['+96170111018'], blocked_emails = array[]::text[]
   where sc.id = (select k.person_id from public.shop_customer_keys k join public.customers c on c.id = k.customer_id
                   where c.shop_id = v_shop and c.phone = '+96170111018')
  returning sc.id into v_id;
  insert into public.customer_history (shop_id, person_id, text, actor_label, at)
  values (v_shop, v_id, 'Blocked: Refused 2 orders at the door', 'Shop', now() - interval '2 days');

  -- Back in stock: on; Berry is sold out (stock 0), Tan is in stock again.
  update public.shops set back_in_stock_on = true where id = v_shop;
  insert into public.stock_waits (shop_id, product_id, variant_id, phone, account_id, language, created_at)
  values
    (v_shop, v_lip, (select id from public.product_variants where product_id = v_lip and label = 'Berry'), '+96170111014', null, 'en', now() - interval '4 days'),
    (v_shop, v_lip, (select id from public.product_variants where product_id = v_lip and label = 'Berry'), '+96170111012', null, 'ar', now() - interval '2 days'),
    (v_shop, v_lip, (select id from public.product_variants where product_id = v_lip and label = 'Berry'), '+96171111011',
       (select id from public.customer_accounts where shop_id = v_shop and email = 'rana@example.com'), 'en', now() - interval '1 day'),
    (v_shop, v_tint, (select id from public.product_variants where product_id = v_tint and label = 'Tan'), '+96178111005', null, 'en', now() - interval '6 days'),
    (v_shop, v_tint, (select id from public.product_variants where product_id = v_tint and label = 'Tan'), '+96179111006', null, 'en', now() - interval '5 days');
  if (select stock from public.product_variants where product_id = v_lip and label = 'Berry') <> 0
     or (select stock from public.product_variants where product_id = v_tint and label = 'Tan') < 1 then
    raise exception 'seed: back-in-stock demo needs Berry sold out and Tan in stock';
  end if;
end $$;

-- ---------- 3. Where new-order emails go (demo shops) ----------
-- 👉 To get order emails from the demo shops, put your own address here
--    instead of the example (you can list several), then re-run this file.
--    Example addresses are never sent to.
update public.shop_notification_settings
   set order_emails  = array['you@example.com'],
       email_enabled = false
 where shop_id in (select id from public.shops
                   where slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo'));

-- ---------- Safety check: no other shop was changed ----------
do $$
begin
  if (select fp from seed_guard) is distinct from pg_temp.others_fingerprint() then
    raise exception 'seed: another shop changed — stopping (nothing saved)';
  end if;
end $$;

-- ---------- Check the result ----------
-- invoice_link = one demo invoice per shop (glow-demo: the Arabic gift order). Open it on your site's address,
-- e.g. http://localhost:3000<invoice_link> (it moves to the shop's own address by itself).
select s.slug, s.theme, count(p.id) as items, jsonb_array_length(s.sections) as sections,
       (select '/' || s.slug || '/invoice/' || o.invoice_token
          from public.orders o
         where o.shop_id = s.id and o.table_bill_id is null and o.status in ('pending', 'paid')
         order by (o.gift_wrap and o.customer_language = 'ar') desc, o.created_at desc
         limit 1) as invoice_link
from public.shops s
left join public.products p on p.shop_id = s.id
where s.slug in ('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo')
group by s.id
order by s.slug;
