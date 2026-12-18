-- =====================================================================
-- SECURITY TEST — PART 2 OF 3 (made by scripts/split-security-test.mjs from security_test.sql;
-- do not edit by hand). Run the parts ONE AT A TIME in the SQL Editor; every row must say PASS.
-- Press Run ONCE and wait for the result (about half a minute).
-- =====================================================================
-- =====================================================================
-- SECURITY TEST SCRIPT
--
-- Tries forbidden actions as:
--   * anon         — a visitor who is not logged in
--   * non-member   — a logged-in user who is NOT a member of any shop
-- plus checks on place_order's rules and on the database configuration.
-- Every row in the result should say PASS.
--
-- SAFE TO RUN: every test runs inside its own savepoint and is undone
-- right after, so no data is changed (even when a test fails).
--
-- Needs: all migrations + seed.sql (uses the "kefada-demo" shop).
-- How to run: Supabase → SQL Editor → New query → paste this whole
-- file → Run. Read the result table at the bottom.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Helper: runs ONE test and returns PASS / FAIL / SKIP.
--   p_role   'anon' | 'authenticated' | null (= run as you, the admin)
--   p_uid    the logged-in user's id (null for anon)
--   p_sql    the action to try
--   p_expect 'denied' → must fail with "permission denied" (42501)
--            'error'  → must fail with a message containing p_match
--            'empty'  → must succeed but see/change 0 rows
--            'rows'   → must succeed and return at least 1 row
--   p_setup  optional temporary test data, created as admin first
-- ---------------------------------------------------------------------
create or replace function pg_temp.sec_check(
  p_role   text,
  p_uid    uuid,
  p_sql    text,
  p_expect text,
  p_match  text default null,
  p_setup  text default null
) returns text
language plpgsql
as $$
declare
  v_stage  text := 'setup';
  v_count  bigint;
  v_found  text;
  v_result text;
begin
  begin
    -- Start every test from the demo shop exactly as seed.sql made it
    -- (your real orders/stock are only hidden inside this test, which is
    -- undone right after — nothing is really deleted).
    perform pg_temp.reset_demo();

    if p_setup is not null then
      execute p_setup;
    end if;

    v_stage := 'test';
    if p_role is not null then
      perform set_config('request.jwt.claims',
        json_build_object('sub', p_uid, 'role', p_role)::text, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      perform set_config('role', p_role, true);
    end if;

    execute p_sql;
    get diagnostics v_count = row_count;

    -- For admin checks that find problems, list what was found.
    if p_expect = 'empty' and v_count > 0 and p_role is null then
      execute format('select string_agg(t::text, '', '') from (%s) t', p_sql) into v_found;
    end if;

    v_result := case p_expect
      when 'empty' then case when v_count = 0 then 'PASS (0 rows)'
                             when v_found is not null then format('FAIL (found: %s)', v_found)
                             else format('FAIL (%s rows visible/changed!)', v_count) end
      when 'rows'  then case when v_count > 0 then 'PASS'
                             else 'FAIL (expected a result, got none)' end
      else 'FAIL (it was ALLOWED!)'
    end;

    -- Undo everything this test did (data, role, settings).
    raise exception using errcode = 'P0999';
  exception
    when sqlstate 'P0999' then
      null;
    when others then
      v_result := case
        when v_stage = 'setup' then 'SKIP (could not create test data: ' || sqlerrm || ')'
        when p_expect = 'denied' and sqlstate = '42501' then 'PASS (blocked: ' || sqlerrm || ')'
        when p_expect = 'error' and sqlerrm ilike '%' || p_match || '%' then 'PASS (rejected: ' || sqlerrm || ')'
        else 'FAIL (unexpected: ' || sqlerrm || ')'
      end;
  end;
  return v_result;
end;
$$;

drop table if exists pg_temp.sec_results;
create temp table sec_results (n serial, who text, test text, result text);

-- ---------------------------------------------------------------------
-- Small helpers used by the tests (temporary, gone when you close the tab)
-- ---------------------------------------------------------------------
-- Places an order through place_order (as whoever runs it). Defaults:
-- delivery to Beirut / Beirut, policy accepted, phone 70 123 456.
create or replace function pg_temp.order_with(
  p_items    jsonb,
  p_phone    text default '70123456',
  p_method   text default 'delivery',
  p_gov      text default 'Beirut',
  p_district text default 'Beirut',
  p_policy   boolean default true,
  p_shop     text default 'kefada-demo',
  p_street   text default 'Street 1',
  p_name     text default 'Test'
) returns jsonb
language sql
as $f$
  select public.place_order(p_shop, p_name, p_phone, p_method, p_gov, p_district,
    case when p_method = 'delivery' then 'Achrafieh' end, null, p_street, null, null,
    p_items, p_policy)
$f$;

-- Places a demo order of one product (and option) in kefada-demo.
create or replace function pg_temp.demo_order(
  p_product  text default 'Building Blocks Set',
  p_qty      integer default 1,
  p_phone    text default '70123456',
  p_variant  text default null,
  p_method   text default 'delivery',
  p_gov      text default 'Beirut',
  p_district text default 'Beirut',
  p_policy   boolean default true,
  p_street   text default 'Street 1'
) returns jsonb
language sql
as $f$
  select pg_temp.order_with(
    jsonb_build_array(jsonb_build_object(
      'product_id', (select id from public.products where name = p_product),
      'variant_id', (select v.id from public.product_variants v
                     join public.products p on p.id = v.product_id
                     where p.name = p_product and v.label = p_variant),
      'quantity', p_qty)),
    p_phone, p_method, p_gov, p_district, p_policy, 'kefada-demo', p_street)
$f$;

-- The most recently created order (looked up with admin rights).
create or replace function pg_temp.last_order_id()
returns uuid
language sql security definer
as $f$ select id from public.orders order by created_at desc, order_number desc limit 1 $f$;

-- Makes a test user a member (owner/staff) of the demo shop.
create or replace function pg_temp.add_member(p_uid uuid, p_role text)
returns void
language sql
as $f$
  insert into auth.users (id) values (p_uid) on conflict do nothing;
  insert into public.shop_members (shop_id, user_id, role)
  select id, p_uid, p_role from public.shops where slug = 'kefada-demo'
  on conflict (shop_id, user_id) do update set role = excluded.role;
$f$;

-- Puts the demo shop back exactly as seed.sql made it: no orders or
-- customers, seed stock/prices/costs/settings. Called at the start of EVERY
-- test inside its savepoint, so it is always undone afterwards — your real
-- data is never changed. This makes the tests pass even after you have
-- used the shop (placed orders, changed stock or settings).
create or replace function pg_temp.reset_demo()
returns void
language plpgsql
as $f$
declare
  v_shop uuid := (select id from public.shops where slug = 'kefada-demo');
begin
  if v_shop is null then
    return;
  end if;

  delete from public.orders    where shop_id = v_shop;   -- lines, history, outcomes, outbox follow
  delete from public.table_bills where shop_id = v_shop;
  delete from public.shop_tables where shop_id = v_shop;
  delete from public.blocked_devices where shop_id = v_shop;
  delete from public.customers where shop_id = v_shop;
  delete from public.order_reviews where shop_id = v_shop;

  update public.shops
     set is_active = true, delivery_on = true, pickup_on = false, delivery_mode = 'governorate',
         delivery_fixed = 4, free_delivery_on = true, free_delivery_above = 60,
         policy_on = true, reviews_on = false, reviews_need_approval = true,
         accepting_orders = true, closed_message = null, min_order_amount = null, max_pieces = 20,
         pickup_note = null, logo_path = null, share_image_path = null,
         theme = 'atelier', theme_settings = '{}', sections = null, whatsapp_float_on = true,
         lbp_on = false, lbp_rate = null, landmark_on = false, about_text = null, contact_text = null,
         gift_wrap_on = false, gift_wrap_price = 0, gift_wrap_label = null, gift_message_on = false,
         day_choice_on = false, day_today_until = 14, day_max_ahead = 7,
         languages = '{en}', default_language = 'en', translations = '{}', maps_url = null,
         shop_type = 'other', filters = '[{"kind": "category"}, {"kind": "collection"}]', hours = null,
         address_text = null, tiktok = null, x_handle = null, call_number = null, about_photo_path = null
   where id = v_shop;
  update public.plan_limits set max_videos = null;
  update public.products
     set video_kind = null, video_path = null, video_url = null, video_poster = null, video_duration = null,
         sale_ends_at = null, related_ids = '{}', related_mode = 'collection', badge_type = null, badge_text = null,
         details = '[]', in_the_box = '[]', new_mode = 'auto'
   where shop_id = v_shop;
  update public.product_option_values set swatch = null where shop_id = v_shop;

  insert into public.shop_delivery_fees (shop_id, governorate, fee)
  select v_shop, g.name,
         case g.name when 'Beirut' then 3 when 'Mount Lebanon' then 4 when 'Akkar' then null else 5 end
  from public.lebanon_governorates g
  on conflict (shop_id, governorate) do update set fee = excluded.fee;

  update public.shop_private_settings
     set invoice_prefix = 'KF', deposit_on = false, deposit_type = 'fixed', deposit_amount = null,
         deposit_instructions = null, wa_confirm_template = null, wa_deposit_template = null,
         wa_review_template = null
   where shop_id = v_shop;
  update public.shop_notification_settings
     set order_emails = array['shop@example.com'], email_enabled = true, push_enabled = false
   where shop_id = v_shop;

  update public.products p
     set is_active = true,
         price      = case p.name when 'Cotton T-Shirt' then 12 when 'Whey Protein 1kg' then 35
                                  when 'Building Blocks Set' then 25 when 'Kids Hoodie' then 22 else p.price end,
         sale_price = case p.name when 'Cotton T-Shirt' then 10 else null end,
         stock      = case p.name when 'Building Blocks Set' then 4 else null end,
         code       = case p.name when 'Cotton T-Shirt' then 'TS-1001' when 'Whey Protein 1kg' then 'WP-2001'
                                  when 'Building Blocks Set' then 'TY-3001' when 'Kids Hoodie' then 'HD-4001' else p.code end
   where p.shop_id = v_shop;

  update public.product_variants v
     set stock = case p.name || ':' || v.label
                   when 'Cotton T-Shirt:2Y' then 5  when 'Cotton T-Shirt:4Y' then 8  when 'Cotton T-Shirt:6Y' then 0
                   when 'Whey Protein 1kg:Chocolate' then 10 when 'Whey Protein 1kg:Vanilla' then 3
                   when 'Whey Protein 1kg:Cookies & Cream' then 2
                   when 'Kids Hoodie:Red / S' then 2  when 'Kids Hoodie:Red / M' then 0  when 'Kids Hoodie:Red / L' then 3
                   when 'Kids Hoodie:Navy / S' then 4 when 'Kids Hoodie:Navy / M' then 1 when 'Kids Hoodie:Navy / L' then 0
                   else v.stock end,
         price_override = case when p.name || ':' || v.label = 'Whey Protein 1kg:Cookies & Cream' then 38 else null end
    from public.products p
   where p.id = v.product_id and p.shop_id = v_shop;

  update public.products p
     set collection = case p.name when 'Cotton T-Shirt' then 'Summer 2026' when 'Whey Protein 1kg' then 'Fitness'
                                  when 'Building Blocks Set' then 'Toys' when 'Kids Hoodie' then 'Winter 2026' end,
         categories = case p.name when 'Cotton T-Shirt' then '{Boys,Girls}' when 'Whey Protein 1kg' then '{Supplements,Sports}'
                                  when 'Building Blocks Set' then '{Kids,Gifts}' when 'Kids Hoodie' then '{Boys,Girls}'
                                  else p.categories end::text[]
   where p.shop_id = v_shop;

  -- Items YOU added to the demo shop (not from seed.sql) and real photos
  -- don't count in the tests: no collection/categories, no photos here.
  -- (Undone right after each test, like everything in reset_demo.)
  update public.products p
     set collection = null, categories = '{}'
   where p.shop_id = v_shop
     and p.name not in ('Cotton T-Shirt', 'Whey Protein 1kg', 'Building Blocks Set', 'Kids Hoodie');
  delete from public.product_photos where shop_id = v_shop;

  -- Catalog lists + option presets as seed.sql makes them.
  perform set_config('app.rename_catalog_label', 'on', true);
  delete from public.shop_catalog_labels where shop_id = v_shop;
  perform set_config('app.rename_catalog_label', 'off', true);
  insert into public.shop_catalog_labels (shop_id, kind, name, position)
  select v_shop, k, n, o from (values
    ('collection', 'Summer 2026', 1), ('collection', 'Winter 2026', 2), ('collection', 'Fitness', 3),
    ('collection', 'Toys', 4),
    ('category', 'Boys', 1), ('category', 'Girls', 2), ('category', 'Kids', 3), ('category', 'Gifts', 4),
    ('category', 'Supplements', 5), ('category', 'Sports', 6)) as x(k, n, o);
  delete from public.shop_option_presets where shop_id = v_shop;
  insert into public.shop_option_presets (shop_id, name, "values", position) values
    (v_shop, 'Size', array['2Y', '4Y', '6Y', 'S', 'M', 'L'], 1),
    (v_shop, 'Flavor', array['Chocolate', 'Vanilla', 'Cookies & Cream'], 2),
    (v_shop, 'Color', array['Red', 'Navy', 'Black', 'White'], 3);

  delete from public.product_costs where shop_id = v_shop;
  insert into public.product_costs (shop_id, product_id, wholesale_price)
  select v_shop, p.id, case p.name when 'Cotton T-Shirt' then 5 when 'Whey Protein 1kg' then 20 else 12 end
  from public.products p
  where p.shop_id = v_shop and p.name in ('Cotton T-Shirt', 'Whey Protein 1kg', 'Building Blocks Set');
end;
$f$;

-- Tries to create a shop with each address; returns the ones that were
-- NOT refused (should be none for reserved words).
create or replace function pg_temp.unblocked_slugs(p_words text[])
returns text[]
language plpgsql
as $f$
declare
  w text;
  v_open text[] := '{}';
begin
  foreach w in array p_words loop
    begin
      insert into public.shops (name, slug) values ('Reserved test', w);
      v_open := v_open || w;   -- it was allowed: bad
    exception when check_violation then
      null;                    -- refused: good
    end;
  end loop;
  return v_open;
end;
$f$;

-- First moment of the current month in Beirut.
create or replace function pg_temp.beirut_month_start()
returns timestamptz
language sql
as $f$ select date_trunc('month', now() at time zone 'Asia/Beirut') at time zone 'Asia/Beirut' $f$;

-- Moves the most recent order to "paid" (as admin).
create or replace function pg_temp.pay_last_order()
returns void
language sql
as $f$
  update public.orders set status = 'pending' where id = pg_temp.last_order_id() and status = 'unconfirmed';
  update public.orders set status = 'paid'    where id = pg_temp.last_order_id();
$f$;

-- The secret review token of the most recent order.
create or replace function pg_temp.review_token()
returns text
language sql security definer
as $f$ select token from public.order_review_tokens where order_id = pg_temp.last_order_id() $f$;

-- Makes user ...0004 the owner of a SECOND shop (to test "other shops").
create or replace function pg_temp.add_other_shop_owner()
returns void
language sql
as $f$
  insert into public.shops (name, slug) values ('Other Test Shop', 'other-test-shop') on conflict (slug) do nothing;
  insert into auth.users (id) values ('00000000-0000-4000-8000-000000000004') on conflict do nothing;
  insert into public.shop_members (shop_id, user_id, role)
  select id, '00000000-0000-4000-8000-000000000004', 'owner' from public.shops where slug = 'other-test-shop'
  on conflict (shop_id, user_id) do update set role = excluded.role;
$f$;

-- SQL text that calls save_delivery_settings for the demo shop.
create or replace function pg_temp.delivery_call(
  p_on text, p_mode text, p_fixed text, p_fees text, p_free_on text, p_free_above text, p_pickup text)
returns text
language sql
as $f$
  select format($s$select public.save_delivery_settings(
      (select id from public.shops where slug = 'kefada-demo'),
      %s, %L, %s, %L::jsonb, %s, %s, 'Delivery in 2 days', %s, 'Hamra, 10am-6pm')$s$,
    p_on, p_mode, p_fixed, p_fees, p_free_on, p_free_above, p_pickup)
$f$;

-- SQL text that puts a file in the demo shop's folder of "shop-assets".
create or replace function pg_temp.asset_insert(p_file text)
returns text
language sql
as $f$
  select format($s$insert into storage.objects (bucket_id, name) values ('shop-assets', %L)$s$,
    (select id from public.shops where slug = 'kefada-demo')::text || '/' || p_file)
$f$;

-- An order of 22 pieces in 3 lines (10 Chocolate + 8 T-Shirt 4Y + 4 Blocks).
create or replace function pg_temp.order_22_pieces()
returns jsonb
language sql
as $f$
  select pg_temp.order_with(jsonb_build_array(
    jsonb_build_object('product_id', (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
      'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                     where p.name = 'Whey Protein 1kg' and v.label = 'Chocolate'), 'quantity', 10),
    jsonb_build_object('product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
      'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                     where p.name = 'Cotton T-Shirt' and v.label = '4Y'), 'quantity', 8),
    jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
      'variant_id', null, 'quantity', 4)))
$f$;

-- ---- Inventory helpers (Step 9) ----
-- SQL text: save_product for the demo shop (p_product = 'null' or a quoted id).
create or replace function pg_temp.save_call(p_product text, p_json text)
returns text
language sql
as $f$
  select format($s$select public.save_product((select id from public.shops where slug = 'kefada-demo'), %s, %L::jsonb)$s$,
    p_product, p_json)
$f$;

-- '<id>'::uuid of a demo product, for save_call.
create or replace function pg_temp.quoted_product(p_name text)
returns text
language sql
as $f$ select quote_literal((select id from public.products where name = p_name and shop_id = (select id from public.shops where slug = 'kefada-demo'))) || '::uuid' $f$;

-- A 2 × 2 item: Color (Red, Blue) × Size (S, M); Blue/S not tracked, Blue/M own price.
create or replace function pg_temp.socks_json()
returns text
language sql
as $f$ select '{"name": "Socks", "price": 5, "types": [
  {"name": "Color", "values": [{"key": "r", "value": "Red"}, {"key": "b", "value": "Blue"}]},
  {"name": "Size", "values": [{"key": "s", "value": "S"}, {"key": "m", "value": "M"}]}],
  "variants": [{"v1": "r", "v2": "s", "stock": 1}, {"v1": "r", "v2": "m", "stock": 2},
               {"v1": "b", "v2": "s", "stock": null}, {"v1": "b", "v2": "m", "stock": 0, "price": 7}]}' $f$;

-- The demo Whey Protein as save_product data (existing ids), with Chocolate renamed.
create or replace function pg_temp.whey_json(p_new_name text)
returns text
language sql
as $f$
  select jsonb_build_object(
    'name', p.name, 'price', p.price,
    'types', jsonb_build_array(jsonb_build_object('id', t.id, 'name', t.name, 'values',
      (select jsonb_agg(jsonb_build_object('key', v.id, 'id', v.id,
                'value', case when v.value = 'Chocolate' then p_new_name else v.value end) order by v.position)
       from public.product_option_values v where v.option_type_id = t.id))),
    'variants', (select jsonb_agg(jsonb_build_object('v1', pv.value1_id, 'stock', pv.stock, 'price', pv.price_override))
                 from public.product_variants pv where pv.product_id = p.id))::text
  from public.products p join public.product_option_types t on t.product_id = p.id and t.position = 1
  where p.name = 'Whey Protein 1kg'
$f$;

-- SQL text: a photo row for the Building Blocks Set.
create or replace function pg_temp.photo_row(p_file text)
returns text
language sql
as $f$
  select format($s$insert into public.product_photos (shop_id, product_id, storage_path) values (%L, %L, %L)$s$,
    p.shop_id, p.id, p.shop_id || '/' || p.id || '/' || p_file || '.webp')
  from public.products p where p.name = 'Building Blocks Set'
$f$;

-- SQL text: a file in the product-photos bucket, in a demo item's folder.
create or replace function pg_temp.photo_file(p_product text, p_file text)
returns text
language sql
as $f$
  select format($s$insert into storage.objects (bucket_id, name) values ('product-photos', %L)$s$,
    p.shop_id || '/' || p.id || '/' || p_file)
  from public.products p where p.name = p_product
$f$;

-- ---- Storefront data helpers (Step 10.1) ----
-- SQL text: save_shop_sections for the demo shop.
create or replace function pg_temp.sections_call(p_json text)
returns text
language sql
as $f$
  select format($s$select public.save_shop_sections((select id from public.shops where slug = 'kefada-demo'), %L::jsonb)$s$, p_json)
$f$;

-- Two sections (hero + promo banner) with the given links, photo file and text.
create or replace function pg_temp.sections_json(p_link1 text, p_link2 text, p_photo text, p_text text)
returns text
language sql
as $f$
  select jsonb_build_array(
    jsonb_build_object('id', 'hero-1', 'type', 'hero', 'visible', true, 'content', jsonb_build_object(
      'headline', jsonb_build_object('en', p_text), 'button_link', p_link1,
      'photo', (select id::text from public.shops where slug = 'kefada-demo') || '/' || p_photo)),
    jsonb_build_object('id', 'promo-1', 'type', 'promo_banner', 'visible', false, 'content', jsonb_build_object(
      'text', jsonb_build_object('en', 'Free gift wrap'), 'link', p_link2))
  )::text
$f$;

-- The option types / variants of a demo item as save_product data (keeps them).
create or replace function pg_temp.whey_like_types(p_name text)
returns text
language sql
as $f$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'values',
    (select jsonb_agg(jsonb_build_object('key', v.id, 'id', v.id, 'value', v.value) order by v.position)
     from public.product_option_values v where v.option_type_id = t.id)) order by t.position), '[]'::jsonb)::text
  from public.product_option_types t join public.products p on p.id = t.product_id where p.name = p_name
$f$;
create or replace function pg_temp.whey_like_variants(p_name text)
returns text
language sql
as $f$
  select coalesce(jsonb_agg(jsonb_build_object('v1', pv.value1_id, 'v2', pv.value2_id, 'stock', pv.stock, 'price', pv.price_override)), '[]'::jsonb)::text
  from public.product_variants pv join public.products p on p.id = pv.product_id where p.name = p_name
$f$;

-- SQL text: a file in the shop-media bucket (hero/… or items/<product>/…).
create or replace function pg_temp.media_file(p_kind text, p_product text, p_file text)
returns text
language sql
as $f$
  select format($s$insert into storage.objects (bucket_id, name) values ('shop-media', %L)$s$,
    (select id::text from public.shops where slug = 'kefada-demo') || '/' || p_kind || '/'
    || case when p_product is null then '' else (select id::text from public.products where name = p_product) || '/' end
    || p_file)
$f$;

-- An order of the Building Blocks Set with order options (gift wrap, day…).
create or replace function pg_temp.order_extras(p_extras text, p_method text default 'delivery')
returns jsonb
language sql
as $f$
  select public.place_order('kefada-demo', 'Test', '70123456', p_method,
    case when p_method = 'delivery' then 'Beirut' end, case when p_method = 'delivery' then 'Beirut' end,
    case when p_method = 'delivery' then 'Achrafieh' end, null, case when p_method = 'delivery' then 'Street 1' end, null, null,
    jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                                         'variant_id', null, 'quantity', 1)),
    true, p_extras::jsonb)
$f$;

-- A date in Beirut, N days from today, as text (YYYY-MM-DD).
create or replace function pg_temp.beirut_day(p_offset integer)
returns text
language sql
as $f$ select ((now() at time zone 'Asia/Beirut')::date + p_offset)::text $f$;

-- =====================================================================
-- F2. RESTAURANT MODE (10b): add-ons, deals, menu fields, sold out,
--     busy / pause, settings, opening hours
-- =====================================================================
create or replace function pg_temp.demo_id()
returns uuid language sql as $f$ select id from public.shops where slug = 'kefada-demo' $f$;
create or replace function pg_temp.demo_item(p_name text)
returns uuid language sql as $f$ select id from public.products where name = p_name and shop_id = pg_temp.demo_id() $f$;
-- An add-on group "Extras" (Cheese $1, Bacon $2) in the demo shop, made as admin.
create or replace function pg_temp.make_group()
returns uuid language sql as $f$
  with g as (insert into public.addon_groups (shop_id, name, required, min_choices, max_choices)
             values (pg_temp.demo_id(), '{"en": "Extras"}', false, 0, 2) returning id)
  insert into public.addon_options (shop_id, group_id, name, price)
  select pg_temp.demo_id(), g.id, x.n, x.p from g, (values ('{"en": "Cheese"}'::jsonb, 1), ('{"en": "Bacon"}'::jsonb, 2)) x(n, p)
  returning group_id;
$f$;
-- Cost rows of the demo shop (admin view, for "staff never change costs").
create or replace function pg_temp.addon_cost_rows()
returns bigint language sql security definer as $f$ select count(*) from public.addon_option_costs where shop_id = pg_temp.demo_id() $f$;
create or replace function pg_temp.group_json(p_cost text default null)
returns text language sql as $f$
  select '{"name": {"en": "Extras"}, "required": false, "min": 0, "max": 2, "options": [{"name": {"en": "Cheese"}, "price": 1'
         || coalesce(', "cost": ' || p_cost, '') || '}, {"name": {"en": "Bacon"}, "price": 2}]}'
$f$;
-- Two-step deal data using the demo shop's items.
create or replace function pg_temp.deal_json(p_cost text default null)
returns text language sql as $f$
  select format('[{"name": {"en": "Main"}, "items": [{"product_id": "%s", "upgrade_price": 0%s}]}, {"name": {"en": "Drink"}, "items": [{"product_id": "%s", "upgrade_price": 1.5}]}]',
                pg_temp.demo_item('Building Blocks Set'), coalesce(', "cost": ' || p_cost, ''), pg_temp.demo_item('Kids Hoodie'))
$f$;

-- A 2-step deal "Meal test" (Building Blocks Set with cost 0.5, then Kids Hoodie), made as admin.
create or replace function pg_temp.make_deal_with_cost()
returns void language plpgsql as $f$
declare v_deal uuid; v_s1 uuid; v_s2 uuid; v_i uuid;
begin
  insert into public.products (shop_id, name, price, kind) values (pg_temp.demo_id(), 'Meal test', 9, 'deal') returning id into v_deal;
  insert into public.deal_steps (shop_id, deal_id, name, position) values (pg_temp.demo_id(), v_deal, '{"en": "Main"}', 1) returning id into v_s1;
  insert into public.deal_steps (shop_id, deal_id, name, position) values (pg_temp.demo_id(), v_deal, '{"en": "Drink"}', 2) returning id into v_s2;
  insert into public.deal_step_items (shop_id, step_id, product_id) values (pg_temp.demo_id(), v_s1, pg_temp.demo_item('Building Blocks Set')) returning id into v_i;
  insert into public.deal_step_items (shop_id, step_id, product_id) values (pg_temp.demo_id(), v_s2, pg_temp.demo_item('Kids Hoodie'));
  insert into public.deal_item_costs (step_item_id, shop_id, cost) values (v_i, pg_temp.demo_id(), 0.5);
end;
$f$;
create or replace function pg_temp.deal_cost_rows()
returns bigint language sql security definer as $f$ select count(*) from public.deal_item_costs where shop_id = pg_temp.demo_id() $f$;

insert into sec_results (who, test, result) values
('anon', 'public reads restaurant settings of an active shop (control)',
  pg_temp.sec_check('anon', null, $q$select * from public.shop_restaurant_settings where shop_id = pg_temp.demo_id()$q$, 'rows')),
-- add-on groups
('staff', 'add-on group saved by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select public.save_addon_group(pg_temp.demo_id(), %L::jsonb)$q$, pg_temp.group_json()), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'save an add-on group',
  pg_temp.sec_check('anon', null, format($q$select public.save_addon_group(pg_temp.demo_id(), %L::jsonb)$q$, pg_temp.group_json()), 'denied')),
('other shop', 'save an add-on group in someone else''s shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format($q$select public.save_addon_group(pg_temp.demo_id(), %L::jsonb)$q$, pg_temp.group_json()), 'error', 'Only members',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('owner', 'add-on name with HTML is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_addon_group(pg_temp.demo_id(), '{"name": {"en": "<script>x</script>"}, "max": 1, "options": [{"name": {"en": "A"}, "price": 0}]}')$q$, 'error', 'addon_groups_name_check',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'add-on "up to" above the number of choices is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_addon_group(pg_temp.demo_id(), '{"name": {"en": "Bread"}, "max": 3, "options": [{"name": {"en": "A"}, "price": 0}]}')$q$, 'error', 'up to',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'negative add-on price is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_addon_group(pg_temp.demo_id(), '{"name": {"en": "Bread"}, "max": 1, "options": [{"name": {"en": "A"}, "price": -1}]}')$q$, 'error', 'addon_options_price_check',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner saves an add-on cost (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select public.save_addon_group(pg_temp.demo_id(), %L::jsonb); select 1 from public.addon_option_costs where cost = 0.4$q$, pg_temp.group_json('0.4')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'a staff save never writes add-on costs',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select public.save_addon_group(pg_temp.demo_id(), %L::jsonb); select 1 where pg_temp.addon_cost_rows() > 0$q$, pg_temp.group_json('0.4')), 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff can''t see add-on costs',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from public.addon_option_costs$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      insert into public.addon_option_costs (option_id, shop_id, cost) select o.id, o.shop_id, 0.5 from public.addon_options o where o.group_id = pg_temp.make_group()$q$)),
('anon', 'read add-on costs',
  pg_temp.sec_check('anon', null, $q$select * from public.addon_option_costs$q$, 'denied')),
('anon', 'public sees add-on groups of an active shop (control)',
  pg_temp.sec_check('anon', null, $q$select * from public.addon_groups where shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.make_group()$q$)),
('anon', 'public sees NO add-ons of an inactive shop',
  pg_temp.sec_check('anon', null, $q$select * from public.addon_options where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.make_group(); update public.shops set is_active = false where slug = 'kefada-demo'$q$)),
('owner', 'add-on tables can''t be written directly (functions only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.addon_groups (shop_id, name) values (pg_temp.demo_id(), '{"en": "X"}')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff can''t delete an add-on group',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.delete_addon_group((select id from public.addon_groups where shop_id = pg_temp.demo_id() limit 1))$q$, 'error', 'Only owners',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.make_group()$q$)),
('owner', 'owner deletes an add-on group (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.delete_addon_group((select id from public.addon_groups where shop_id = pg_temp.demo_id() limit 1))$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.make_group()$q$)),
-- item menu fields
('staff', 'item menu fields + add-on groups saved by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_item_menu(pg_temp.demo_item('Building Blocks Set'), jsonb_build_object('dish_badges', '["vegan", "halal"]'::jsonb, 'spicy', 2,
       'leave_out', '[{"en": "Onions"}]'::jsonb, 'kitchen_note_on', true, 'avail_from', '07:00', 'avail_to', '11:00', 'avail_mode', 'show',
       'goes_with', jsonb_build_array(pg_temp.demo_item('Kids Hoodie')), 'addon_groups', jsonb_build_array((select id from public.addon_groups where shop_id = pg_temp.demo_id() limit 1))));
       select 1 from public.product_addon_groups where product_id = pg_temp.demo_item('Building Blocks Set')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.make_group()$q$)),
('other shop', 'link another shop''s add-on group to an item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_item_menu((select id from public.products where shop_id = (select id from public.shops where slug = 'other-test-shop') limit 1),
       jsonb_build_object('addon_groups', jsonb_build_array((select id from public.addon_groups where shop_id = pg_temp.demo_id() limit 1))))$q$, 'error', 'groups of this shop',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.make_group();
      insert into public.products (shop_id, name, price) select id, 'Other shop dish', 5 from public.shops where slug = 'other-test-shop'$q$)),
('other shop', 'edit another shop''s item menu fields',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_item_menu(pg_temp.demo_item('Building Blocks Set'), '{"spicy": 3}')$q$, 'error', 'not found',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', '"Goes well with" an item of another shop is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set goes_with = array[(select id from public.products where name = 'Other shop dish')] where id = pg_temp.demo_item('Building Blocks Set')$q$, 'error', 'other items of this shop',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.add_other_shop_owner();
      insert into public.products (shop_id, name, price) select id, 'Other shop dish', 5 from public.shops where slug = 'other-test-shop'$q$)),
('staff', 'leave-out name with HTML is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_item_menu(pg_temp.demo_item('Building Blocks Set'), '{"leave_out": [{"en": "<b>x</b>"}]}')$q$, 'error', 'products_leave_out_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'unknown dish badge is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set dish_badges = '{organic}' where id = pg_temp.demo_item('Building Blocks Set')$q$, 'error', 'products_dish_badges_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
-- meal deals
('staff', 'a meal deal can''t be an item with options',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select public.save_deal(pg_temp.demo_item('Cotton T-Shirt'), %L::jsonb)$q$, pg_temp.deal_json()), 'error', 'no options',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'meal deal on an item without options (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select public.save_deal(p.id, %L::jsonb) from public.products p where p.name = 'Meal test' and p.shop_id = pg_temp.demo_id();
      select 1 from public.products where name = 'Meal test' and kind = 'deal'$q$, pg_temp.deal_json()), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      insert into public.products (shop_id, name, price) values (pg_temp.demo_id(), 'Meal test', 9)$q$)),
('staff', 'meal deal with 1 step is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_deal(p.id, '[{"name": {"en": "Main"}, "items": []}]') from public.products p where p.name = 'Meal test'$q$, 'error', '2 to 4 steps',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      insert into public.products (shop_id, name, price) values (pg_temp.demo_id(), 'Meal test', 9)$q$)),
('other shop', 'meal deal with another shop''s item is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format($q$select public.save_deal((select id from public.products where name = 'Other shop dish'), %L::jsonb)$q$, pg_temp.deal_json()), 'error', 'items of this shop',
    p_setup => $q$select pg_temp.add_other_shop_owner();
      insert into public.products (shop_id, name, price) select id, 'Other shop dish', 5 from public.shops where slug = 'other-test-shop'$q$)),
('staff', 'options can''t be added to a meal deal',
  pg_temp.sec_check(null, null,
    $q$insert into public.product_option_types (shop_id, product_id, name, position) select shop_id, id, 'Size', 1 from public.products where name = 'Meal test'$q$, 'error', 'no options',
    p_setup => $q$insert into public.products (shop_id, name, price, kind) values (pg_temp.demo_id(), 'Meal test', 9, 'deal')$q$)),
('staff', 'staff can''t see deal upgrade costs',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from public.deal_item_costs$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.make_deal_with_cost()$q$)),
('staff', 'a staff deal save keeps the owner''s upgrade costs',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select public.save_deal((select id from public.products where name = 'Meal test'), %L::jsonb); select 1 where pg_temp.deal_cost_rows() > 0$q$, pg_temp.deal_json()), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.make_deal_with_cost()$q$)),
('anon', 'read deal upgrade costs',
  pg_temp.sec_check('anon', null, $q$select * from public.deal_item_costs$q$, 'denied')),
-- sold out today, busy, pause
('staff', 'sold out today with no opening hours comes back at midnight (Lebanon)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.set_sold_out_today('item', pg_temp.demo_item('Building Blocks Set'), true) = private.next_beirut_midnight(now())$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'sold out today for an add-on option (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_sold_out_today('option', (select id from public.addon_options where shop_id = pg_temp.demo_id() limit 1), true);
       select 1 from public.addon_options where sold_out_until > now()$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.make_group()$q$)),
('other shop', 'mark another shop''s item sold out',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.set_sold_out_today('item', pg_temp.demo_item('Building Blocks Set'), true)$q$, 'error', 'Not found',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', 'busy mode by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_busy(pg_temp.demo_id(), 15); select 1 from public.shop_restaurant_settings where shop_id = pg_temp.demo_id() and busy_minutes = 15 and busy_until > now()$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other shop', 'set busy in another shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.set_busy(pg_temp.demo_id(), 15)$q$, 'error', 'Only members', p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', 'staff can''t change busy directly (function only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_restaurant_settings set busy_minutes = 30 where shop_id = pg_temp.demo_id()$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'pause orders by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_orders_paused(pg_temp.demo_id(), true); select 1 from public.shops where slug = 'kefada-demo' and not accepting_orders and orders_paused_at is not null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', '"resume" never re-opens a shop the owner closed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_orders_paused(pg_temp.demo_id(), false); select 1 from public.shops where slug = 'kefada-demo' and not accepting_orders$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); update public.shops set accepting_orders = false where slug = 'kefada-demo'$q$)),
('owner', 'opening the shop ends a pause',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set accepting_orders = true where slug = 'kefada-demo'; select 1 from public.shops where slug = 'kefada-demo' and orders_paused_at is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); update public.shops set accepting_orders = false, orders_paused_at = now() where slug = 'kefada-demo'$q$)),
-- restaurant settings
('owner', 'owner changes restaurant settings (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set dine_in_on = true, prep_min = 15, prep_max = 25 where shop_id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff can''t change restaurant settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_restaurant_settings set dine_in_on = true where shop_id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'change restaurant settings',
  pg_temp.sec_check('anon', null, $q$update public.shop_restaurant_settings set dine_in_on = true$q$, 'denied')),
('owner', '"Complete your meal" with another shop''s item is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set cart_upsell = array[(select id from public.products where name = 'Other shop dish')] where shop_id = pg_temp.demo_id()$q$, 'error', 'items of this shop',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.add_other_shop_owner();
      insert into public.products (shop_id, name, price) select id, 'Other shop dish', 5 from public.shops where slug = 'other-test-shop'$q$)),
('server', 'every shop has restaurant settings (new shops too)',
  pg_temp.sec_check(null, null, $q$select s.slug from public.shops s where not exists (select 1 from public.shop_restaurant_settings r where r.shop_id = s.id)$q$, 'empty',
    p_setup => $q$insert into public.shops (name, slug, shop_type) values ('New Grill', 'new-grill-test', 'restaurant')$q$)),
('server', 'a new restaurant starts with the menu tools on',
  pg_temp.sec_check(null, null, $q$select 1 from public.shop_restaurant_settings r join public.shops s on s.id = r.shop_id where s.slug = 'new-grill-test' and r.restaurant_on and r.addons_on$q$, 'rows',
    p_setup => $q$insert into public.shops (name, slug, shop_type) values ('New Grill', 'new-grill-test', 'restaurant')$q$)),
('staff', 'menu order saved by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.reorder_menu(pg_temp.demo_id(), array[pg_temp.demo_item('Kids Hoodie'), pg_temp.demo_item('Cotton T-Shirt')]);
       select 1 from public.products where id = pg_temp.demo_item('Kids Hoodie') and sort_order = 10$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other shop', 'reorder another shop''s menu',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.reorder_menu(pg_temp.demo_id(), array[pg_temp.demo_item('Kids Hoodie')])$q$, 'error', 'Only members', p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
-- opening hours (2 ranges) and the time rules (Mon 7 Dec 2026, Lebanon = UTC+2)
('owner', 'two time ranges a day are accepted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set hours = '{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}' where slug = 'kefada-demo' returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'a second range that starts before the first ends is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set hours = '{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "14:00", "to2": "20:00"}}' where slug = 'kefada-demo'$q$, 'error', 'shops_hours_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('server', 'next opening: before lunch → 12:00 the same day',
  pg_temp.sec_check(null, null, $q$select 1 where private.next_opening('{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}', '2026-12-07 10:00+02') = '2026-12-07 12:00+02'$q$, 'rows')),
('server', 'next opening: during lunch → 18:00 the same day',
  pg_temp.sec_check(null, null, $q$select 1 where private.next_opening('{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}', '2026-12-07 13:00+02') = '2026-12-07 18:00+02'$q$, 'rows')),
('server', 'next opening: late evening → next Monday 12:00 (only Monday open)',
  pg_temp.sec_check(null, null, $q$select 1 where private.next_opening('{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}', '2026-12-07 23:00+02') = '2026-12-14 12:00+02'$q$, 'rows')),
('server', 'next opening with no hours → next midnight in Lebanon',
  pg_temp.sec_check(null, null, $q$select 1 where private.next_opening(null, '2026-12-07 15:30+02') = '2026-12-08 00:00+02'$q$, 'rows')),
('server', 'next opening with every day closed → next midnight in Lebanon',
  pg_temp.sec_check(null, null, $q$select 1 where private.next_opening('{"mon": {"open": false}}', '2026-12-07 15:30+02') = '2026-12-08 00:00+02'$q$, 'rows')),
('server', 'open after midnight on Monday''s late range',
  pg_temp.sec_check(null, null, $q$select 1 where private.is_open_at('{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}', '2026-12-08 00:30+02')$q$, 'rows')),
('server', 'busy ends when the late range closes (01:00)',
  pg_temp.sec_check(null, null, $q$select 1 where private.open_until('{"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}}', '2026-12-07 19:00+02') = '2026-12-08 01:00+02'$q$, 'rows')),
-- dine-in on orders
('server', 'a dine-in order needs a table and no address',
  pg_temp.sec_check(null, null,
    $q$update public.orders set method = 'dine_in', table_number = null where id = pg_temp.last_order_id()$q$, 'error', 'orders_dine_in_ok',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'table numbers: letters and digits only',
  pg_temp.sec_check(null, null,
    $q$update public.orders set table_number = 'T 5!' where id = pg_temp.last_order_id()$q$, 'error', 'orders_table',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('config', 'line extras cost is never granted to logged-in users or anon',
  pg_temp.sec_check(null, null, $q$select r from unnest(array['anon', 'authenticated']) r
     where has_column_privilege(r, 'public.order_items', 'extras_cost', 'SELECT')$q$, 'empty'));

-- =====================================================================
-- F3. RESTAURANT ORDERS (10b part C): place_order re-checks picks, time,
--     dine-in; the kitchen functions; full time slots
-- =====================================================================
create or replace function pg_temp.rest_on()
returns void language sql as $f$
  update public.shop_restaurant_settings set restaurant_on = true, addons_on = true, deals_on = true
   where shop_id = pg_temp.demo_id();
$f$;
-- "Extras" (Cheese $1, Bacon $2, max 2) on Building Blocks Set ($25).
create or replace function pg_temp.extras_on_blocks(p_required boolean default false)
returns uuid language plpgsql as $f$
declare g uuid := pg_temp.make_group();
begin
  perform pg_temp.rest_on();
  if p_required then
    update public.addon_groups set required = true, min_choices = 1, max_choices = 1 where id = g;
  end if;
  insert into public.product_addon_groups (shop_id, product_id, group_id)
  values (pg_temp.demo_id(), pg_temp.demo_item('Building Blocks Set'), g);
  return g;
end;
$f$;
create or replace function pg_temp.pick(p_names text[])
returns jsonb language sql as $f$
  select jsonb_build_object('addons', coalesce(jsonb_agg(jsonb_build_object('group_id', o.group_id, 'option_id', o.id)), '[]'::jsonb))
  from public.addon_options o where o.shop_id = pg_temp.demo_id() and o.name ->> 'en' = any (p_names)
$f$;
-- One line of Building Blocks Set with picks (and the price the customer saw).
create or replace function pg_temp.blocks(p_choices jsonb, p_price numeric default null)
returns jsonb language sql as $f$
  select jsonb_build_array(jsonb_build_object('product_id', pg_temp.demo_item('Building Blocks Set'), 'variant_id', null,
           'quantity', 1, 'choices', p_choices)
         || case when p_price is null then '{}'::jsonb else jsonb_build_object('expected_price', p_price) end)
$f$;
-- One "Meal test" deal line with these step picks (item names in step order).
create or replace function pg_temp.meal(p_items text[])
returns jsonb language sql as $f$
  select jsonb_build_array(jsonb_build_object('product_id', pg_temp.demo_item('Meal test'), 'variant_id', null, 'quantity', 1,
    'choices', jsonb_build_object('deal', coalesce((
      select jsonb_agg(jsonb_build_object('step_id', s.id, 'product_id', pg_temp.demo_item(p_items[s.position])) order by s.position)
      from public.deal_steps s where s.deal_id = pg_temp.demo_item('Meal test') and s.position <= cardinality(p_items)), '[]'::jsonb))))
$f$;
-- An order with order options (slot, table…), any method.
create or replace function pg_temp.order_ex(p_items jsonb, p_method text, p_extras jsonb)
returns jsonb language sql as $f$
  select public.place_order('kefada-demo', 'Test', '70123456', p_method,
    case when p_method = 'delivery' then 'Beirut' end, case when p_method = 'delivery' then 'Beirut' end,
    case when p_method = 'delivery' then 'Achrafieh' end, null, case when p_method = 'delivery' then 'Street 1' end,
    null, null, p_items, true, p_extras)
$f$;
-- Open every day 00:00–23:59, order for later on.
create or replace function pg_temp.all_week()
returns void language sql as $f$
  update public.shops
     set hours = (select jsonb_object_agg(d, '{"open": true, "from": "00:00", "to": "23:59"}'::jsonb)
                  from unnest(array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) d)
   where slug = 'kefada-demo';
  update public.shop_restaurant_settings set later_on = true where shop_id = pg_temp.demo_id();
$f$;
-- A real time slot a little ahead, as {day, time} (Lebanon).
create or replace function pg_temp.next_slot()
returns jsonb language sql as $f$
  select jsonb_build_object('day', to_char(s at time zone 'Asia/Beirut', 'YYYY-MM-DD'), 'time', to_char(s at time zone 'Asia/Beirut', 'HH24:MI'))
  from private.order_slots((select hours from public.shops where slug = 'kefada-demo'), 30, now() + interval '15 minutes', 7) s
  order by s offset 3 limit 1
$f$;

insert into sec_results (who, test, result) values
-- add-ons
('place_order', 'add-ons: a required group with nothing chosen is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks('{}'))$q$, 'error', 'addon_required',
    p_setup => $q$select pg_temp.extras_on_blocks(true)$q$)),
('place_order', 'add-ons: picks are priced and saved on the line (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese,Bacon}'), 28));
       select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.unit_price = 28 and i.list_price = 28
         and jsonb_array_length(i.addons) = 2 and i.addons -> 0 ->> 'group' = 'Extras'$q$, 'rows',
    p_setup => $q$select pg_temp.extras_on_blocks()$q$)),
('place_order', 'add-ons: more than the group''s max is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese,Bacon}')))$q$, 'error', 'addon_max',
    p_setup => $q$select pg_temp.extras_on_blocks(); update public.addon_groups set max_choices = 1 where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'add-ons: an option of a group the item doesn''t use is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese}')))$q$, 'error', 'choices_changed',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.make_group()$q$)),
('place_order', 'add-ons: a sold-out option is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Bacon}')))$q$, 'error', 'addon_sold_out',
    p_setup => $q$select pg_temp.extras_on_blocks(); update public.addon_options set sold_out_until = now() + interval '1 hour' where name ->> 'en' = 'Bacon'$q$)),
('place_order', 'add-ons: picks refused while add-ons are off',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese}')))$q$, 'error', 'choices_changed',
    p_setup => $q$select pg_temp.extras_on_blocks(); update public.shop_restaurant_settings set addons_on = false where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'add-on price changed: refused, with the cart line',
  pg_temp.sec_check(null, null,
    $q$select 1 from jsonb_array_elements(pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese}'), 25)) -> 'price_changes') c
       where (c ->> 'line')::int = 0 and (c ->> 'new_price')::numeric = 26$q$, 'rows',
    p_setup => $q$select pg_temp.extras_on_blocks()$q$)),
('place_order', 'owner-only add-on cost is copied to the line',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(pg_temp.blocks(pg_temp.pick('{Cheese}')));
       select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.extras_cost = 0.4$q$, 'rows',
    p_setup => $q$select pg_temp.extras_on_blocks();
      insert into public.addon_option_costs (option_id, shop_id, cost)
      select id, shop_id, 0.4 from public.addon_options where name ->> 'en' = 'Cheese'$q$)),
-- leave out + kitchen note
('place_order', 'leave out: only the item''s own list',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks('{"removals": ["Garlic"]}'))$q$, 'error', 'choices_changed',
    p_setup => $q$select pg_temp.rest_on(); update public.products set leave_out = '[{"en": "Onions"}]' where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('place_order', 'leave out: saved on the line (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(pg_temp.blocks('{"removals": ["Onions"]}'));
       select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.removals = '["Onions"]'$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); update public.products set leave_out = '[{"en": "Onions"}]' where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('place_order', 'kitchen note: refused when the item doesn''t take one',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks('{"note": "well done"}'))$q$, 'error', 'choices_changed')),
('place_order', 'kitchen note: saved (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(pg_temp.blocks('{"note": " well done "}'));
       select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.kitchen_note = 'well done'$q$, 'rows',
    p_setup => $q$update public.products set kitchen_note_on = true where id = pg_temp.demo_item('Building Blocks Set')$q$)),
-- sold out today, item hours
('place_order', 'sold out today: refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(null))$q$, 'error', 'item_sold_out',
    p_setup => $q$update public.products set sold_out_until = now() + interval '1 hour' where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('place_order', 'item hours: refused outside them',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(null))$q$, 'error', 'item_not_now',
    p_setup => $q$update public.products set avail_from = ((now() at time zone 'Asia/Beirut') + interval '2 hours')::time(0),
      avail_to = ((now() at time zone 'Asia/Beirut') + interval '3 hours')::time(0) where id = pg_temp.demo_item('Building Blocks Set')$q$)),
-- meal deals
('place_order', 'meal deal: a step with no pick is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.meal('{Building Blocks Set}'))$q$, 'error', 'deal_incomplete',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.make_deal_with_cost()$q$)),
('place_order', 'meal deal: an item that isn''t in the step is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.meal('{Building Blocks Set,Building Blocks Set}'))$q$, 'error', 'deal_incomplete',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.make_deal_with_cost()$q$)),
('place_order', 'meal deal: picks + upgrade cost saved (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(pg_temp.meal('{Building Blocks Set,Kids Hoodie}'));
       select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.unit_price = 9
         and jsonb_array_length(i.deal_choices) = 2 and i.deal_choices -> 1 ->> 'item' = 'Kids Hoodie' and i.extras_cost = 0.5$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.make_deal_with_cost()$q$)),
('place_order', 'meal deal: refused while meal deals are off',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.meal('{Building Blocks Set,Kids Hoodie}'))$q$, 'error', 'deals_off',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.make_deal_with_cost();
      update public.shop_restaurant_settings set deals_on = false where shop_id = pg_temp.demo_id()$q$)),
-- paused, open hours, order for later
('place_order', 'paused shop: refused as "paused"',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(null))$q$, 'error', 'paused',
    p_setup => $q$update public.shops set accepting_orders = false, orders_paused_at = now() where slug = 'kefada-demo'$q$)),
('place_order', 'orders only while open: refused when closed',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_with(pg_temp.blocks(null))$q$, 'error', 'closed_now',
    p_setup => $q$select pg_temp.rest_on(); update public.shops set hours = '{"mon": {"open": false}}' where slug = 'kefada-demo';
      update public.shop_restaurant_settings set hours_ordering_on = true, closed_mode = 'none' where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'order for later: refused when the shop doesn''t offer it',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', '{"slot": {"day": "2030-01-01", "time": "12:00"}}')$q$, 'error', 'no_later',
    p_setup => $q$select pg_temp.rest_on()$q$)),
('place_order', 'order for later: a time that isn''t a slot is refused',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', jsonb_build_object('day', (pg_temp.next_slot() ->> 'day'), 'time', '03:17')))$q$, 'error', 'slot_invalid',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week()$q$)),
('place_order', 'order for later: a slot in the past is refused',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', jsonb_build_object('day', to_char((now() at time zone 'Asia/Beirut')::date - 1, 'YYYY-MM-DD'), 'time', '12:00')))$q$, 'error', 'slot_invalid',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week()$q$)),
('place_order', 'order for later: a real slot is saved (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', pg_temp.next_slot()));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and to_char(o.fulfil_time, 'HH24:MI') = pg_temp.next_slot() ->> 'time'
         and o.fulfil_date = (pg_temp.next_slot() ->> 'day')::date$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week()$q$)),
('place_order', 'order for later: a full slot is refused',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', pg_temp.next_slot()))$q$, 'error', 'slot_full',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week();
      update public.shop_restaurant_settings set slot_max_orders = 1 where shop_id = pg_temp.demo_id();
      select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', pg_temp.next_slot()))$q$)),
-- dine-in
('place_order', 'dine-in: refused while dine-in is off',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_ex(pg_temp.blocks(null), 'dine_in', '{"table": "5"}')$q$, 'error', 'dine_in_off',
    p_setup => $q$select pg_temp.rest_on()$q$)),
('place_order', 'dine-in: a bad table number is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_ex(pg_temp.blocks(null), 'dine_in', '{"table": "5!"}')$q$, 'error', 'table_number',
    p_setup => $q$select pg_temp.rest_on(); update public.shop_restaurant_settings set dine_in_on = true, dine_in_no_qr = true where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'dine-in: no fee, no address, table saved (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_ex(pg_temp.blocks(null), 'dine_in', '{"table": " t5 "}');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.method = 'dine_in' and o.table_number = 'T5'
         and o.delivery_fee = 0 and o.street is null and o.kitchen_state = 'new'$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); update public.shop_restaurant_settings set dine_in_on = true, dine_in_no_qr = true where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'other shops: orders don''t go to a kitchen (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.demo_order(); select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state is null$q$, 'rows')),
-- kitchen
('anon', 'kitchen: accept an order',
  pg_temp.sec_check('anon', null, $q$select public.kitchen_accept(gen_random_uuid(), 10)$q$, 'denied')),
('other shop', 'kitchen: accept another shop''s order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.kitchen_accept(pg_temp.last_order_id(), 10)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.rest_on(); select pg_temp.demo_order()$q$)),
('staff', 'kitchen: accept with a prep time (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.kitchen_accept(pg_temp.last_order_id(), 15);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'pending' and o.kitchen_state = 'preparing'
         and o.prep_minutes = 15 and o.ready_at > now() + interval '14 minutes'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on(); select pg_temp.demo_order()$q$)),
('staff', 'kitchen: prep time out of range is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.kitchen_accept(pg_temp.last_order_id(), 0)$q$, 'error', 'Prep time',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on(); select pg_temp.demo_order()$q$)),
('staff', 'kitchen: preparing → ready → done (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.kitchen_set_state(pg_temp.last_order_id(), 'ready'); select public.kitchen_set_state(pg_temp.last_order_id(), 'done');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'done'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on(); select pg_temp.demo_order();
      update public.orders set kitchen_state = 'preparing' where id = pg_temp.last_order_id()$q$)),
('staff', 'kitchen: a new order can''t jump to ready',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.kitchen_set_state(pg_temp.last_order_id(), 'ready')$q$, 'error', 'can''t go from',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on(); select pg_temp.demo_order()$q$)),
('staff', 'kitchen: staff can''t change the kitchen state directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set kitchen_state = 'done' where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on(); select pg_temp.demo_order()$q$)),
-- full slots
('anon', 'full slots: anyone sees which slots are full (no numbers)',
  pg_temp.sec_check('anon', null, $q$select day, slot from public.full_slots('kefada-demo')$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week();
      update public.shop_restaurant_settings set slot_max_orders = 1 where shop_id = pg_temp.demo_id();
      select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', pg_temp.next_slot()))$q$)),
('anon', 'full slots: nothing when the shop has no slot limit (control)',
  pg_temp.sec_check('anon', null, $q$select day, slot from public.full_slots('kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.all_week();
      select pg_temp.order_ex(pg_temp.blocks(null), 'delivery', jsonb_build_object('slot', pg_temp.next_slot()))$q$));

-- =====================================================================
-- F4. DELIVERY AREAS + MAP PIN + DINE-IN RULE (10b fix round)
-- =====================================================================
-- Own areas in the demo shop: Hamra $2 (free over $40), Verdun $3.50
-- (minimum $60, +10 min), Hidden $1 (not shown). Made as admin.
create or replace function pg_temp.make_areas()
returns void language sql as $f$
  update public.shops set delivery_mode = 'areas', free_delivery_on = true, free_delivery_above = 30 where slug = 'kefada-demo';
  insert into public.shop_delivery_areas (shop_id, name, fee, free_over, min_order, extra_minutes, visible, position) values
    (pg_temp.demo_id(), '{"en": "Hamra"}', 2, 40, null, 0, true, 1),
    (pg_temp.demo_id(), '{"en": "Verdun"}', 3.5, null, 60, 10, true, 2),
    (pg_temp.demo_id(), '{"en": "Hidden"}', 1, null, null, 0, false, 3);
$f$;
create or replace function pg_temp.area_fee(p_name text)
returns numeric language sql security definer as $f$ select fee from public.shop_delivery_areas where name ->> 'en' = p_name and shop_id = pg_temp.demo_id() limit 1 $f$;
create or replace function pg_temp.area(p_name text)
returns uuid language sql security definer as $f$ select id from public.shop_delivery_areas where name ->> 'en' = p_name and shop_id = pg_temp.demo_id() limit 1 $f$;
-- Building Blocks Set x p_qty ($25 each) delivered to an area.
create or replace function pg_temp.area_order(p_area uuid, p_qty integer default 1, p_extras jsonb default '{}')
returns jsonb language sql as $f$
  select public.place_order('kefada-demo', 'Test', '70123456', 'delivery', null, null, null, null, 'Street 1', null, null,
    jsonb_build_array(jsonb_build_object('product_id', pg_temp.demo_item('Building Blocks Set'), 'variant_id', null, 'quantity', p_qty)),
    true, jsonb_build_object('area_id', p_area) || p_extras)
$f$;

insert into sec_results (who, test, result) values
('anon', 'delivery areas: the public sees shown areas (control)',
  pg_temp.sec_check('anon', null, $q$select 1 from jsonb_array_elements(public.delivery_prices(pg_temp.demo_id()) -> 'areas') a where a -> 'name' ->> 'en' = 'Hamra'$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('anon', 'delivery areas: hidden areas are not public',
  pg_temp.sec_check('anon', null, $q$select 1 from jsonb_array_elements(public.delivery_prices(pg_temp.demo_id()) -> 'areas') a where a -> 'name' ->> 'en' = 'Hidden'$q$, 'empty',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('anon', 'delivery areas: nothing of an inactive shop',
  pg_temp.sec_check('anon', null, $q$select 1 where public.delivery_prices(pg_temp.demo_id()) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.make_areas(); update public.shops set is_active = false where slug = 'kefada-demo'$q$)),
('anon', 'delivery areas: can''t be written',
  pg_temp.sec_check('anon', null, $q$insert into public.shop_delivery_areas (shop_id, name, fee) values (pg_temp.demo_id(), '{"en": "X"}', 1)$q$, 'denied')),
('owner', 'delivery areas: not even owners write the table directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.shop_delivery_areas (shop_id, name, fee) values (pg_temp.demo_id(), '{"en": "X"}', 1)$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delivery areas: saved with the delivery settings (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_settings(pg_temp.demo_id(), true, 'areas', 0, '{}', false, null, null, false, null,
         '[{"name": {"en": "Hamra"}, "fee": 2, "free_over": 25, "extra_minutes": 10}, {"name": {"en": "Verdun"}, "fee": 3, "visible": false}]', false);
       select 1 from public.shop_delivery_areas a join public.shops s on s.id = a.shop_id
        join public.delivery_price_lists l on l.id = a.list_id and l.mode = 'areas'
        where s.slug = 'kefada-demo' and not s.areas_whatsapp_on
          and a.name ->> 'en' = 'Hamra' and a.free_over = 25 and a.position = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delivery areas: areas mode needs a shown area',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_settings(pg_temp.demo_id(), true, 'areas', 0, '{}', false, null, null, false, null,
         '[{"name": {"en": "Hamra"}, "fee": 2, "visible": false}]', true)$q$, 'error', 'at least one delivery area',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delivery areas: a negative fee is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_settings(pg_temp.demo_id(), true, 'areas', 0, '{}', false, null, null, false, null,
         '[{"name": {"en": "Hamra"}, "fee": -2}]', true)$q$, 'error', 'fee_check',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delivery areas: HTML in an area name is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_settings(pg_temp.demo_id(), true, 'areas', 0, '{}', false, null, null, false, null,
         '[{"name": {"en": "<script>x"}, "fee": 2}]', true)$q$, 'error', 'Invalid delivery area',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'delivery areas: staff can''t save them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_delivery_settings(pg_temp.demo_id(), true, 'areas', 0, '{}', false, null, null, false, null,
         '[{"name": {"en": "Hamra"}, "fee": 2}]', true)$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other shop', 'delivery areas: can''t take over another shop''s area by its id',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_delivery_settings((select id from public.shops where slug = 'other-test-shop'), true, 'areas', 0, '{}', false, null, null, false, null,
         jsonb_build_array(jsonb_build_object('id', pg_temp.area('Hamra'), 'name', '{"en": "Mine"}'::jsonb, 'fee', 9)), true);
       select 1 where pg_temp.area_fee('Hamra') = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.make_areas()$q$)),
-- place_order with areas
('place_order', 'areas: the area''s fee is charged (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.area_order(pg_temp.area('Hamra')) ->> 'delivery_fee')::numeric = 2$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'areas: the area''s "free over" beats the shop''s free delivery',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.area_order(pg_temp.area('Hamra'), 1) ->> 'delivery_fee')::numeric = 2
                  and (pg_temp.area_order(pg_temp.area('Hamra'), 2) ->> 'free_delivery')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'areas: without its own "free over", the shop''s free delivery applies',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.area_order(pg_temp.area('Verdun'), 3) ->> 'free_delivery')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'areas: the HIGHER minimum (area $60 > shop $30) is used',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(pg_temp.area('Verdun'), 2)$q$, 'error', 'Minimum order is $60',
    p_setup => $q$select pg_temp.make_areas(); update public.shops set min_order_amount = 30 where slug = 'kefada-demo'$q$)),
('place_order', 'areas: the shop''s minimum when it is higher',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(pg_temp.area('Hamra'), 2)$q$, 'error', 'Minimum order is $70',
    p_setup => $q$select pg_temp.make_areas(); update public.shops set min_order_amount = 70 where slug = 'kefada-demo'$q$)),
('place_order', 'areas: a hidden area is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(pg_temp.area('Hidden'))$q$, 'error', 'area_invalid',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'areas: another shop''s area is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order((select id from public.shop_delivery_areas where name ->> 'en' = 'Elsewhere'))$q$, 'error', 'area_invalid',
    p_setup => $q$select pg_temp.make_areas(); select pg_temp.add_other_shop_owner();
      insert into public.shop_delivery_areas (shop_id, name, fee) select id, '{"en": "Elsewhere"}', 1 from public.shops where slug = 'other-test-shop'$q$)),
('place_order', 'areas: no area chosen is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(null)$q$, 'error', 'area_choose',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'areas: area, building, floor and extra minutes saved',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.area_order(pg_temp.area('Verdun'), 3, '{"building": "Rose Bldg", "floor": "4", "apartment": "4B"}');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.area_name = 'Verdun' and o.area_extra_minutes = 10
         and o.building = 'Rose Bldg' and o.floor = '4' and o.apartment = '4B' and o.governorate is null$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'governorate orders work as before (control)',
  pg_temp.sec_check(null, null, $q$select pg_temp.demo_order(); select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.area_id is null and o.governorate = 'Beirut'$q$, 'rows')),
('place_order', 'map pin inside Lebanon saved',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.area_order(pg_temp.area('Hamra'), 1, '{"lat": 33.89612, "lng": 35.48211}');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.lat = 33.89612 and o.lng = 35.48211$q$, 'rows',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'map pin outside Lebanon refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(pg_temp.area('Hamra'), 1, '{"lat": 48.85, "lng": 2.35}')$q$, 'error', 'location_invalid',
    p_setup => $q$select pg_temp.make_areas()$q$)),
('place_order', 'map pin with one number only refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.area_order(pg_temp.area('Hamra'), 1, '{"lat": 33.9}')$q$, 'error', 'location_invalid',
    p_setup => $q$select pg_temp.make_areas()$q$)),
-- dine-in rule
('place_order', 'dine-in without a table QR is refused while the owner switch is off',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_ex(pg_temp.blocks(null), 'dine_in', '{"table": "5"}')$q$, 'error', 'dine_in_qr',
    p_setup => $q$select pg_temp.rest_on(); update public.shop_restaurant_settings set dine_in_on = true where shop_id = pg_temp.demo_id()$q$)),
('owner', 'owner turns on "Allow dine-in without a table QR" (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set dine_in_no_qr = true where shop_id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff can''t turn on dine-in without a QR',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_restaurant_settings set dine_in_no_qr = true where shop_id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
-- "Book a table" button (owner switch; nothing about bookings is stored)
('owner', 'owner turns on the "Book a table" button (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set book_button_on = true where shop_id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff can''t turn on the "Book a table" button',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_restaurant_settings set book_button_on = true where shop_id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('cross-shop', 'another shop''s owner can''t turn on our "Book a table" button',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set book_button_on = true where shop_id = (select id from public.shops where slug = 'other-test-shop') returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('anon', 'the public can''t change the "Book a table" button',
  pg_temp.sec_check('anon', null,
    $q$update public.shop_restaurant_settings set book_button_on = true where shop_id = pg_temp.demo_id() returning 1$q$, 'error', 'permission denied')),
('anon', 'the public can read the "Book a table" switch of an active shop (control)',
  pg_temp.sec_check('anon', null,
    $q$select book_button_on from public.shop_restaurant_settings where shop_id = pg_temp.demo_id()$q$, 'rows'));

-- =====================================================================
-- F5. RESTAURANT PLUS PART A: TVA, "Available for", category photos
-- =====================================================================
-- TVA in the demo shop: 11 %, included or on top. Building Blocks Set
-- $25, delivery to Beirut $3.
create or replace function pg_temp.tva_on(p_included boolean, p_delivery boolean default true)
returns void language sql as $f$
  update public.shops set tva_on = true, tva_rate = 11, tva_included = p_included, tva_on_delivery = p_delivery, tva_number = '123456-601'
   where slug = 'kefada-demo';
$f$;
create or replace function pg_temp.blocks_order()
returns jsonb language sql as $f$ select pg_temp.order_extras('{}') $f$;

insert into sec_results (who, test, result) values
('place_order', 'TVA off: no TVA on the order (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.tva_rate is null and o.tva_amount = 0 and o.total = 28$q$, 'rows',
    p_setup => $q$select pg_temp.blocks_order()$q$)),
('place_order', 'TVA included: 2.48 on the item + 0.30 on delivery, total unchanged',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.tva_rate = 11 and o.tva_included and o.tva_amount = 2.78
         and o.tva_items = 2.48 and o.tva_added = 0 and o.total = 28 and o.tva_number = '123456-601'$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(true); select pg_temp.blocks_order()$q$)),
('place_order', 'TVA on top: +2.75 item +0.33 delivery = total 31.08 (and in the receipt)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.tva_amount = 3.08 and o.tva_added = 3.08 and o.total = 31.08
$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(false); select pg_temp.blocks_order()$q$)),
('place_order', 'TVA: the receipt shows the TVA and the total with it',
  pg_temp.sec_check(null, null,
    $q$select 1 from (select pg_temp.blocks_order() r) x where (x.r ->> 'total')::numeric = 31.08 and (x.r -> 'tva' ->> 'added')::numeric = 3.08 and (x.r -> 'tva' ->> 'included')::boolean = false$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(false)$q$)),
('place_order', 'TVA on top, not on delivery: total 30.75',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.tva_amount = 2.75 and o.total = 30.75$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(false, false); select pg_temp.blocks_order()$q$)),
('place_order', 'TVA exempt item: only the delivery is taxed; the line keeps 0',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o join public.order_items i on i.order_id = o.id
        where o.id = pg_temp.last_order_id() and o.tva_amount = 0.33 and o.tva_items = 0 and o.total = 28.33 and i.tva_amount = 0 and i.tva_exempt$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(false); update public.products set tva_exempt = true where id = pg_temp.demo_item('Building Blocks Set');
                 select pg_temp.blocks_order()$q$)),
('place_order', 'TVA: each line keeps its own TVA',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.order_items i where i.order_id = pg_temp.last_order_id() and i.tva_amount = 2.75 and not i.tva_exempt$q$, 'rows',
    p_setup => $q$select pg_temp.tva_on(false); select pg_temp.blocks_order()$q$)),
('database', 'TVA: an order total that leaves out the added TVA is refused',
  pg_temp.sec_check(null, null,
    $q$update public.orders set total = total - tva_added where id = pg_temp.last_order_id(); set constraints all immediate$q$, 'error', 'does not add up',
    p_setup => $q$select pg_temp.tva_on(false); select pg_temp.blocks_order()$q$)),
('database', 'TVA: a rate above 30 % is refused',
  pg_temp.sec_check(null, null, $q$update public.shops set tva_rate = 31 where slug = 'kefada-demo'$q$, 'error', 'tva_rate')),
('owner', 'TVA settings: owners change them (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set tva_on = true, tva_rate = 11, tva_included = false, tva_number = '123' where slug = 'kefada-demo' returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'TVA settings: staff can''t change them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set tva_on = true where slug = 'kefada-demo' returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'TVA exempt: staff can''t change it on an item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set tva_exempt = true where id = pg_temp.demo_item('Building Blocks Set')$q$, 'error', 'Only owners',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'TVA exempt: staff can''t add an exempt item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.products (shop_id, name, price, tva_exempt) values (pg_temp.demo_id(), 'Tax free', 5, true)$q$, 'error', 'Only owners',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'TVA exempt: staff still edit the item''s other fields (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set order_types = '{delivery}' where id = pg_temp.demo_item('Building Blocks Set') returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'TVA exempt: owners change it (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.products set tva_exempt = true where id = pg_temp.demo_item('Building Blocks Set') returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'TVA: staff read each line''s TVA (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select tva_amount, tva_exempt from public.order_items where shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tva_on(false); select pg_temp.blocks_order()$q$)),
('owner', 'dashboard: "This month" sales leave out TVA included in prices',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from public.shop_dashboard_summary(pg_temp.demo_id()) s where s.month_sales = 22.52$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.tva_on(true);
                 delete from public.orders where shop_id = pg_temp.demo_id(); select pg_temp.blocks_order(); select pg_temp.pay_last_order()$q$)),
-- "Available for"
('place_order', 'Available for: an item for pickup only can''t be delivered',
  pg_temp.sec_check(null, null, $q$select pg_temp.blocks_order()$q$, 'error', 'item_not_for_type',
    p_setup => $q$update public.products set order_types = '{pickup}' where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('place_order', 'Available for: delivery only, delivered (control)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.blocks_order() ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.products set order_types = '{delivery}' where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('database', 'Available for: at least one order type',
  pg_temp.sec_check(null, null, $q$update public.products set order_types = '{}' where id = pg_temp.demo_item('Building Blocks Set')$q$, 'error', 'order_types')),
('database', 'Available for: only known order types',
  pg_temp.sec_check(null, null, $q$update public.products set order_types = '{delivery,boat}' where id = pg_temp.demo_item('Building Blocks Set')$q$, 'error', 'order_types')),
-- category cover photo
('owner', 'category photo: owners set one in their shop folder (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_catalog_labels set photo_path = shop_id::text || '/category-abc123.webp', photo_focus = '{"x": 40, "y": 50}'
        where shop_id = pg_temp.demo_id() and kind = 'category' returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
                 insert into public.shop_catalog_labels (shop_id, kind, name) values (pg_temp.demo_id(), 'category', 'Cat test') on conflict do nothing$q$)),
('owner', 'category photo: a file of another folder is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_catalog_labels set photo_path = gen_random_uuid()::text || '/category-abc123.webp'
        where shop_id = pg_temp.demo_id() and kind = 'category'$q$, 'error', 'photo_path',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
                 insert into public.shop_catalog_labels (shop_id, kind, name) values (pg_temp.demo_id(), 'category', 'Cat test') on conflict do nothing$q$)),
('staff', 'category photo: staff can''t set it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_catalog_labels set photo_path = shop_id::text || '/category-abc123.webp'
        where shop_id = pg_temp.demo_id() and kind = 'category' returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
                 insert into public.shop_catalog_labels (shop_id, kind, name) values (pg_temp.demo_id(), 'category', 'Cat test') on conflict do nothing$q$)),
('owner', 'category photo: owners upload "category-…" files (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.asset_insert('category-abc123.webp'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'category photo: staff can''t upload them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.asset_insert('category-abc123.webp'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'category photo: the public sees it (control)',
  pg_temp.sec_check('anon', null,
    $q$select photo_path from public.shop_catalog_labels where shop_id = pg_temp.demo_id() and photo_path is not null$q$, 'rows',
    p_setup => $q$insert into public.shop_catalog_labels (shop_id, kind, name, photo_path)
                 values (pg_temp.demo_id(), 'category', 'Cat test', pg_temp.demo_id()::text || '/category-abc123.webp') on conflict do nothing$q$));

-- =====================================================================
-- F6. RESTAURANT PLUS PART B: tables, open table bills, phones (devices)
-- =====================================================================
-- Run the next calls as this user (admin rights, their auth.uid()).
create or replace function pg_temp.as_user(p_uid uuid)
returns void language sql as $f$
  select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  select set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid)::text end, true);
$f$;
-- Dine-in on in the demo shop, tables T5 (code 555…) and T3 (code 333…).
create or replace function pg_temp.tables_on()
returns void language sql as $f$
  select pg_temp.rest_on();
  update public.shop_restaurant_settings
     set dine_in_on = true, table_ok_first = true, table_rounds_max = 3, table_idle_hours = 3,
         table_hold_minutes = 15, service_pct = 0, table_ordering_paused = false
   where shop_id = pg_temp.demo_id();
  insert into public.shop_tables (shop_id, name, seats, code, position) values
    (pg_temp.demo_id(), 'T5', 4, repeat('5', 32), 1), (pg_temp.demo_id(), 'T3', 2, repeat('3', 32), 2);
$f$;
-- A phone's random device id: pg_temp.dev('a') = 'aaaa…' (32).
create or replace function pg_temp.dev(p text)
returns text language sql as $f$ select repeat(p, 32) $f$;
-- A round from a table link (one Building Blocks Set, $25).
create or replace function pg_temp.round(p_device text, p_bill uuid default null, p_code text default null, p_name text default '')
returns jsonb language sql as $f$
  select public.place_order('kefada-demo', p_name, '', 'dine_in', null, null, null, null, null, null, null,
    pg_temp.blocks(null), false,
    jsonb_build_object('table_code', coalesce(p_code, repeat('5', 32)), 'device', p_device)
    || case when p_bill is null then '{}'::jsonb else jsonb_build_object('bill_id', p_bill) end)
$f$;
create or replace function pg_temp.last_bill()
returns uuid language sql security definer as $f$ select table_bill_id from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.last_line()
returns uuid language sql security definer as $f$ select id from public.order_items where order_id = pg_temp.last_order_id() limit 1 $f$;
create or replace function pg_temp.table_id(p_name text)
returns uuid language sql security definer as $f$ select id from public.shop_tables where name = p_name and shop_id = pg_temp.demo_id() $f$;
-- The test shop's newest order (the seed's demo table rounds are in menu-demo).
create or replace function pg_temp.last_demo_order()
returns uuid language sql security definer as $f$ select id from public.orders where shop_id = pg_temp.demo_id() order by order_number desc limit 1 $f$;
-- As a waiter would: the last round goes to the kitchen, its phone approved.
create or replace function pg_temp.approve_last()
returns void language sql as $f$
  update public.table_bill_devices d set status = 'approved' from public.orders o
   where o.id = pg_temp.last_order_id() and d.bill_id = o.table_bill_id and d.device_hash = o.device_hash;
  update public.orders set kitchen_state = 'new' where id = pg_temp.last_order_id() and kitchen_state = 'held';
$f$;
-- A first round from phone A, approved (an open bill on T5).
create or replace function pg_temp.open_t5()
returns void language sql as $f$
  select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.approve_last();
$f$;

insert into sec_results (who, test, result) values
-- rounds from the table link
('place_order', 'table: the first round from a phone waits for an OK (held), no name / phone needed',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('a'));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'held' and o.method = 'dine_in'
         and o.table_number = 'T5' and o.customer_id is null and o.round_no = 1 and o.delivery_fee = 0$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('place_order', 'table: the receipt says "held" and never carries the device fingerprint',
  pg_temp.sec_check(null, null,
    $q$select 1 from (select pg_temp.round(pg_temp.dev('a')) r) x
        where (x.r -> 'table' ->> 'held')::boolean and x.r -> 'table' ->> 'table' = 'T5'
          and x.r::text not like '%' || private.device_hash(pg_temp.dev('a')) || '%' and x.r::text not like '%' || pg_temp.dev('a') || '%'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('database', 'table: only the HASH of the device id is stored',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.table_bill_devices d where d.device_hash = pg_temp.dev('a')
       union all select 1 from public.orders o where o.device_hash = pg_temp.dev('a')$q$, 'empty',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('place_order', 'table: an unapproved phone on an OPEN bill is held too',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('b'));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'held' and o.round_no = 2$q$, 'rows',
    p_setup => $q$select pg_temp.open_t5()$q$)),
('place_order', 'table: an approved phone goes straight to the kitchen (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill());
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'new' and o.round_no = 2$q$, 'rows',
    p_setup => $q$select pg_temp.open_t5()$q$)),
('place_order', 'table: with "first round OK" off, rounds go straight through (control)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('a'));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'new'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); update public.shop_restaurant_settings set table_ok_first = false where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'table: a closed bill ends the session (old cookie refused)',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$, 'error', 'table_session_ended',
    p_setup => $q$select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id();
      update public.table_bills set status = 'closed', closed_at = now(), paid_with = 'cash' where id = pg_temp.last_bill()$q$)),
('place_order', 'table: after the bill closes, the saved link starts from zero (held again)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('a'));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'held' and o.round_no = 1$q$, 'rows',
    p_setup => $q$select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id();
      update public.table_bills set status = 'closed', closed_at = now(), paid_with = 'cash' where id = pg_temp.last_bill()$q$)),
('place_order', 'table: 3 hours without activity end the session',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$, 'error', 'table_session_ended',
    p_setup => $q$select pg_temp.open_t5(); update public.table_bill_devices set last_seen_at = now() - interval '4 hours'$q$)),
('place_order', 'table: "New code" — the old code stops working',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$, 'error', 'table_code_invalid',
    p_setup => $q$select pg_temp.open_t5(); update public.shop_tables set code = repeat('6', 32) where shop_id = pg_temp.demo_id() and name = 'T5'$q$)),
('place_order', 'table: a hidden table''s code is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'))$q$, 'error', 'table_code_invalid',
    p_setup => $q$select pg_temp.tables_on(); update public.shop_tables set visible = false where shop_id = pg_temp.demo_id() and name = 'T5'$q$)),
('place_order', 'table: a blocked phone is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'))$q$, 'error', 'device_blocked',
    p_setup => $q$select pg_temp.tables_on();
      insert into public.blocked_devices (shop_id, device_hash, reason) values (pg_temp.demo_id(), private.device_hash(pg_temp.dev('a')), 'test')$q$)),
('place_order', 'table: an unblocked phone can order again (control)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.round(pg_temp.dev('a')) ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on();
      insert into public.blocked_devices (shop_id, device_hash, reason, unblocked_at) values (pg_temp.demo_id(), private.device_hash(pg_temp.dev('a')), 'test', now())$q$)),
('place_order', 'table: "Pause table ordering" refuses rounds',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$, 'error', 'table_paused',
    p_setup => $q$select pg_temp.open_t5(); update public.shop_restaurant_settings set table_ordering_paused = true where shop_id = pg_temp.demo_id()$q$)),
('place_order', 'table: a 2nd waiting round from the same phone is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'))$q$, 'error', 'table_waiting_limit',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('place_order', 'table: a 3rd waiting round on one table is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('c'))$q$, 'error', 'table_waiting_limit',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.round(pg_temp.dev('b'))$q$)),
('place_order', 'table: more rounds than allowed in 10 minutes are refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$, 'error', 'table_rounds_limit',
    p_setup => $q$select pg_temp.open_t5();
      select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill()); select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$)),
('place_order', 'table: a typed table number is ignored — the link''s table wins',
  pg_temp.sec_check(null, null,
    $q$select public.place_order('kefada-demo', 'Sam', '', 'delivery', null, null, null, null, null, null, null, pg_temp.blocks(null), false,
         jsonb_build_object('table_code', repeat('5', 32), 'device', pg_temp.dev('a'), 'table', 'T9'));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.table_number = 'T5' and o.method = 'dine_in' and o.guest_name = 'Sam'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('place_order', 'table: "staff_table" without the staff function is ignored (held as usual)',
  pg_temp.sec_check(null, null,
    $q$select public.place_order('kefada-demo', '', '', 'dine_in', null, null, null, null, null, null, null, pg_temp.blocks(null), false,
         jsonb_build_object('table_code', repeat('5', 32), 'device', pg_temp.dev('a'), 'staff_table', pg_temp.table_id('T5')));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_state = 'held'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('place_order', 'table: an optional phone saves the customer (control)',
  pg_temp.sec_check(null, null,
    $q$select public.place_order('kefada-demo', '', '70 123 456', 'dine_in', null, null, null, null, null, null, null, pg_temp.blocks(null), false,
         jsonb_build_object('table_code', repeat('5', 32), 'device', pg_temp.dev('a')));
       select 1 from public.orders o join public.customers c on c.id = o.customer_id where o.id = pg_temp.last_order_id() and c.phone = '+96170123456'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('database', 'table: held rounds expire after the hold minutes (cancelled, stock back)',
  pg_temp.sec_check(null, null,
    $q$select private.expire_held_rounds(pg_temp.demo_id());
       select 1 from public.orders o where o.id = pg_temp.last_demo_order() and o.status = 'cancelled' and o.cancel_reason = 'Not confirmed in time'
         and (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set')) = 4
         and (select status from public.table_bills where id = o.table_bill_id) = 'cancelled'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'));
      update public.orders set created_at = now() - interval '16 minutes' where id = pg_temp.last_demo_order()$q$)),
('database', 'table: the every-minute job expires held rounds of every shop (no board open)',
  pg_temp.sec_check(null, null,
    $q$select private.expire_all_held_rounds();
       select 1 from public.orders o where o.id = pg_temp.last_demo_order() and o.status = 'cancelled' and o.cancel_reason = 'Not confirmed in time'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'));
      update public.orders set created_at = now() - interval '16 minutes' where id = pg_temp.last_demo_order()$q$)),
('staff', 'table: members can''t run the background expiry job',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select private.expire_all_held_rounds()$q$, 'error', 'permission denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'owner')$q$)),
('database', 'table: a held round inside the hold minutes stays (control)',
  pg_temp.sec_check(null, null,
    $q$select private.expire_held_rounds(pg_temp.demo_id());
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'unconfirmed' and o.kitchen_state = 'held'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('database', 'table: paid dine-in rounds never count as deliveries',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.delivery_outcomes where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id()$q$)),
('database', 'table: table rounds send no order e-mail',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.open_t5()$q$)),

-- who can read what
('anon', 'tables: the public can''t read the QR codes',
  pg_temp.sec_check('anon', null, $q$select code from public.shop_tables$q$, 'denied', p_setup => $q$select pg_temp.tables_on()$q$)),
('other shop', 'tables: another shop can''t read the QR codes',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select code from public.shop_tables where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.tables_on()$q$)),
('staff', 'tables: members read their tables + codes (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select code from public.shop_tables where shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on()$q$)),
('anon', 'tables: the public can''t read bills, phones (devices) or blocks',
  pg_temp.sec_check('anon', null,
    $q$select 1 from public.table_bills union all select 1 from public.table_bill_devices union all select 1 from public.blocked_devices$q$, 'denied',
    p_setup => $q$select pg_temp.open_t5()$q$)),
('other shop', 'tables: another shop sees none of our bills or phones',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.table_bills union all select 1 from public.table_bill_devices union all select 1 from public.table_bill_history$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.open_t5()$q$)),
('staff', 'tables: staff can''t write bills or tables directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.table_bills set status = 'closed'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('anon', 'tables: the bill page function is server-only',
  pg_temp.sec_check('anon', null, $q$select public.table_bill_view('kefada-demo', gen_random_uuid(), repeat('a', 32))$q$, 'denied')),
('authenticated', 'tables: the bill page function is server-only (logged in too)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_call('kefada-demo', repeat('5', 32), gen_random_uuid(), repeat('a', 32), 'waiter')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('server', 'tables: the bill page never shows the fingerprint, names or phones',
  pg_temp.sec_check(null, null,
    $q$select 1 from (select public.table_bill_view('kefada-demo', pg_temp.last_bill(), pg_temp.dev('a')) v) x
        where (x.v ->> 'ok')::boolean and jsonb_array_length(x.v -> 'rounds') = 1
          and x.v::text not like '%' || private.device_hash(pg_temp.dev('a')) || '%'
          and x.v::text not like '%Sam%' and x.v::text not like '%+961%' and x.v::text not like '%70123456%'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on();
      select public.place_order('kefada-demo', 'Sam', '70123456', 'dine_in', null, null, null, null, null, null, null, pg_temp.blocks(null), false,
        jsonb_build_object('table_code', repeat('5', 32), 'device', pg_temp.dev('a')))$q$)),
('server', 'tables: "Call waiter" works before the first round (by the table code)',
  pg_temp.sec_check(null, null,
    $q$select public.table_call('kefada-demo', repeat('5', 32), null, pg_temp.dev('a'), 'waiter');
       select 1 from public.shop_tables where shop_id = pg_temp.demo_id() and name = 'T5' and waiter_called_at is not null$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on()$q$)),
('server', 'tables: a blocked phone can''t call the waiter',
  pg_temp.sec_check(null, null,
    $q$select 1 where (public.table_call('kefada-demo', repeat('5', 32), null, pg_temp.dev('a'), 'waiter') ->> 'ok')::boolean$q$, 'empty',
    p_setup => $q$select pg_temp.tables_on();
      insert into public.blocked_devices (shop_id, device_hash, reason) values (pg_temp.demo_id(), private.device_hash(pg_temp.dev('a')), 'test')$q$)),
('server', 'tables: "Ask for the bill" needs this phone''s open bill',
  pg_temp.sec_check(null, null,
    $q$select 1 where (public.table_call('kefada-demo', repeat('5', 32), pg_temp.last_bill(), pg_temp.dev('b'), 'bill') ->> 'ok')::boolean$q$, 'empty',
    p_setup => $q$select pg_temp.open_t5()$q$)),
('server', 'tables: "Ask for the bill" with an optional phone (control)',
  pg_temp.sec_check(null, null,
    $q$select public.table_call('kefada-demo', repeat('5', 32), pg_temp.last_bill(), pg_temp.dev('a'), 'bill', '70 123 456');
       select 1 from public.table_bills where id = pg_temp.last_bill() and bill_asked_at is not null and receipt_phone = '+96170123456'$q$, 'rows',
    p_setup => $q$select pg_temp.open_t5()$q$)),
('server', 'tables: another phone can''t open this bill''s page',
  pg_temp.sec_check(null, null,
    $q$select 1 where (public.table_bill_view('kefada-demo', pg_temp.last_bill(), pg_temp.dev('b')) ->> 'ok')::boolean$q$, 'empty',
    p_setup => $q$select pg_temp.open_t5()$q$)),

-- staff: confirm, reject, block
('other shop', 'tables: another shop''s staff can''t confirm a round',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.table_round_confirm(pg_temp.last_order_id())$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('other shop', 'tables: another shop''s staff can''t block a phone',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.block_device(pg_temp.last_order_id(), 'spam')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('anon', 'tables: the public can''t confirm rounds',
  pg_temp.sec_check('anon', null, $q$select public.table_round_confirm(gen_random_uuid())$q$, 'denied')),
('staff', 'tables: "Confirm → kitchen" sends the round and approves the phone (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_round_confirm(pg_temp.last_order_id());
       select 1 from public.orders o join public.table_bill_devices d on d.bill_id = o.table_bill_id and d.device_hash = o.device_hash
        where o.id = pg_temp.last_order_id() and o.kitchen_state = 'new' and d.status = 'approved'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('staff', 'tables: an expired round can''t be confirmed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_round_confirm(pg_temp.last_demo_order())$q$, 'error', 'This round',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'));
      update public.orders set created_at = now() - interval '20 minutes' where id = pg_temp.last_demo_order()$q$)),
('staff', 'tables: "Reject" cancels the held round, stock back',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_round_reject(pg_temp.last_order_id(), 'Not at this table');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'cancelled'
         and (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set')) = 4$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('staff', 'tables: "Block this phone" — logged with reason + who, its held rounds cancelled',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.block_device(pg_temp.last_order_id(), 'Prank orders');
       select 1 from public.blocked_devices b join public.orders o on o.id = pg_temp.last_order_id()
        where b.shop_id = pg_temp.demo_id() and b.reason = 'Prank orders' and b.blocked_by = '00000000-0000-4000-8000-000000000003'
          and b.unblocked_at is null and o.status = 'cancelled'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('staff', 'tables: staff can''t unblock a phone',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.unblock_device((select id from public.blocked_devices limit 1))$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on();
      insert into public.blocked_devices (shop_id, device_hash, reason) values (pg_temp.demo_id(), private.device_hash(pg_temp.dev('a')), 'test')$q$)),
('owner', 'tables: owners unblock a phone (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.unblock_device((select id from public.blocked_devices limit 1));
       select 1 from public.blocked_devices where unblocked_by = '00000000-0000-4000-8000-000000000002'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.tables_on();
      insert into public.blocked_devices (shop_id, device_hash, reason) values (pg_temp.demo_id(), private.device_hash(pg_temp.dev('a')), 'test')$q$)),
('staff', 'tables: staff pause table ordering (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_table_ordering_paused(pg_temp.demo_id(), true);
       select 1 from public.shop_restaurant_settings where shop_id = pg_temp.demo_id() and table_ordering_paused$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on()$q$)),
('other shop', 'tables: another shop can''t pause our table ordering',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.set_table_ordering_paused(pg_temp.demo_id(), true)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.tables_on()$q$)),

-- staff edit everything (totals, TVA, service, stock, history)
('staff', 'edit: quantity 1 → 2 — totals, service 10 % and stock follow',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_edit_line(pg_temp.last_line(), 2, null, 'They want two');
       select 1 from public.orders o join public.table_bills b on b.id = o.table_bill_id
        where o.id = pg_temp.last_order_id() and o.subtotal = 50 and o.total = 50 and b.service_amount = 5
          and (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set')) = 2
          and exists (select 1 from public.table_bill_history h where h.bill_id = b.id and h.reason = 'They want two'
                        and h.before_text like '1 × %' and h.after_text like '2 × %' and h.actor_user_id = '00000000-0000-4000-8000-000000000003')
          and exists (select 1 from public.stock_changes s where s.order_id = o.id and s.reason = 'order_edit')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      update public.table_bills set service_pct = 10 where id = pg_temp.last_bill()$q$)),
('staff', 'edit: more than the stock is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_edit_line(pg_temp.last_line(), 9, null, null)$q$, 'error', 'Not enough stock',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('staff', 'edit: add-ons changed → re-priced like a new order ($25 + Cheese $1)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_edit_line(pg_temp.last_line(), 1, pg_temp.pick('{Cheese}'), null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.subtotal = 26
         and (select count(*) from public.order_items i where i.order_id = o.id) = 1
         and (select count(*) from public.orders x where x.table_bill_id = o.table_bill_id) = 1
         and (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set')) = 3$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.extras_on_blocks(); select pg_temp.open_t5()$q$)),
('staff', 'edit: a round already in the kitchen shows "Changed"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_edit_line(pg_temp.last_line(), 2, null, null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_changed_at is not null and o.kitchen_change_note like 'Changed: 2 ×%'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('staff', 'edit: add items into an existing round (one round, two lines)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_add_items(pg_temp.table_id('T5'), pg_temp.last_order_id(), pg_temp.blocks(null));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.subtotal = 50
         and (select count(*) from public.order_items i where i.order_id = o.id) = 2
         and (select count(*) from public.orders x where x.table_bill_id = o.table_bill_id) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('staff', 'edit: add items as a new round (straight to the kitchen)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_add_items(pg_temp.table_id('T5'), null, pg_temp.blocks(null));
       select 1 from public.orders o where o.table_bill_id = pg_temp.last_bill() and o.round_no = 2 and o.kitchen_state = 'new' and o.device_hash is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('other shop', 'edit: another shop can''t add items to our table',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.table_add_items(pg_temp.table_id('T5'), null, pg_temp.blocks(null))$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.open_t5()$q$)),
('other shop', 'edit: another shop can''t change our lines',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.table_edit_line(pg_temp.last_line(), 2, null, null)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.open_t5()$q$)),
('staff', 'edit: cancel the last line → round cancelled, stock back, table free',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_cancel_line(pg_temp.last_line(), 'Customer changed mind');
       select 1 from public.orders o join public.table_bills b on b.id = o.table_bill_id
        where o.id = pg_temp.last_order_id() and o.status = 'cancelled' and b.status = 'cancelled'
          and (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set')) = 4$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('staff', 'edit: cancelling a line needs a reason',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_cancel_line(pg_temp.last_line(), ' ')$q$, 'error', 'reason',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('staff', 'edit: staff can''t change a price',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_price_line(pg_temp.last_line(), 20, 'Friend')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('owner', 'edit: owners change a price with a reason (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.table_price_line(pg_temp.last_line(), 20, 'Regular customer');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.subtotal = 20 and o.total = 20$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.open_t5()$q$)),
('owner', 'edit: TVA on top 11 % + service 10 %: the round and the service are taxed',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o join public.table_bills b on b.id = o.table_bill_id
        where o.id = pg_temp.last_order_id() and o.tva_amount = 2.75 and o.total = 27.75
          and b.service_amount = 2.5 and b.service_tva = 0.28 and private.bill_total(b.id) = 30.53$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.tva_on(false);
      update public.shop_restaurant_settings set service_pct = 10 where shop_id = pg_temp.demo_id();
      select pg_temp.round(pg_temp.dev('a'))$q$)),

-- staff: move a round / a bill / merge
('staff', 'move: one round to a free table opens a bill there; the phone follows, still approved',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_move_round(pg_temp.last_order_id(), pg_temp.table_id('T3'));
       select 1 from public.orders o join public.table_bills b on b.id = o.table_bill_id
        where o.id = pg_temp.last_order_id() and o.table_number = 'T3' and b.table_id = pg_temp.table_id('T3') and b.status = 'open'
          and exists (select 1 from public.table_bill_devices d where d.bill_id = b.id and d.device_hash = o.device_hash and d.status = 'approved')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('server', 'move: the phone''s session follows the moved round (next round on table T3)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.round(pg_temp.dev('a'), (select b.id from public.table_bills b where b.table_id = pg_temp.table_id('T5')));
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.table_number = 'T3' and o.kitchen_state = 'new' and o.round_no = 2$q$, 'rows',
    p_setup => $q$select pg_temp.open_t5(); select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.as_user('00000000-0000-4000-8000-000000000003');
      select public.table_move_round(pg_temp.last_order_id(), pg_temp.table_id('T3'));
      select pg_temp.as_user(null)$q$)),
('staff', 'move: merge T5''s bill into T3''s — rounds renumbered by time, T3''s service % kept',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_move_bill((select id from public.table_bills where table_id = pg_temp.table_id('T5') and status = 'open'), pg_temp.table_id('T3'));
       select 1 from public.table_bills t3
        where t3.table_id = pg_temp.table_id('T3') and t3.status = 'open' and t3.service_pct = 12
          and (select array_agg(o.round_no order by o.created_at) from public.orders o where o.table_bill_id = t3.id) = '{1,2}'
          and (select count(*) from public.orders o where o.table_bill_id = t3.id and o.table_number = 'T3') = 2
          and exists (select 1 from public.table_bills t5 where t5.table_id = pg_temp.table_id('T5') and t5.status = 'cancelled' and t5.merged_into = t3.id)$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      update public.orders set created_at = now() - interval '30 minutes' where id = pg_temp.last_order_id();
      select pg_temp.round(pg_temp.dev('b'), null, repeat('3', 32)); select pg_temp.approve_last();
      update public.table_bills set service_pct = 12 where table_id = pg_temp.table_id('T3')$q$)),
('staff', 'move: a whole bill to a free table',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_move_bill(pg_temp.last_bill(), pg_temp.table_id('T3'));
       select 1 from public.table_bills b join public.orders o on o.table_bill_id = b.id
        where b.id = pg_temp.last_bill() and b.table_id = pg_temp.table_id('T3') and b.status = 'open' and o.table_number = 'T3'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('other shop', 'move: another shop can''t move our bill',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.table_move_bill(pg_temp.last_bill(), pg_temp.table_id('T3'))$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.open_t5()$q$)),
('staff', 'move: change the table of an old typed-table dine-in order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_set_table(pg_temp.last_order_id(), 't7');
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.table_number = 'T7'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.rest_on();
      update public.shop_restaurant_settings set dine_in_on = true, dine_in_no_qr = true where shop_id = pg_temp.demo_id();
      select pg_temp.order_ex(pg_temp.blocks(null), 'dine_in', '{"table": "5"}')$q$)),

-- staff: close / reopen the bill
('staff', 'close: Cash → every round paid, kitchen done, bill closed (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_close_bill(pg_temp.last_bill(), 'cash');
       select 1 from public.table_bills b where b.id = pg_temp.last_bill() and b.status = 'closed' and b.paid_with = 'cash'
         and not exists (select 1 from public.orders o where o.table_bill_id = b.id and (o.status <> 'paid' or o.kitchen_state <> 'done'))$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill())$q$)),
('staff', 'close: refused while a round waits for an OK',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_close_bill(pg_temp.last_bill(), 'card')$q$, 'error', 'waiting for your OK',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      select pg_temp.round(pg_temp.dev('b'))$q$)),
('other shop', 'close: another shop can''t close our bill',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.table_close_bill(pg_temp.last_bill(), 'cash')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.open_t5()$q$)),
('staff', 'reopen: staff can''t reopen a closed bill',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_reopen_bill(pg_temp.last_bill(), 'Wrong table')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id();
      update public.table_bills set status = 'closed', closed_at = now(), paid_with = 'cash' where id = pg_temp.last_bill()$q$)),
('owner', 'reopen: owners reopen today''s bill — rounds unpaid, check number kept (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.table_reopen_bill(pg_temp.last_bill(), 'Forgot a dessert');
       select 1 from public.table_bills b join public.orders o on o.table_bill_id = b.id
        where b.id = pg_temp.last_bill() and b.status = 'open' and b.reopen_reason = 'Forgot a dessert' and b.check_number = 1 and o.status = 'pending'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id();
      update public.table_bills set status = 'closed', closed_at = now(), paid_with = 'cash' where id = pg_temp.last_bill()$q$)),
('owner', 'reopen: only bills closed today',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.table_reopen_bill(pg_temp.last_bill(), 'Late')$q$, 'error', 'closed today',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.open_t5();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'paid' where id = pg_temp.last_order_id();
      update public.table_bills set status = 'closed', closed_at = now() - interval '2 days', paid_with = 'cash' where id = pg_temp.last_bill()$q$)),

-- owners: tables list + codes
('staff', 'tables list: staff can''t change it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_tables(pg_temp.demo_id(), '[{"name": "T1"}]')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'tables list: owners save, rename (swap) and order tables (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_tables(pg_temp.demo_id(), jsonb_build_array(
         jsonb_build_object('id', pg_temp.table_id('T5'), 'name', 'T3', 'seats', 4),
         jsonb_build_object('id', pg_temp.table_id('T3'), 'name', 't5', 'zone', 'Terrace'),
         jsonb_build_object('name', 'B1', 'visible', false)));
       select 1 from public.shop_tables where shop_id = pg_temp.demo_id() having count(*) = 3
         and bool_or(name = 'T5' and zone = 'Terrace' and code = repeat('3', 32)) and bool_or(name = 'B1' and not visible)$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.tables_on()$q$)),
('owner', 'tables list: a table with bills can''t be removed (hide it)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_tables(pg_temp.demo_id(), jsonb_build_array(jsonb_build_object('id', pg_temp.table_id('T3'), 'name', 'T3')))$q$, 'error', 'hide it',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.open_t5()$q$)),
('owner', 'tables list: bad names are refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_tables(pg_temp.demo_id(), '[{"name": "T 5!"}]')$q$, 'error', 'letters and numbers',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'QR: staff can''t make a new code',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.new_table_code(pg_temp.table_id('T5'))$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.tables_on()$q$)),
('owner', 'QR: owners make a new code (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.new_table_code(pg_temp.table_id('T5'));
       select 1 from public.shop_tables where id = pg_temp.table_id('T5') and code <> repeat('5', 32) and code ~ '^[0-9a-f]{32}$'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.tables_on()$q$)),
('staff', 'settings: staff can''t change the table rules',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_restaurant_settings set service_pct = 10 where shop_id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'settings: owners can''t un-pause by a direct update (function only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_restaurant_settings set table_ordering_paused = false where shop_id = pg_temp.demo_id()$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$));

-- =====================================================================
-- G. CONFIGURATION checks (run as admin; each must find 0 problems)
-- =====================================================================
insert into sec_results (who, test, result) values
('config', 'every table in public has RLS enabled',
  pg_temp.sec_check(null, null, $q$select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity$q$, 'empty')),
('config', 'every SECURITY DEFINER function sets search_path',
  pg_temp.sec_check(null, null, $q$select p.proname from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')$q$, 'empty')),
-- (trigger / event-trigger functions are skipped: they can't be called
--  directly, only by the database itself — e.g. Supabase's own
--  rls_auto_enable() behind the "auto-enable RLS" setting)
('config', 'anon can run NO public function except shop_best_sellers and full_slots',
  pg_temp.sec_check(null, null, $q$select p.proname from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
       and has_function_privilege('anon', p.oid, 'EXECUTE')
       and p.proname not in ('shop_best_sellers', 'full_slots', 'delivery_prices')$q$, 'empty')),
('config', 'logged-in users can run only the allowed public functions',
  pg_temp.sec_check(null, null, $q$select p.proname from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
       and has_function_privilege('authenticated', p.oid, 'EXECUTE')
       and p.proname not in ('get_phone_risk',
                             'confirm_order', 'mark_paid', 'cancel_order', 'mark_refused',
                             'shop_dashboard_summary',
                             'catalog_label_usage', 'rename_catalog_label', 'delete_catalog_label',
                             'save_delivery_settings', 'save_option_presets',
                             'delivery_prices', 'price_list_save', 'set_main_company', 'save_delivery_basics', 'loyalty_save_settings', 'loyalty_month', 'loyalty_brief', 'loyalty_customers', 'loyalty_customer_history', 'loyalty_adjust', 'loyalty_save_game', 'table_bill_set_account', 'customer_lookup', 'order_create', 'order_edit', 'invoices_find', 'order_exchange', 'refund_sent', 'order_email_info', 'order_set_email', 'email_resend', 'customers_find', 'customer_view', 'customer_note_save', 'customer_of_order', 'customers_export', 'customers_exports', 'customer_link', 'customer_unlink', 'customer_links', 'customer_block', 'customer_unblock', 'customer_status', 'stock_waits_list', 'stock_waits_back', 'stock_wait_notified', 'stock_wait_email', 'customer_waits', 'table_bill_reward_remove', 'table_bill_loyalty',
                             'save_product', 'set_value_photos', 'change_stock', 'product_buyers',
                             'save_shop_sections', 'shop_best_sellers', 'create_theme_preview',
                             'save_addon_group', 'delete_addon_group', 'save_item_menu', 'save_deal',
                             'set_sold_out_today', 'set_busy', 'set_orders_paused', 'reorder_menu',
                             'kitchen_accept', 'kitchen_set_state', 'full_slots',
                             'table_round_confirm', 'table_round_reject', 'table_add_items', 'table_edit_line',
                             'table_cancel_line', 'table_price_line', 'table_move_round', 'table_move_bill',
                             'table_set_table', 'table_close_bill', 'table_reopen_bill', 'table_clear_call',
                             'table_expire_held', 'block_device', 'unblock_device', 'set_table_ordering_paused',
                             'save_tables', 'new_table_code',
                             'order_stage', 'orders_bulk', 'live_needs', 'orders_risk',
                             'whish_received', 'whish_to_cash', 'request_deposit', 'deposit_paid', 'order_review_token',
                             'save_delivery_partners', 'orders_handover', 'order_set_tracking', 'order_return',
                             'order_set_company_fee', 'company_collect', 'company_collection_delete',
                             'review_decide', 'review_reply', 'review_remove_photos')$q$, 'empty')),
('config', 'anon can run NO private function',
  pg_temp.sec_check(null, null, $q$select p.proname from pg_proc p
     where p.pronamespace = 'private'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE')$q$, 'empty')),
('config', 'anon has only SELECT, only on catalog tables',
  pg_temp.sec_check(null, null, $q$select table_name, privilege_type from information_schema.role_table_grants
     where grantee = 'anon' and table_schema = 'public'
       and not (privilege_type = 'SELECT'
                and table_name in ('shop_categories', 'shops', 'products', 'product_variants',
                                   'lebanon_governorates', 'lebanon_districts', 'shop_delivery_fees',
                                   'product_option_types', 'product_option_values', 'product_photos',
                                   'order_reviews_public', 'shop_catalog_labels',
                                   'addon_groups', 'addon_options', 'product_addon_groups', 'deal_steps',
                                   'deal_step_items', 'shop_restaurant_settings', 'shop_delivery_areas'))$q$, 'empty')),
('config', 'nobody but admin/server has TRUNCATE / REFERENCES / TRIGGER on any table',
  pg_temp.sec_check(null, null, $q$select table_name, grantee, privilege_type from information_schema.role_table_grants
     where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC')
       and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')$q$, 'empty')),
('config', 'costs, private settings and money are never granted to anon',
  pg_temp.sec_check(null, null, $q$select t from unnest(array['public.product_costs', 'public.addon_option_costs', 'public.deal_item_costs', 'public.shop_private_settings',
       'public.money_entries', 'public.order_history', 'public.shop_option_presets']) t
     where to_regclass(t) is not null and has_table_privilege('anon', t, 'SELECT, INSERT, UPDATE, DELETE')$q$, 'empty')),
('config', 'nobody but admin/server can touch delivery_outcomes',
  pg_temp.sec_check(null, null, $q$select r from unnest(array['anon', 'authenticated']) r
     where has_table_privilege(r, 'public.delivery_outcomes', 'SELECT, INSERT, UPDATE, DELETE')$q$, 'empty')),
('config', 'only the server can write notification_outbox',
  pg_temp.sec_check(null, null, $q$select r from unnest(array['anon', 'authenticated']) r
     where has_table_privilege(r, 'public.notification_outbox', 'INSERT, UPDATE, DELETE')$q$, 'empty')),
('config', 'only the server can run place_order_pay / whish_proof_saved',
  pg_temp.sec_check(null, null, $q$select r, p.proname from unnest(array['anon', 'authenticated']) r
     cross join pg_proc p where p.proname in ('place_order_pay', 'whish_proof_saved') and p.pronamespace = 'public'::regnamespace
       and has_function_privilege(r, p.oid, 'EXECUTE')$q$, 'empty')),
('config', 'only the server can run place_order',
  pg_temp.sec_check(null, null, $q$select r from unnest(array['anon', 'authenticated']) r
     where exists (select 1 from pg_proc p where p.proname = 'place_order' and p.pronamespace = 'public'::regnamespace
                   and has_function_privilege(r, p.oid, 'EXECUTE'))$q$, 'empty')),
('config', 'only the server can run claim_notifications',
  pg_temp.sec_check(null, null, $q$select r from unnest(array['anon', 'authenticated']) r
     where has_function_privilege(r, 'public.claim_notifications(integer)', 'EXECUTE')$q$, 'empty')),
('config', 'phone_hash_salt exists in Vault',
  pg_temp.sec_check(null, null, $q$select 1 from vault.secrets where name = 'phone_hash_salt'$q$, 'rows'));

-- =====================================================================
-- G1. STEP 11 A1: order stage, Orders board moves, bulk, "needs you"
-- =====================================================================
-- Run the next calls as the demo shop's staff member (inside a test's setup).
create or replace function pg_temp.as_staff()
returns void language sql as $f$
  select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
  select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true);
$f$;
-- A refused order at glow-demo for the test phone, made p_age ago.
create or replace function pg_temp.glow_refused(p_age interval)
returns void language plpgsql as $f$
declare v_p uuid; v_o uuid;
begin
  select p.id into v_p from public.products p join public.shops s on s.id = p.shop_id
   where s.slug = 'glow-demo' and p.kind = 'item' and p.is_active
     and not exists (select 1 from public.product_option_types t where t.product_id = p.id)
     and coalesce(p.stock, 9) > 0 order by p.name limit 1;
  perform public.place_order('glow-demo', 'Test', '70123456', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 1', null, null,
    jsonb_build_array(jsonb_build_object('product_id', v_p, 'variant_id', null, 'quantity', 1)), true, '{}'::jsonb);
  v_o := pg_temp.last_order_id();
  update public.orders set status = 'pending' where id = v_o;
  update public.orders set status = 'refused' where id = v_o;
  update public.orders set created_at = now() - p_age where id = v_o;
end;
$f$;

insert into sec_results (who, test, result) values
('db', 'new orders start on the board as "new"',
  pg_temp.sec_check(null, null, $q$select pg_temp.demo_order(); select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'new'$q$, 'rows')),
('anon', 'stage: move an order',
  pg_temp.sec_check('anon', null, $q$select public.order_stage(gen_random_uuid(), 'confirmed')$q$, 'denied')),
('other shop', 'stage: move another shop''s order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('staff', 'stage: confirm = status pending + stage confirmed (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'confirmed');
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'pending' and stage = 'confirmed'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'stage: a new order can''t skip to delivered',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$, 'error', 'Confirm order',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'stage: staff can''t set the stage directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set stage = 'delivered' where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'stage: a company shop can''t use "out for delivery"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'out_for_delivery')$q$, 'error', 'doesn''t deliver this way',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('staff', 'stage: company delivered + cash = still pending ("cash with the company") (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'in_transit'); select public.order_stage(pg_temp.last_order_id(), 'delivered');
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'pending' and stage = 'delivered'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('db', 'stage: a company delivery counts as delivered for the phone''s record (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.delivery_outcomes where order_id = pg_temp.last_order_id() and outcome = 'delivered'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed');
      select public.order_stage(pg_temp.last_order_id(), 'in_transit'); select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('staff', 'stage: own driver delivered = paid (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'out_for_delivery'); select public.order_stage(pg_temp.last_order_id(), 'delivered');
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and stage = 'delivered'$q$, 'rows',
    p_setup => $q$update public.shops set delivery_by = 'own' where id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.demo_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('staff', 'stage: picked up = paid (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'ready'); select public.order_stage(pg_temp.last_order_id(), 'picked_up');
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and stage = 'picked_up'$q$, 'rows',
    p_setup => $q$update public.shops set pickup_on = true where id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.demo_order(p_method => 'pickup', p_gov => null, p_district => null, p_street => null);
      select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('staff', 'stage: a pickup can''t be handed to a delivery company',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'in_transit')$q$, 'error', 'not a delivery',
    p_setup => $q$update public.shops set pickup_on = true where id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.demo_order(p_method => 'pickup', p_gov => null, p_district => null, p_street => null);
      select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('staff', 'stage: Mark paid on an open delivery = delivered; cancel = off the board (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.mark_paid(pg_temp.last_order_id());
       select public.cancel_order((select id from public.orders where shop_id = pg_temp.demo_id() and status = 'unconfirmed' limit 1), 'test');
       select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'delivered'
         and not exists (select 1 from public.orders where shop_id = pg_temp.demo_id() and status = 'cancelled' and stage is not null)$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(p_phone => '70123457'); select pg_temp.demo_order();
      select public.order_stage(pg_temp.last_order_id(), 'confirmed')$q$)),
('staff', 'stage: moves are written to the order history (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.order_history where order_id = pg_temp.last_order_id() and text = 'Handed to the delivery company'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed');
      select public.order_stage(pg_temp.last_order_id(), 'in_transit')$q$)),
('staff', 'stage: the kitchen''s Ready moves the order to ready (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.kitchen_set_state(pg_temp.last_order_id(), 'ready');
       select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'ready'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.rest_on(); select pg_temp.demo_order();
      select public.kitchen_accept(pg_temp.last_order_id(), 10)$q$)),
('staff', 'bulk: confirm several orders at once (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_bulk(pg_temp.demo_id(), array(select id from public.orders where shop_id = pg_temp.demo_id()), 'confirm');
       select 1 where (select count(*) from public.orders where shop_id = pg_temp.demo_id() and stage = 'confirmed') = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70123457'); select pg_temp.demo_order()$q$)),
('staff', 'bulk: one problem = nothing changes',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_bulk(pg_temp.demo_id(), array(select id from public.orders where shop_id = pg_temp.demo_id()), 'delivered')$q$, 'error', 'Confirm order',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70123457'); select pg_temp.demo_order()$q$)),
('staff', 'bulk: another shop''s order can''t be slipped in',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_bulk(pg_temp.demo_id(), array[pg_temp.last_order_id(), (select id from public.orders where shop_id <> pg_temp.demo_id() limit 1)], 'confirm')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('other shop', 'bulk: another shop''s staff can''t act on our orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.orders_bulk(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'confirm')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('staff', 'bulk: more than 200 orders refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_bulk(pg_temp.demo_id(), array(select gen_random_uuid() from generate_series(1, 201)), 'confirm')$q$, 'error', '1 to 200',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'needs you: the public can''t read it',
  pg_temp.sec_check('anon', null, $q$select public.live_needs(pg_temp.demo_id())$q$, 'denied')),
('other shop', 'needs you: another shop''s owner can''t read ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004', $q$select public.live_needs(pg_temp.demo_id())$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', 'needs you: counts new orders, oldest tab = orders (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.live_needs(pg_temp.demo_id()) @> '{"orders": 2, "total": 2, "tab": "orders"}'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70123457'); select pg_temp.demo_order()$q$)),
('staff', 'refused elsewhere: an old refusal at another shop is counted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders_risk(pg_temp.demo_id(), array[pg_temp.last_order_id()]) where refused = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.glow_refused(interval '2 days'); select pg_temp.demo_order()$q$)),
('staff', 'refused elsewhere: a refusal younger than 24 h doesn''t count',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders_risk(pg_temp.demo_id(), array[pg_temp.last_order_id()]) where refused > 0$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.glow_refused(interval '1 hour'); select pg_temp.demo_order()$q$)),
('staff', 'refused elsewhere: only this shop''s orders are answered',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders_risk(pg_temp.demo_id(), array(select id from public.orders where shop_id <> pg_temp.demo_id()))$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.glow_refused(interval '2 days')$q$)),
('anon', 'refused elsewhere: the public can''t ask',
  pg_temp.sec_check('anon', null, $q$select * from public.orders_risk(pg_temp.demo_id(), array[gen_random_uuid()])$q$, 'denied')),
('staff', 'staff can''t change who delivers / the kitchen screen',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set delivery_by = 'own' where id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner sets who delivers + the kitchen screen (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set delivery_by = 'both' where id = pg_temp.demo_id();
       update public.shop_restaurant_settings set kitchen_screen_on = true, kitchen_print_on_confirm = false where shop_id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$));

-- =====================================================================
-- G2. STEP 11 A2: Whish, deposits, payment screenshots
-- =====================================================================
create or replace function pg_temp.whish_on()
returns void language sql as $f$
  update public.shops set whish_on = true, whish_name = 'Demo Shop', whish_number = '+96170000000', pickup_on = true,
         whish_items_only = false
   where slug = 'kefada-demo';
$f$;
-- A Whish (or cash) order for Building Blocks Set, delivery or pickup, placed as the server does.
create or replace function pg_temp.pay_order(p_payment text, p_method text default 'delivery', p_extras jsonb default '{}')
returns jsonb language sql as $f$
  select public.place_order_pay(p_payment, 'kefada-demo', 'Test', '70123456', p_method,
    case when p_method = 'delivery' then 'Beirut' end, case when p_method = 'delivery' then 'Beirut' end,
    case when p_method = 'delivery' then 'Achrafieh' end, null, case when p_method = 'delivery' then 'Street 1' end, null, null,
    jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                                         'variant_id', null, 'quantity', 1)),
    true, p_extras || case when p_method = 'dine_in' then '{"table": "5"}'::jsonb else '{}'::jsonb end)
$f$;
create or replace function pg_temp.proof_path()
returns text language sql as $f$ select shop_id || '/' || id || '/abc123.webp' from public.orders where id = pg_temp.last_order_id() $f$;

insert into sec_results (who, test, result) values
('server', 'whish: refused while the shop has Whish off',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.pay_order('whish')$q$, 'error', 'whish_off')),
('server', 'whish: an order waits for the payment, with a due time (control)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.pay_order('whish');
       select 1 from public.orders where id = pg_temp.last_order_id() and payment_method = 'whish' and whish_status = 'waiting'
         and whish_due_at between now() + interval '29 minutes' and now() + interval '31 minutes'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on()$q$)),
('server', 'whish: the reply says whish (the receipt shows the right payment) (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.pay_order('whish', 'pickup') ->> 'payment_method' = 'whish'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on()$q$)),
('server', 'whish: never for dine-in',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.pay_order('whish', 'dine_in')$q$, 'error', 'whish_off',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.rest_on();
      update public.shop_restaurant_settings set dine_in_on = true, dine_in_no_qr = true where shop_id = pg_temp.demo_id()$q$)),
('server', 'whish: an unknown payment method is refused',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.pay_order('card')$q$, 'error', 'Unknown payment')),
('server', 'cash orders through place_order_pay stay cash (control)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.pay_order('cod'); select 1 from public.orders where id = pg_temp.last_order_id() and payment_method = 'cod' and whish_status is null$q$, 'rows')),
('anon', 'whish: the public can''t place orders through place_order_pay',
  pg_temp.sec_check('anon', null, $q$select pg_temp.pay_order('cod')$q$, 'denied')),
('staff', 'whish: staff can''t call place_order_pay either',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select pg_temp.pay_order('cod')$q$, 'denied', p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'whish received = paid, the order is confirmed and stays on the board (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.whish_received(pg_temp.last_order_id());
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and whish_status = 'received' and stage = 'confirmed'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('staff', 'whish received on a packed order keeps its stage (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.whish_received(pg_temp.last_order_id());
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and stage = 'in_transit'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select public.order_stage(pg_temp.last_order_id(), 'in_transit')$q$)),
('staff', 'whish: a delivered Whish order is not "cash with the company" — it was paid (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_stage(pg_temp.last_order_id(), 'delivered');
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and stage = 'delivered'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.whish_received(pg_temp.last_order_id());
      select public.order_stage(pg_temp.last_order_id(), 'in_transit')$q$)),
('other shop', 'whish: another shop can''t mark our Whish received',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.whish_received(pg_temp.last_order_id())$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('anon', 'whish: the public can''t mark a payment received',
  pg_temp.sec_check('anon', null, $q$select public.whish_received(gen_random_uuid())$q$, 'denied')),
('staff', 'whish: staff can''t change the Whish state directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set whish_status = 'received' where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('staff', 'whish → cash: the customer pays cash instead (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.whish_to_cash(pg_temp.last_order_id());
       select 1 from public.orders where id = pg_temp.last_order_id() and payment_method = 'cod' and whish_status is null$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('server', 'whish screenshot: saved for the order, needs a check (control)',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path());
       select 1 from public.orders where id = pg_temp.last_order_id() and whish_status = 'proof' and whish_proof_path = pg_temp.proof_path()$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'whish screenshot: a file of another order / shop is refused',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), gen_random_uuid() || '/' || pg_temp.last_order_id() || '/abc.webp')$q$, 'error', 'Bad file name',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'whish screenshot: not for cash orders',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path())$q$, 'error', 'not waiting',
    p_setup => $q$select pg_temp.pay_order('cod')$q$)),
('anon', 'whish screenshot: the public can''t save one through the database',
  pg_temp.sec_check('anon', null, $q$select public.whish_proof_saved(gen_random_uuid(), 'x')$q$, 'denied')),
('staff', 'whish screenshot: staff can''t save one either (server only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path())$q$, 'denied',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('staff', 'needs you: a Whish screenshot to check counts (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.live_needs(pg_temp.demo_id()) @> '{"whish": 1, "tab": "orders"}'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path()); select pg_temp.as_staff()$q$)),
('staff', 'payment screenshots: members of the shop can see them (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where private.can_view_payment_proof(pg_temp.proof_path())$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('other shop', 'payment screenshots: another shop''s staff can''t see ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 where private.can_view_payment_proof(pg_temp.proof_path())$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('config', 'payment screenshots: the bucket is private and only readable (no upload policy)',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'payment-proofs' and public
       union all select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
         and policyname ilike '%payment screenshot%' and cmd <> 'SELECT'$q$, 'empty')),
('staff', 'deposit: ask, then mark received (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.request_deposit(pg_temp.last_order_id(), 5); select public.deposit_paid(pg_temp.last_order_id());
       select 1 from public.orders where id = pg_temp.last_order_id() and deposit_status = 'paid' and deposit_amount = 5$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order()$q$)),
('staff', 'deposit: more than the order total is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.request_deposit(pg_temp.last_order_id(), 1000)$q$, 'error', 'at most the order total',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order()$q$)),
('staff', 'deposit: not for Whish orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.request_deposit(pg_temp.last_order_id(), 5)$q$, 'error', 'can''t be asked',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('staff', 'deposit: staff can''t set it directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set deposit_status = 'paid' where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order()$q$)),
('other shop', 'deposit: another shop can''t ask for a deposit on our order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.request_deposit(pg_temp.last_order_id(), 5)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('staff', 'money moves are written to the order history (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (select count(*) from public.order_history where order_id = pg_temp.last_order_id()
                       and text in ('Deposit of $5.00 requested', 'Deposit of $5.00 received')) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.demo_order(); select public.request_deposit(pg_temp.last_order_id(), 5);
      select public.deposit_paid(pg_temp.last_order_id())$q$)),
('other shop', 'review link: another shop can''t read our order''s review token',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.order_review_token(pg_temp.last_order_id())$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('anon', 'review link: the public can''t read review tokens',
  pg_temp.sec_check('anon', null, $q$select public.order_review_token(gen_random_uuid())$q$, 'denied')),
('owner', 'owner turns on Whish with a name and number (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whish_on = true, whish_name = 'Rana', whish_number = '+96171123456', whish_minutes = 45 where id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'Whish can''t be on without a number',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whish_on = true, whish_name = 'Rana' where id = pg_temp.demo_id()$q$, 'error', 'shops_whish_complete',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff can''t change the Whish settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set whish_minutes = 60 where id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.as_staff()$q$));

-- =====================================================================
-- G3. Whish screenshots: limits (files, state, rate limits)
-- =====================================================================
create or replace function pg_temp.proof_path_n(p_name text)
returns text language sql as $f$ select shop_id || '/' || id || '/' || p_name from public.orders where id = pg_temp.last_order_id() $f$;
-- n old tries for this IP, p_age ago (as if uploads had happened).
create or replace function pg_temp.ip_tries(p_ip text, p_n int, p_age interval default '1 minute')
returns void language sql as $f$
  insert into private.upload_tries (kind, key_hash, at)
  select 'ip', private.upload_hash('ip:' || p_ip), now() - p_age from generate_series(1, p_n)
$f$;

insert into sec_results (who, test, result) values
('server', 'screenshot start: a waiting Whish order can take one (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where (public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4') ->> 'left')::int = 2$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'screenshots: two files per order are kept (control)',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'));
       select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a2.jpg'));
       select 1 from public.orders where id = pg_temp.last_order_id() and cardinality(whish_proofs) = 2
         and whish_proof_path = pg_temp.proof_path_n('a2.jpg')$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'screenshots: a 3rd file is refused when saving',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a3.webp'))$q$, 'error', 'proof_too_many',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'));
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a2.webp'))$q$)),
('server', 'screenshots: a 3rd upload is refused before it starts',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4')$q$, 'error', 'proof_too_many',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'));
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a2.webp'))$q$)),
('config', 'screenshots: the database never holds more than 2 per order',
  pg_temp.sec_check(null, null,
    $q$select 1 from pg_constraint where conname = 'orders_whish_proofs_max' and pg_get_constraintdef(oid) ilike '%cardinality(whish_proofs) <= 2%'$q$, 'rows')),
('server', 'screenshots: only WebP / JPEG files (a PNG name is refused)',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.png'))$q$, 'error', 'Bad file name',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'screenshots: a HEIC (not converted) file is refused',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.heic'))$q$, 'error', 'Bad file name',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$)),
('server', 'screenshots: the same file can''t be counted twice',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'))$q$, 'error', 'Bad file name',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'))$q$)),
('config', 'screenshots bucket: private, WebP/JPEG only, max 300 KB',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'payment-proofs'
         and (public or file_size_limit is distinct from 307200 or allowed_mime_types::text[] <> array['image/jpeg', 'image/webp'])$q$, 'empty')),
('server', 'screenshots: refused once the order is paid (start)',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4')$q$, 'error', 'proof_closed',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.whish_received(pg_temp.last_order_id())$q$)),
('server', 'screenshots: refused once the order is paid (save)',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_saved(pg_temp.last_order_id(), pg_temp.proof_path_n('a1.webp'))$q$, 'error', 'proof_closed',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.whish_received(pg_temp.last_order_id())$q$)),
('server', 'screenshots: refused once the order is cancelled',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4')$q$, 'error', 'proof_closed',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('server', 'screenshots: refused for an order that doesn''t exist',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(gen_random_uuid(), '1.2.3.4')$q$, 'error', 'proof_closed')),
('server', 'screenshots: refused once the order switched to cash',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4')$q$, 'error', 'proof_closed',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff();
      select public.whish_to_cash(pg_temp.last_order_id())$q$)),
('server', 'rate limit: 10 tries per IP per hour, the 11th is refused',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '9.9.9.9')$q$, 'error', 'proof_rate_ip',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.ip_tries('9.9.9.9', 10)$q$)),
('server', 'rate limit: another IP is not blocked by it (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.whish_proof_start(pg_temp.last_order_id(), '8.8.8.8') is not null$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.ip_tries('9.9.9.9', 10)$q$)),
('server', 'rate limit: IP tries older than an hour don''t count (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.whish_proof_start(pg_temp.last_order_id(), '9.9.9.9') is not null$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.ip_tries('9.9.9.9', 10, '2 hours')$q$)),
('server', 'rate limit: 5 tries per order per 10 min (from different IPs), the 6th is refused',
  pg_temp.sec_check('service_role', null,
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '10.0.0.6')$q$, 'error', 'proof_rate_order',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_start(pg_temp.last_order_id(), '10.0.0.' || g) from generate_series(1, 5) g$q$)),
('config', 'rate limit: the IP is stored only as a hash',
  pg_temp.sec_check(null, null,
    $q$select 1 from private.upload_tries where key_hash like '%9.9.9.9%' or key_hash !~ '^[0-9a-f]{64}$'
       union all select 1 where not exists (select 1 from private.upload_tries)$q$, 'empty',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish');
      select public.whish_proof_start(pg_temp.last_order_id(), '9.9.9.9')$q$)),
('anon', 'screenshots: the public can''t start an upload through the database',
  pg_temp.sec_check('anon', null, $q$select public.whish_proof_start(gen_random_uuid(), '1.2.3.4')$q$, 'denied')),
('staff', 'screenshots: staff can''t start one either (server only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.whish_proof_start(pg_temp.last_order_id(), '1.2.3.4')$q$, 'denied',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.pay_order('whish'); select pg_temp.as_staff()$q$)),
('anon', 'rate-limit tries are hidden from the public',
  pg_temp.sec_check('anon', null, $q$select 1 from private.upload_tries$q$, 'denied')),
('staff', 'rate-limit tries are hidden from members',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select 1 from private.upload_tries$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('anon', 'screenshots: the public can''t read the file list of an order',
  pg_temp.sec_check('anon', null, $q$select whish_proofs from public.orders$q$, 'denied')),
('other shop', 'screenshots: another shop can''t see our files (control of the storage rule)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 where private.can_view_payment_proof(pg_temp.proof_path_n('a1.jpg'))$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.whish_on(); select pg_temp.pay_order('whish')$q$));

-- =====================================================================
-- G4. STEP 11 B1: delivery companies, drivers, hand-overs, cash with the company
-- =====================================================================
create or replace function pg_temp.as_owner()
returns void language sql as $f$
  select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
  select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
$f$;
create or replace function pg_temp.add_company(p_name text default 'City Express')
returns uuid language sql as $f$
  insert into public.delivery_companies (shop_id, name) values (pg_temp.demo_id(), p_name) returning id
$f$;
create or replace function pg_temp.add_driver(p_name text default 'Karim')
returns uuid language sql as $f$
  insert into public.delivery_drivers (shop_id, name, phone) values (pg_temp.demo_id(), p_name, '+96170111222') returning id
$f$;
create or replace function pg_temp.co()
returns uuid language sql as $f$ select id from public.delivery_companies where shop_id = pg_temp.demo_id() order by created_at, name limit 1 $f$;
create or replace function pg_temp.drv()
returns uuid language sql as $f$ select id from public.delivery_drivers where shop_id = pg_temp.demo_id() order by created_at, name limit 1 $f$;
-- A delivery order confirmed by staff (the shop delivers both ways).
create or replace function pg_temp.confirmed_order()
returns void language sql as $f$
  update public.shops set delivery_by = 'both' where id = pg_temp.demo_id();
  select pg_temp.demo_order();
  select pg_temp.as_staff();
  select public.order_stage(pg_temp.last_order_id(), 'confirmed');
$f$;
-- Delivered by a company, the cash still with the company.
create or replace function pg_temp.cash_with_company()
returns void language sql as $f$
  select pg_temp.confirmed_order();
  select pg_temp.add_company();
  select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
  select public.order_stage(pg_temp.last_order_id(), 'delivered');
$f$;

insert into sec_results (who, test, result) values
('owner', 'delivery lists: the owner saves companies and drivers (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', '[{"name": "City Express", "phone": "01 234 567"}, {"name": "Fast Lane"}]');
       select public.save_delivery_partners(pg_temp.demo_id(), 'driver', '[{"name": "Karim", "phone": "70 111 222"}]');
       select 1 where (select count(*) from public.delivery_companies where shop_id = pg_temp.demo_id()) = 2
         and exists (select 1 from public.delivery_drivers where shop_id = pg_temp.demo_id() and phone = '+96170111222')$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('staff', 'delivery lists: staff can read them (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.delivery_companies where shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.add_company(); select pg_temp.as_staff()$q$)),
('staff', 'delivery lists: staff can''t change them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', '[{"name": "Mine"}]')$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'delivery lists: no direct writes, even by members',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.delivery_companies (shop_id, name) values (pg_temp.demo_id(), 'Direct')$q$, 'denied',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('other shop', 'delivery lists: another shop can''t read ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.delivery_companies where shop_id = pg_temp.demo_id()
       union all select 1 from public.delivery_drivers where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.add_company(); select pg_temp.add_driver()$q$)),
('other shop', 'delivery lists: another shop''s owner can''t save ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', '[]')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('other shop', 'delivery lists: another shop''s company id can''t be taken over',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_delivery_partners((select id from public.shops where slug = 'other-test-shop'), 'company',
         jsonb_build_array(jsonb_build_object('id', current_setting('test.co'), 'name', 'Stolen')))$q$, 'error', 'Not found',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select set_config('test.co', pg_temp.add_company()::text, true)$q$)),
('anon', 'delivery lists: the public can''t read them',
  pg_temp.sec_check('anon', null, $q$select 1 from public.delivery_companies$q$, 'denied')),
('owner', 'delivery lists: HTML in a name is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', '[{"name": "<script>x</script>"}]')$q$, 'error', 'delivery_companies_name_check',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'delivery lists: a driver needs a mobile number (landline refused)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'driver', '[{"name": "Tony", "phone": "01 234 567"}]')$q$, 'error', 'valid Lebanese mobile',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'delivery lists: a company used by orders is hidden, not deleted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company',
         jsonb_build_array(jsonb_build_object('id', (select id from public.delivery_companies where name = 'Other Express' and shop_id = pg_temp.demo_id()), 'name', 'Other Express')));
       select 1 from public.delivery_companies where id = pg_temp.co() and not active$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company(); update public.orders set balance_open = false, stage = 'delivered' where id = pg_temp.last_order_id();
      select pg_temp.add_company('Other Express'); update public.shops set main_company_id = (select id from public.delivery_companies where name = 'Other Express' and shop_id = pg_temp.demo_id()) where id = pg_temp.demo_id();
      select pg_temp.as_owner()$q$)),
('staff', 'hand-over: to a company with a tracking number = batch #1 (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(),
         jsonb_build_object(pg_temp.last_order_id()::text, 'AB-123'));
       select 1 from public.orders o join public.order_handovers h on h.id = o.handover_id
        where o.id = pg_temp.last_order_id() and o.stage = 'in_transit' and o.company_id = pg_temp.co()
          and o.tracking_number = 'AB-123' and h.number = 1 and h.partner_name = 'City Express'$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_company()$q$)),
('staff', 'hand-over: to our own driver = out for delivery (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'driver', pg_temp.drv(), '{}'::jsonb);
       select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'out_for_delivery' and driver_id = pg_temp.drv()$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_driver()$q$)),
('staff', 'hand-over: who takes them must be chosen when the shop has a list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', null, '{}'::jsonb)$q$, 'error', 'Choose who takes',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_company()$q$)),
('staff', 'hand-over: a driver can''t be used as a company',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.drv(), '{}'::jsonb)$q$, 'error', 'Choose one of your',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_driver()$q$)),
('staff', 'hand-over: a hidden company can''t take new orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb)$q$, 'error', 'Choose one of your',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_company(); update public.delivery_companies set active = false$q$)),
('staff', 'hand-over: a bad tracking number refuses the whole batch',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(),
         jsonb_build_object(pg_temp.last_order_id()::text, '<b>1</b>'))$q$, 'error', 'Tracking number',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_company()$q$)),
('staff', 'hand-over: a new (unconfirmed) order can''t be handed over',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb)$q$, 'error', 'Confirm order',
    p_setup => $q$update public.shops set delivery_by = 'both' where id = pg_temp.demo_id(); select pg_temp.demo_order();
      select pg_temp.add_company(); select pg_temp.as_staff()$q$)),
('other shop', 'hand-over: another shop can''t hand over our orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.orders_handover((select id from public.shops where slug = 'other-test-shop'), array[pg_temp.last_order_id()], 'company', null, '{}'::jsonb)$q$, 'error', 'not from this shop',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.confirmed_order()$q$)),
('anon', 'hand-over: the public can''t hand over orders',
  pg_temp.sec_check('anon', null, $q$select public.orders_handover(gen_random_uuid(), array[gen_random_uuid()], 'company', null, '{}'::jsonb)$q$, 'denied')),
('staff', 'hand-overs: members can''t write them directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.order_handovers (shop_id, number, kind) values (pg_temp.demo_id(), 99, 'company')$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('other shop', 'hand-overs: another shop can''t read ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.order_handovers where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.cash_with_company()$q$)),
('staff', 'tracking number added later (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_set_tracking(pg_temp.last_order_id(), 'ZX/99');
       select 1 from public.orders where id = pg_temp.last_order_id() and tracking_number = 'ZX/99'$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company()$q$)),
('other shop', 'tracking number: another shop can''t change ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.order_set_tracking(pg_temp.last_order_id(), 'X1')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.cash_with_company()$q$));

-- =====================================================================
-- G5. STEP 11 B2: returned / failed deliveries
-- =====================================================================
-- A cash delivery order with the company (Building Blocks Set × 1); its stock is remembered in test.stock.
create or replace function pg_temp.on_way()
returns void language sql as $f$
  select pg_temp.confirmed_order();
  select pg_temp.add_company();
  select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
  select set_config('test.stock', (select stock from public.products where id = pg_temp.demo_item('Building Blocks Set'))::text, true);
$f$;
create or replace function pg_temp.stock_now()
returns integer language sql as $f$ select stock from public.products where id = pg_temp.demo_item('Building Blocks Set') $f$;

insert into sec_results (who, test, result) values
('staff', 'returned: refused at the door = refused, stock back, counts on the phone''s record (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'refused' and o.stage = 'returned'
         and pg_temp.stock_now() = current_setting('test.stock')::int + 1
         and exists (select 1 from public.delivery_outcomes d where d.order_id = o.id and d.outcome = 'refused')$q$, 'rows',
    p_setup => $q$select pg_temp.on_way(); select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null)$q$)),
('staff', 'returned: no answer = refused (reason kept) and counted on the refusal record (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'refused' and o.stage = 'returned'
         and o.return_reason = 'no_answer' and o.return_note = 'Phone off'
         and exists (select 1 from public.delivery_outcomes d where d.order_id = o.id and d.outcome = 'refused')$q$, 'rows',
    p_setup => $q$select pg_temp.on_way(); select public.order_return(pg_temp.last_order_id(), 'no_answer', true, 'Phone off')$q$)),
('staff', 'returned: wrong address = cancelled with the reason, NOT on the refusal record (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'cancelled' and o.stage = 'returned'
         and o.cancel_reason = 'Returned: Wrong address — Moved'
         and not exists (select 1 from public.delivery_outcomes d where d.order_id = o.id)$q$, 'rows',
    p_setup => $q$select pg_temp.on_way(); select public.order_return(pg_temp.last_order_id(), 'wrong_address', true, 'Moved')$q$)),
('staff', 'returned: damaged + not back in stock = stock unchanged (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'damaged', false, null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'cancelled' and o.restocked = false
         and pg_temp.stock_now() = current_setting('test.stock')::int$q$, 'rows',
    p_setup => $q$select pg_temp.on_way()$q$)),
('staff', 'returned: a PAID order stays paid, refund owed = total, stock back as "order_returned" (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'wrong_address', true, null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'paid' and o.stage = 'returned'
         and o.refund_owed = o.total and pg_temp.stock_now() = current_setting('test.stock')::int + 1
         and exists (select 1 from public.stock_changes s where s.order_id = o.id and s.reason = 'order_returned')$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); update public.shops set delivery_by = 'both' where id = pg_temp.demo_id();
      select pg_temp.pay_order('whish'); select pg_temp.as_staff(); select public.whish_received(pg_temp.last_order_id());
      select pg_temp.add_company();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
      select set_config('test.stock', pg_temp.stock_now()::text, true)$q$)),
('staff', 'returned: a PAID order refused at the door counts as refused (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.delivery_outcomes d where d.order_id = pg_temp.last_order_id() and d.outcome = 'refused'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); update public.shops set delivery_by = 'both' where id = pg_temp.demo_id();
      select pg_temp.pay_order('whish'); select pg_temp.as_staff(); select public.whish_received(pg_temp.last_order_id());
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', null, '{}'::jsonb);
      select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null)$q$)),
('staff', 'returned: refused with a PAID deposit = refused, deposit kept (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.status = 'refused' and o.deposit_kept = 5
         and o.deposit_status = 'paid' and o.refund_owed is null$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select public.request_deposit(pg_temp.last_order_id(), 5);
      select public.deposit_paid(pg_temp.last_order_id());
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', null, '{}'::jsonb)$q$)),
('staff', 'returned: cash with the company (delivered, not paid) can still come back (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null);
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'refused' and stage = 'returned'$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company()$q$)),
('staff', 'returned: "other" needs a note',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'other', true, '  ')$q$, 'error', 'write what happened',
    p_setup => $q$select pg_temp.on_way()$q$)),
('staff', 'returned: an unknown reason is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'lost', true, null)$q$, 'error', 'Choose why',
    p_setup => $q$select pg_temp.on_way()$q$)),
('staff', 'returned: a note with HTML is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'other', true, '<script>x</script>')$q$, 'error', 'without HTML',
    p_setup => $q$select pg_temp.on_way()$q$)),
('staff', 'returned: an order not on its way yet can''t be returned',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'no_answer', true, null)$q$, 'error', 'can''t be marked returned',
    p_setup => $q$select pg_temp.confirmed_order()$q$)),
('staff', 'returned: twice is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_return(pg_temp.last_order_id(), 'no_answer', true, null)$q$, 'error', 'can''t be marked returned',
    p_setup => $q$select pg_temp.on_way(); select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('staff', 'returned: staff can''t write the return fields directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set refund_owed = 0, return_reason = 'other' where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.on_way()$q$)),
('other shop', 'returned: another shop can''t return our orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.order_return(pg_temp.last_order_id(), 'no_answer', true, null)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.on_way()$q$)),
('anon', 'returned: the public can''t return orders',
  pg_temp.sec_check('anon', null, $q$select public.order_return(gen_random_uuid(), 'no_answer', true, null)$q$, 'denied'));

-- =====================================================================
-- G6. STEP 11 B3: company fees, delivery balances, collections
-- =====================================================================
-- The company delivered the order (fee $3, return fee $2 set on the company first).
create or replace function pg_temp.fees_on()
returns void language sql as $f$
  update public.delivery_price_lists set mode = 'fixed', fixed_fee = 3, return_fee = 2
   where company_id in (select id from public.delivery_companies where shop_id = pg_temp.demo_id());
$f$;
create or replace function pg_temp.delivered_with_fees()
returns void language sql as $f$
  select pg_temp.confirmed_order();
  select pg_temp.add_company();
  select pg_temp.fees_on();
  select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
  select public.order_stage(pg_temp.last_order_id(), 'delivered');
$f$;
create or replace function pg_temp.collect_it(p_received numeric, p_note text default null)
returns jsonb language sql as $f$
  select public.company_collect(pg_temp.demo_id(), pg_temp.co(), array[pg_temp.last_order_id()], p_received, p_note)
$f$;
create or replace function pg_temp.order_total()
returns numeric language sql as $f$ select total from public.orders where id = pg_temp.last_order_id() $f$;

insert into sec_results (who, test, result) values
('staff', 'fees: hand-over keeps the company''s fee on the order and opens its balance (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 3 and balance_open$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('staff', 'fees: no fee on the company = the delivery fee the customer paid (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = delivery_fee and balance_open$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company()$q$)),
('staff', 'fees: own drivers have no balance (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and not balance_open and company_fee is null$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_driver();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'driver', pg_temp.drv(), '{}'::jsonb)$q$)),
('staff', 'fees: staff can change the fee before it is collected (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_set_company_fee(pg_temp.last_order_id(), 4.5);
       select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 4.5$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('staff', 'fees: can''t change once collected',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_set_company_fee(pg_temp.last_order_id(), 1)$q$, 'error', 'can''t change any more',
    p_setup => $q$select pg_temp.delivered_with_fees(); select pg_temp.collect_it(pg_temp.order_total() - 3)$q$)),
('other shop', 'fees: another shop can''t change our fee',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.order_set_company_fee(pg_temp.last_order_id(), 0)$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.delivered_with_fees()$q$)),
('staff', 'collect: cash order = paid, due = total − fee, collection saved with its line (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(pg_temp.order_total() - 3);
       select 1 from public.orders o join public.company_collections k on k.id = o.collection_id
         join public.company_collection_lines l on l.collection_id = k.id and l.order_id = o.id
        where o.id = pg_temp.last_order_id() and o.status = 'paid' and o.stage = 'delivered' and not o.balance_open
          and k.expected = o.total - 3 and k.received = o.total - 3 and k.difference = 0 and k.company_name = 'City Express'
          and l.kind = 'delivered' and l.collect = o.total and l.fee = 3 and l.made_paid$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('staff', 'collect: a different amount needs a note',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(1)$q$, 'error', 'please add a note',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('staff', 'collect: a different amount with a note is saved with the difference (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(pg_temp.order_total() - 4, 'Short $1, they will pay tomorrow');
       select 1 from public.company_collections where shop_id = pg_temp.demo_id() and difference = -1 and note like 'Short%'$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('staff', 'collect: a Whish-paid order = you owe the fee (due = −fee) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(-3);
       select 1 from public.company_collection_lines l where l.order_id = pg_temp.last_order_id() and l.collect = 0 and l.fee = 3 and l.due = -3 and not l.made_paid$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); update public.shops set delivery_by = 'both' where id = pg_temp.demo_id();
      select pg_temp.pay_order('whish'); select pg_temp.as_staff(); select public.whish_received(pg_temp.last_order_id());
      select pg_temp.add_company(); select pg_temp.fees_on();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
      select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('staff', 'collect: a paid deposit is not collected again (due = total − deposit − fee) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(pg_temp.order_total() - 5 - 3);
       select 1 from public.company_collection_lines l where l.order_id = pg_temp.last_order_id() and l.collect = pg_temp.order_total() - 5$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select public.request_deposit(pg_temp.last_order_id(), 5);
      select public.deposit_paid(pg_temp.last_order_id()); select pg_temp.add_company(); select pg_temp.fees_on();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
      select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('staff', 'collect: a returned parcel with a return fee is a minus line (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(-2);
       select 1 from public.company_collection_lines l where l.order_id = pg_temp.last_order_id() and l.kind = 'returned' and l.due = -2$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees(); select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null)$q$)),
('staff', 'collect: a returned parcel without a return fee leaves no balance (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and not balance_open and coalesce(company_return_fee, 0) = 0$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company(); select public.order_return(pg_temp.last_order_id(), 'wrong_address', true, null)$q$)),
('staff', 'collect: an order still on its way can''t be collected',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(0, 'x')$q$, 'error', 'not waiting to be collected',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_company();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb)$q$)),
('staff', 'collect: an order of another company can''t be collected here',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.company_collect(pg_temp.demo_id(), current_setting('test.co2')::uuid, array[pg_temp.last_order_id()], 0, 'x')$q$, 'error', 'not waiting to be collected',
    p_setup => $q$select pg_temp.delivered_with_fees(); select set_config('test.co2', pg_temp.add_company('Fast Lane')::text, true)$q$)),
('staff', 'collect: twice is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.collect_it(0, 'again')$q$, 'error', 'not waiting to be collected',
    p_setup => $q$select pg_temp.delivered_with_fees(); select pg_temp.collect_it(pg_temp.order_total() - 3)$q$)),
('other shop', 'collect: another shop can''t collect our orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.company_collect((select id from public.shops where slug = 'other-test-shop'), null, array[pg_temp.last_order_id()], 0, 'x')$q$, 'error', 'not from this shop',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.delivered_with_fees()$q$)),
('anon', 'collect: the public can''t collect',
  pg_temp.sec_check('anon', null, $q$select public.company_collect(gen_random_uuid(), null, array[gen_random_uuid()], 0, 'x')$q$, 'denied')),
('staff', 'collections: members can''t write them directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.company_collections (shop_id, number, orders_count, expected, received) values (pg_temp.demo_id(), 9, 1, 0, 0)$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('other shop', 'collections: another shop can''t read ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.company_collections where shop_id = pg_temp.demo_id()
       union all select 1 from public.company_collection_lines l join public.orders o on o.id = l.order_id where o.shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.delivered_with_fees(); select pg_temp.collect_it(pg_temp.order_total() - 3)$q$)),
('staff', 'mark paid can''t skip the collection of a company order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.mark_paid(pg_temp.last_order_id())$q$, 'error', 'Delivery balances',
    p_setup => $q$select pg_temp.delivered_with_fees()$q$)),
('owner', 'undo: the owner undoes today''s collection — the order is due again (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.company_collection_delete(current_setting('test.k')::uuid, 'Wrong envelope');
       select 1 from public.orders o, public.company_collections k
        where o.id = pg_temp.last_order_id() and o.status = 'pending' and o.balance_open and o.collection_id is null
          and k.id = current_setting('test.k')::uuid and k.deleted_at is not null and k.delete_reason = 'Wrong envelope'$q$, 'rows',
    p_setup => $q$select pg_temp.delivered_with_fees();
      select set_config('test.k', pg_temp.collect_it(pg_temp.order_total() - 3) ->> 'collection_id', true); select pg_temp.as_owner()$q$)),
('staff', 'undo: staff can''t undo a collection',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.company_collection_delete(current_setting('test.k')::uuid, 'oops')$q$, 'denied',
    p_setup => $q$select pg_temp.delivered_with_fees();
      select set_config('test.k', pg_temp.collect_it(pg_temp.order_total() - 3) ->> 'collection_id', true)$q$)),
('owner', 'undo: a reason is needed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.company_collection_delete(current_setting('test.k')::uuid, ' ')$q$, 'error', 'write why',
    p_setup => $q$select pg_temp.delivered_with_fees();
      select set_config('test.k', pg_temp.collect_it(pg_temp.order_total() - 3) ->> 'collection_id', true); select pg_temp.as_owner()$q$)),
('owner', 'undo: only a collection made today',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.company_collection_delete(current_setting('test.k')::uuid, 'late')$q$, 'error', 'made today',
    p_setup => $q$select pg_temp.delivered_with_fees();
      select set_config('test.k', pg_temp.collect_it(pg_temp.order_total() - 3) ->> 'collection_id', true);
      update public.company_collections set created_at = now() - interval '2 days' where id = current_setting('test.k')::uuid;
      select pg_temp.as_owner()$q$)),
('other shop', 'undo: another shop''s owner can''t undo ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.company_collection_delete(current_setting('test.k')::uuid, 'x')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.delivered_with_fees();
      select set_config('test.k', pg_temp.collect_it(pg_temp.order_total() - 3) ->> 'collection_id', true)$q$));

-- =====================================================================
-- G7. STEP 11 C1: tracking + My orders (server-only), rate limits, saved addresses
-- =====================================================================
create or replace function pg_temp.tok()
returns text language sql security definer as $f$ select track_token from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.itok()
returns text language sql security definer as $f$ select invoice_token from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.dev()
returns text language sql as $f$ select repeat('ab', 16) $f$;
-- Step 13.5: a website order with an email, then confirmed (unconfirmed → pending).
create or replace function pg_temp.inv_mail()
returns void language plpgsql security definer as $f$
begin
  perform pg_temp.demo_order();
  perform private.set_order_email(pg_temp.last_order_id(), 'Buyer@Example.test');
  update public.orders set status = 'pending' where id = pg_temp.last_order_id();
end $f$;
-- Step 14: the customers list of kefada-demo as staff (searching p_q), and one row of it by phone.
create or replace function pg_temp.cust(p_q text default null, p_filters jsonb default '{}'::jsonb, p_sort text default 'last')
returns jsonb language sql as $f$ select public.customers_find(pg_temp.demo_id(), p_q, p_filters, p_sort) $f$;
create or replace function pg_temp.cust_row(p_phone text default '70123456')
returns jsonb language sql as $f$
  select r from jsonb_array_elements(public.customers_find(pg_temp.demo_id(), p_phone) -> 'rows') r limit 1 $f$;
-- The person of the last order (looked up with admin rights).
create or replace function pg_temp.last_person()
returns uuid language sql security definer as $f$
  select coalesce(p.linked_to, p.id) from public.orders o
    join public.shop_customer_keys k on k.customer_id = o.customer_id
    join public.shop_customers p on p.id = k.person_id
   where o.id = pg_temp.last_order_id() $f$;
-- Step 14.2: the phone person of 70555111 and the email person of test@example.test (kefada-demo).
create or replace function pg_temp.pa()
returns uuid language sql security definer as $f$
  select k.person_id from public.shop_customer_keys k join public.customers c on c.id = k.customer_id
   where c.shop_id = pg_temp.demo_id() and c.phone = '+96170555111' $f$;
create or replace function pg_temp.pb(p_email text default 'test@example.test')
returns uuid language sql security definer as $f$
  select k.person_id from public.shop_customer_keys k join public.customer_accounts a on a.id = k.account_id
   where a.shop_id = pg_temp.demo_id() and a.email = p_email $f$;
create or replace function pg_temp.pc()
returns uuid language sql security definer as $f$
  select k.person_id from public.shop_customer_keys k join public.customers c on c.id = k.customer_id
   where c.shop_id = pg_temp.demo_id() and c.phone = '+96170555222' $f$;
create or replace function pg_temp.glow_person()
returns uuid language sql security definer as $f$
  select k.person_id from public.shop_customer_keys k join public.customers c on c.id = k.customer_id where c.phone = '+96170555222' $f$;
create or replace function pg_temp.gid_orders(p uuid)
returns integer language sql security definer as $f$
  select x.orders from private.customer_rows(pg_temp.demo_id()) x
   where x.gid = (select coalesce(linked_to, id) from public.shop_customers where id = p) $f$;
-- Its "Order confirmed" outbox row.
create or replace function pg_temp.inv_row()
returns uuid language sql security definer as $f$
  select id from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'
$f$;
-- Opens My orders on this "phone" for the last order's customer.
-- The last order's customer's own My orders link (never the tracking link).
create or replace function pg_temp.my_tok()
returns text language sql security definer as $f$
  select l.token from public.customer_my_links l join public.orders o on o.customer_id = l.customer_id where o.id = pg_temp.last_order_id()
$f$;
-- THIS device's sign-in token (64 hex).
create or replace function pg_temp.atok()
returns text language sql as $f$ select repeat('ef', 32) $f$;
-- Signs THIS device in as p_email's account (made when missing), demo shop unless p_shop.
create or replace function pg_temp.acct_in(p_email text default 'test@example.test', p_shop uuid default null)
returns uuid language plpgsql security definer as $f$
declare v uuid; v_shop uuid := coalesce(p_shop, (select id from public.shops where slug = 'kefada-demo'));
begin
  v := private.account_for(v_shop, p_email);
  delete from private.account_sessions where token_hash = private.session_hash(pg_temp.atok());
  insert into private.account_sessions (shop_id, account_id, token_hash) values (v_shop, v, private.session_hash(pg_temp.atok()));
  return v;
end $f$;
-- A demo order with the test email, and this device signed in as that email.
create or replace function pg_temp.my_in()
returns void language sql as $f$
  select pg_temp.demo_order();
  select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
  select pg_temp.acct_in();
$f$;
create or replace function pg_temp.my()
returns jsonb language sql security definer as $f$ select public.account_view((select id from public.shops where slug = 'kefada-demo'), pg_temp.atok()) $f$;
-- Sends a code for p_email; returns the reply (the code is in it: the server emails it).
create or replace function pg_temp.code_send(p_email text default 'test@example.test', p_ip text default '1.1.1.1')
returns jsonb language sql security definer as $f$
  select public.account_code_send((select id from public.shops where slug = 'kefada-demo'), p_email, p_ip) $f$;
create or replace function pg_temp.code_check(p_code text, p_email text default 'test@example.test', p_ip text default '1.1.1.1')
returns jsonb language sql security definer as $f$
  select public.account_code_check((select id from public.shops where slug = 'kefada-demo'), p_email, p_code, p_ip) $f$;
create or replace function pg_temp.fill_hits(p_kind text, p_ip text, p_n int)
returns void language sql security definer as $f$
  insert into private.public_hits (kind, key_hash) select p_kind, private.upload_hash('ip:' || p_ip) from generate_series(1, p_n);
$f$;

insert into sec_results (who, test, result) values
('anon', 'track: the public can''t call order_track (server only)',
  pg_temp.sec_check('anon', null, $q$select public.order_track(repeat('a', 48), '1.1.1.1')$q$, 'denied')),
('staff', 'track: members can''t call order_track (server only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.order_track(repeat('a', 48), '1.1.1.1')$q$, 'denied')),
('server', 'track: the right token shows the order with its lines (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'number' = (select display_number from public.orders where id = pg_temp.last_order_id())
         and jsonb_array_length(public.order_track(pg_temp.tok(), '1.1.1.1') -> 'lines') > 0$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'track: a wrong / malformed token shows nothing',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(repeat('a', 48), '1.1.1.1') is not null or public.order_track('x', '1.1.1.1') is not null$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'track: never the company''s name, the tracking number, costs or phone hashes',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1')::text ~* '(City Express|ZZ-777|cost|phone_hash|wholesale|confirm_token|\+96170123456)'$q$, 'empty',
    p_setup => $q$select pg_temp.cash_with_company(); update public.orders set tracking_number = 'ZZ-777' where id = pg_temp.last_order_id()$q$)),
('server', 'track: a company order says "company" without a driver (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'courier' = 'company' and public.order_track(pg_temp.tok(), '1.1.1.1') -> 'driver' = 'null'::jsonb$q$, 'rows',
    p_setup => $q$select pg_temp.cash_with_company()$q$)),
('server', 'track: an own driver on the way shows the first name only (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') -> 'driver' ->> 'name' = 'Karim'
         and public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'courier' = 'own'$q$, 'rows',
    p_setup => $q$select pg_temp.confirmed_order(); select pg_temp.add_driver('Karim Haddad');
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'driver', pg_temp.drv(), '{}'::jsonb)$q$)),
('server', 'track: an IP over its limit is refused',
  pg_temp.sec_check('service_role', null, $q$select public.order_track(pg_temp.tok(), '9.9.9.9')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.fill_hits('track', '9.9.9.9', 60)$q$)),
('server', 'track: another IP is not slowed down by it (control)',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.order_track(pg_temp.tok(), '8.8.8.8') is not null$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.fill_hits('track', '9.9.9.9', 60)$q$)),
('server', 'invoice link: the right token gives the order and its shop (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where (public.invoice_open(pg_temp.itok(), '1.1.1.1') ->> 'order_id')::uuid = pg_temp.last_order_id()
         and (public.invoice_open(pg_temp.itok(), '1.1.1.1') ->> 'shop_id')::uuid = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'invoice link: a wrong / malformed token (or the TRACKING token) gives nothing',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.invoice_open(repeat('a', 48), '1.1.1.1') is not null or public.invoice_open('x', '1.1.1.1') is not null
         or public.invoice_open(pg_temp.tok(), '1.1.1.1') is not null$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'invoice link: a suspended shop''s invoice is not shown',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.invoice_open(pg_temp.itok(), '1.1.1.1') is not null$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(); update public.shops set is_active = false where id = pg_temp.demo_id()$q$)),
('server', 'invoice link: an IP over its limit (60 / 10 min) is refused',
  pg_temp.sec_check('service_role', null, $q$select public.invoice_open(pg_temp.itok(), '9.9.9.9')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.fill_hits('invoice', '9.9.9.9', 60)$q$)),
('anon', 'invoice link: the public can''t call invoice_open (server only)',
  pg_temp.sec_check('anon', null, $q$select public.invoice_open(repeat('a', 48), '1.1.1.1')$q$, 'denied')),
('staff', 'invoice link: members can''t call invoice_open either',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.invoice_open(repeat('a', 48), '1.1.1.1')$q$, 'denied')),
('database', 'invoice link: every order has its own token, different from its tracking token',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders where invoice_token !~ '^[0-9a-f]{48}$' or invoice_token = track_token
       union all select 1 from public.orders group by invoice_token having count(*) > 1$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'invoice link: the tracking page gets the invoice token (for its "Invoice" link)',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'invoice_token' = pg_temp.itok()$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'invoice link: My account lists the invoice token with each order',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.my() -> 'orders' -> 0 ->> 'invoice_token' ~ '^[0-9a-f]{48}$'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('anon', 'account: the public can''t call the account functions',
  pg_temp.sec_check('anon', null, $q$select public.account_view(gen_random_uuid(), repeat('ef', 32))$q$, 'denied')),
('anon', 'account: the public can''t ask for a code directly (server only)',
  pg_temp.sec_check('anon', null, $q$select public.account_code_send(gen_random_uuid(), 'a@example.test', '1.1.1.1')$q$, 'denied')),
('staff', 'account: members can''t send or check codes',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.account_code_check(gen_random_uuid(), 'a@example.test', '123456', '1.1.1.1')$q$, 'denied')),
('server', 'account: signed in, the customer sees their email and orders (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where jsonb_array_length(pg_temp.my() -> 'orders') > 0 and pg_temp.my() ->> 'email' = 'test@example.test'
         and pg_temp.my() ->> 'first_name' = 'Test'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account: never the phone number',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.my()::text ~ '70123456'$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account (checkout view): the latest name + phone of the email for the pre-fill',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.account_view((select id from public.shops where slug = 'kefada-demo'), pg_temp.atok(), false) -> 'contact' ->> 'phone' = '+96170123456'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account: only this email''s orders (another email''s order isn''t shown)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from jsonb_array_elements(pg_temp.my() -> 'orders') e
         join public.orders o on o.display_number = e ->> 'number' and o.shop_id = pg_temp.demo_id()
        where o.account_id is distinct from (select account_id from public.orders where id = current_setting('test.mine')::uuid)$q$, 'empty',
    p_setup => $q$select pg_temp.my_in(); select set_config('test.mine', pg_temp.last_order_id()::text, true);
      select pg_temp.demo_order(); select private.set_order_email(pg_temp.last_order_id(), 'other@example.test');
      select pg_temp.demo_order()$q$)),
('server', 'account: a signed-out device sees nothing',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.account_view(pg_temp.demo_id(), repeat('cd', 32)) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account: a sign-in for one shop sees nothing in another',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.account_view((select id from public.shops where slug = 'glow-demo'), pg_temp.atok()) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account: after 90 days the sign-in ends',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.my() is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in(); update private.account_sessions set expires_at = now() - interval '1 minute'$q$)),
('server', 'account: "Sign out" ends it',
  pg_temp.sec_check('service_role', null, $q$select public.account_sign_out(pg_temp.demo_id(), pg_temp.atok()); select 1 where pg_temp.my() is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'account: a tracking token is not a sign-in',
  pg_temp.sec_check('service_role', null, $q$select 1 where public.account_view(pg_temp.demo_id(), pg_temp.tok()) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'code: an email with orders gets a 6-digit code (control)',
  pg_temp.sec_check('service_role', null, $q$select 1 where (pg_temp.code_send() ->> 'send')::boolean and pg_temp.code_send() ->> 'code' ~ '^[0-9]{6}$'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'code: an email without orders gets no code (the app says the same thing either way)',
  pg_temp.sec_check('service_role', null, $q$select 1 where (pg_temp.code_send('nobody@example.test') ->> 'send')::boolean
         or pg_temp.code_send('nobody@example.test') ? 'code'$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'code: stored hashed (never the code itself)',
  pg_temp.sec_check(null, null, $q$select 1 from private.account_codes c
       where c.code_hash = current_setting('test.code') or c.salt = current_setting('test.code') or c.code_hash !~ '^[0-9a-f]{64}$'$q$, 'empty',
    p_setup => $q$select pg_temp.my_in(); select set_config('test.code', pg_temp.code_send() ->> 'code', true)$q$)),
('server', 'code: the right code signs this device in (a new session that works)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.account_view(pg_temp.demo_id(), current_setting('test.tok')) ->> 'email' = 'test@example.test'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in();
      select set_config('test.tok', pg_temp.code_check(pg_temp.code_send() ->> 'code') ->> 'token', true)$q$)),
('server', 'code: a wrong code is refused',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.code_check('000000') ->> 'error' = 'wrong'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.code_send()$q$)),
('server', 'code: after 5 wrong tries even the right code is refused',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.code_check(current_setting('test.code')) ->> 'error' = 'tries'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select set_config('test.code', pg_temp.code_send() ->> 'code', true);
      select pg_temp.code_check(case when current_setting('test.code') = '111111' then '222222' else '111111' end) from generate_series(1, 5)$q$)),
('server', 'code: expires after 10 minutes',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.code_check(current_setting('test.code')) ->> 'error' = 'expired'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select set_config('test.code', pg_temp.code_send() ->> 'code', true);
      update private.account_codes set expires_at = now() - interval '1 second'$q$)),
('server', 'code: works once only',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.code_check(current_setting('test.code')) ->> 'error' = 'expired'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select set_config('test.code', pg_temp.code_send() ->> 'code', true);
      select pg_temp.code_check(current_setting('test.code'))$q$)),
('server', 'code: a new code cancels the older one',
  pg_temp.sec_check(null, null, $q$select 1 where (select count(*) from private.account_codes where used_at is null) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.code_send(); select pg_temp.code_send()$q$)),
('server', 'code: max 3 codes per email per 15 minutes',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.code_send('test@example.test', '2.2.2.2')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.code_send('test@example.test', '3.3.3.3') from generate_series(1, 3)$q$)),
('server', 'code: max 10 codes per email per day',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.code_send()$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.my_in();
      insert into private.public_hits (kind, key_hash, at) select 'acct_send_day', private.upload_hash('mail:test@example.test'), now() - interval '2 hours'
      from generate_series(1, 10)$q$)),
('server', 'code: max 30 code emails per IP per hour (many phones share one IP)',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.code_send('test@example.test', '7.7.7.7')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.fill_hits('acct_send_ip', '7.7.7.7', 30)$q$)),
('server', 'code: 29 from the same IP still go (control)',
  pg_temp.sec_check('service_role', null, $q$select 1 where pg_temp.code_send('test@example.test', '7.7.7.7') ? 'send'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.fill_hits('acct_send_ip', '7.7.7.7', 29)$q$)),
('server', 'code: max 60 code checks per IP per hour',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.code_check('123456', 'test@example.test', '7.7.7.8')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.my_in(); select pg_temp.fill_hits('acct_check_ip', '7.7.7.8', 60)$q$)),
('server', 'code: a made-up email address is refused',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.code_send('not an email')$q$, 'error', 'email_bad')),
('server', 'addresses: a delivery order with an email saves its address for that account (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where jsonb_array_length(pg_temp.my() -> 'addresses') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'addresses: an order without an email saves nothing',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_addresses where shop_id = pg_temp.demo_id() and created_at >= now() - interval '1 minute'$q$, 'empty',
    p_setup => $q$delete from public.customer_addresses where shop_id = pg_temp.demo_id(); select pg_temp.demo_order()$q$)),
('server', 'addresses: the customer can rename their own address (control)',
  pg_temp.sec_check('service_role', null,
    $q$select public.account_save_address(pg_temp.demo_id(), pg_temp.atok(), (pg_temp.my() -> 'addresses' -> 0 ->> 'id')::uuid, '{"label": "Home", "street": "Street 9"}');
       select 1 where pg_temp.my() -> 'addresses' -> 0 ->> 'label' = 'Home'$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'addresses: another account''s address can''t be changed',
  pg_temp.sec_check('service_role', null,
    $q$select public.account_save_address(pg_temp.demo_id(), pg_temp.atok(), current_setting('test.addr')::uuid, '{"label": "Mine"}')$q$,
    'error', 'Address not found',
    p_setup => $q$select pg_temp.demo_order(); select private.set_order_email(pg_temp.last_order_id(), 'other@example.test');
      select set_config('test.addr', (select a.id::text from public.customer_addresses a join public.customer_accounts c on c.id = a.account_id where c.email = 'other@example.test' limit 1), true);
      select pg_temp.my_in()$q$)),
('server', 'addresses: a signed-out device can''t delete one',
  pg_temp.sec_check('service_role', null,
    $q$select public.account_delete_address(pg_temp.demo_id(), repeat('cd', 32), (pg_temp.my() -> 'addresses' -> 0 ->> 'id')::uuid)$q$,
    'error', 'signed_out', p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'addresses: no HTML in a saved address',
  pg_temp.sec_check('service_role', null,
    $q$select public.account_save_address(pg_temp.demo_id(), pg_temp.atok(), (pg_temp.my() -> 'addresses' -> 0 ->> 'id')::uuid, '{"label": "<b>x</b>"}')$q$,
    'error', 'Bad address', p_setup => $q$select pg_temp.my_in()$q$)),
('staff', 'customer accounts + addresses tables are not readable by members',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.customer_accounts union all select 1 from public.customer_addresses$q$, 'denied', p_setup => $q$select pg_temp.my_in()$q$)),
('anon', 'customer accounts + addresses tables are not readable by the public',
  pg_temp.sec_check('anon', null, $q$select 1 from public.customer_accounts union all select 1 from public.customer_addresses$q$, 'denied')),
('anon', 'sign-in codes and sessions are out of the API''s reach',
  pg_temp.sec_check('anon', null, $q$select 1 from private.account_codes union all select 1 from private.account_sessions$q$, 'denied')),
('server', 'checkout: the email is saved on the order (lower case) with its account',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.orders o join public.customer_accounts a on a.id = o.account_id
        where o.id = pg_temp.last_order_id() and o.customer_email = 'rami@example.test' and a.email = 'rami@example.test'$q$, 'rows',
    p_setup => $q$select pg_temp.pay_order('cod', 'delivery', '{"email": "  Rami@Example.TEST "}')$q$)),
('server', 'checkout: a made-up email is refused (nothing saved)',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.pay_order('cod', 'delivery', '{"email": "rami@"}')$q$, 'error', 'email_bad')),
('server', 'checkout: no email = no account (the order still goes)',
  pg_temp.sec_check('service_role', null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and account_id is null and customer_email is null$q$, 'rows',
    p_setup => $q$select pg_temp.pay_order('cod')$q$)),
('server', 'review page limit: an IP over its limit is refused',
  pg_temp.sec_check('service_role', null, $q$select public.public_hit('review_send', '6.6.6.6')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.fill_hits('review_send', '6.6.6.6', 10)$q$)),
('server', 'review page limit: only the review kinds',
  pg_temp.sec_check('service_role', null, $q$select public.public_hit('track', '6.6.6.6')$q$, 'error', 'Unknown limit')),
('anon', 'review page limit: the public can''t call it',
  pg_temp.sec_check('anon', null, $q$select public.public_hit('review', '6.6.6.6')$q$, 'denied')),
('staff', 'members read the tracking link of their own orders (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and track_token ~ '^[0-9a-f]{48}$'$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.as_staff()$q$)),
('database', 'shop addresses my / orders / track / account are reserved',
  pg_temp.sec_check(null, null, $q$select w from unnest(pg_temp.unblocked_slugs(array['my', 'orders', 'track', 'reviews', 'account'])) as w$q$, 'empty'));

-- =====================================================================
-- G8. STEP 11 C3: My orders — prices + "Rate it"
-- =====================================================================
insert into sec_results (who, test, result) values
('server', 'my orders: items keep the price they were bought at (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where (pg_temp.my() -> 'orders' -> 0 -> 'items' -> 0 ->> 'unit_price')::numeric > 0$q$, 'rows',
    p_setup => $q$select pg_temp.my_in()$q$)),
('server', 'my orders: a paid order of a shop with reviews gets a "Rate it" link (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.my() -> 'orders' -> 0 ->> 'review_token' ~ '^[0-9a-f]{48}$'$q$, 'rows',
    p_setup => $q$update public.shops set reviews_on = true where id = pg_temp.demo_id(); select pg_temp.my_in();
      select pg_temp.as_staff(); select public.confirm_order(pg_temp.last_order_id()); select public.mark_paid(pg_temp.last_order_id())$q$)),
('server', 'my orders: no "Rate it" link before the order is paid',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.my() -> 'orders' -> 0 ->> 'review_token' is not null$q$, 'empty',
    p_setup => $q$update public.shops set reviews_on = true where id = pg_temp.demo_id(); select pg_temp.my_in()$q$)),
('server', 'my orders: no "Rate it" link when the shop has reviews off',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.my() -> 'orders' -> 0 ->> 'review_token' is not null$q$, 'empty',
    p_setup => $q$update public.shops set reviews_on = false where id = pg_temp.demo_id(); select pg_temp.my_in();
      select pg_temp.as_staff(); select public.confirm_order(pg_temp.last_order_id()); select public.mark_paid(pg_temp.last_order_id())$q$));

-- =====================================================================
-- G9. STEP 11 C fix: only the separate My orders link opens My orders
-- =====================================================================
insert into sec_results (who, test, result) values
('server', 'account: the old My orders link token is not a sign-in',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.account_view(pg_temp.demo_id(), pg_temp.my_tok()) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.my_in()$q$)),
('database', 'every customer gets a My orders link different from every tracking link (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 where pg_temp.my_tok() ~ '^[0-9a-f]{48}$' and pg_temp.my_tok() <> pg_temp.tok()$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('staff', 'my orders link: members read their customers'' links (to send them) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.customer_my_links where shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.as_staff()$q$)),
('staff', 'my orders link: members can''t change it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.customer_my_links set token = repeat('b', 48) where shop_id = pg_temp.demo_id()$q$, 'denied',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.as_staff()$q$)),
('other shop', 'my orders link: another shop can''t read ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.customer_my_links where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('anon', 'my orders link: the public can''t read any',
  pg_temp.sec_check('anon', null, $q$select 1 from public.customer_my_links$q$, 'denied'));

-- =====================================================================
-- G10. STEP 11 D: verified reviews (one per delivered / picked-up order)
-- =====================================================================
-- A delivered order of the demo shop (reviews on, the shop checks them first).
create or replace function pg_temp.rv_ready()
returns void language sql as $f$
  update public.shops set reviews_on = true, reviews_need_approval = true where id = pg_temp.demo_id();
  select pg_temp.demo_order();
  select pg_temp.pay_last_order();
$f$;
create or replace function pg_temp.rv_send(p_stars integer default 5, p_photos text[] default '{}', p_thumbs jsonb default null)
returns jsonb language sql as $f$
  select public.review_send(pg_temp.review_token(), p_stars, 'Great', true,
    coalesce(p_thumbs, jsonb_build_object(pg_temp.demo_item('Building Blocks Set')::text, 'up')), p_photos)
$f$;
create or replace function pg_temp.rv_id()
returns uuid language sql security definer as $f$ select id from public.order_reviews where order_id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.rv_token_any()
returns text language sql security definer as $f$
  insert into public.order_review_tokens (shop_id, order_id) select shop_id, id from public.orders where id = pg_temp.last_order_id()
  on conflict (order_id) do nothing;
  select token from public.order_review_tokens where order_id = pg_temp.last_order_id()
$f$;

insert into sec_results (who, test, result) values
('server', 'review: a delivered order can be reviewed, waits for the shop (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.rv_send() ->> 'status' = 'pending'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: a picked-up order can be reviewed (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.rv_send() ->> 'status' = 'pending'$q$, 'rows',
    p_setup => $q$update public.shops set pickup_on = true, reviews_on = true where id = pg_temp.demo_id();
      select pg_temp.demo_order(p_method => 'pickup', p_gov => null, p_district => null, p_street => null); select pg_temp.pay_last_order();
      select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'picked_up'$q$)),
('server', 'review: only ONE review per order',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.rv_send(4)$q$, 'error', 'review_done',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('server', 'review: an order not delivered yet can''t be reviewed (even with its token)',
  pg_temp.sec_check('service_role', null,
    $q$select public.review_send(pg_temp.rv_token_any(), 5, 'x', true, null, '{}')$q$, 'error', 'review_closed',
    p_setup => $q$update public.shops set reviews_on = true where id = pg_temp.demo_id(); select pg_temp.demo_order()$q$)),
('server', 'review: a returned order can''t be reviewed',
  pg_temp.sec_check('service_role', null,
    $q$select public.review_send(pg_temp.rv_token_any(), 5, 'x', true, null, '{}')$q$, 'error', 'review_closed',
    p_setup => $q$update public.shops set reviews_on = true where id = pg_temp.demo_id(); select pg_temp.on_way();
      select public.order_return(pg_temp.last_order_id(), 'refused_door', true, null)$q$)),
('server', 'review: a made-up token is refused',
  pg_temp.sec_check('service_role', null,
    $q$select public.review_send(repeat('a', 48), 5, 'x', true, null, '{}')$q$, 'error', 'review_closed',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: shop with reviews off refuses',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.rv_send()$q$, 'error', 'review_closed',
    p_setup => $q$select pg_temp.rv_ready(); update public.shops set reviews_on = false where id = pg_temp.demo_id()$q$)),
('server', 'review: thumbs only for items of THIS order',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.rv_send(5, '{}', jsonb_build_object(pg_temp.demo_item('Cotton T-Shirt')::text, 'up'))$q$, 'error', 'review_thumbs',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: 0 or 6 stars refused',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.rv_send(6)$q$, 'error', 'review_stars',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: a photo of ANOTHER shop''s folder is refused',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.rv_send(5, array[gen_random_uuid() || '/' || gen_random_uuid() || '.webp'])$q$, 'error', 'review_photos',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: more than 3 photos refused',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.rv_send(5, array(select pg_temp.demo_id() || '/' || gen_random_uuid() || '.webp' from generate_series(1, 4)))$q$, 'error', 'review_photos',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review: 3 photos of the shop''s own folder are saved (control)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.rv_send(5, array(select pg_temp.demo_id() || '/' || gen_random_uuid() || '.webp' from generate_series(1, 3)));
       select 1 from public.order_reviews where id = pg_temp.rv_id() and cardinality(photos) = 3$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('database', 'review: the name shown is "First L." or nothing (Anonymous)',
  pg_temp.sec_check(null, null,
    $q$select 1 where private.short_name('  Rania   Khoury ') = 'Rania K.' and private.short_name('Rania') = 'Rania'
         and private.short_name('') is null$q$, 'rows')),
('server', 'review page: never the phone, prices, address or total',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.review_order(pg_temp.review_token())::text ~* '(phone|price|address|total|\+961)'$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('server', 'review page: an order not delivered gives nothing',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.review_order(pg_temp.rv_token_any()) is not null$q$, 'empty',
    p_setup => $q$update public.shops set reviews_on = true where id = pg_temp.demo_id(); select pg_temp.demo_order()$q$)),
('server', 'review page: after sending, it shows the review (thank-you preview) (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.review_order(pg_temp.review_token()) -> 'review' ->> 'stars' = '5'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('anon', 'review: pending reviews are not public',
  pg_temp.sec_check('anon', null, $q$select 1 from public.order_reviews_public where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('anon', 'review: approved straight away when the shop doesn''t check first (control)',
  pg_temp.sec_check('anon', null, $q$select 1 from public.order_reviews_public where stars = 5 and name_shown = 'Test'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); update public.shops set reviews_need_approval = false where id = pg_temp.demo_id();
      select pg_temp.rv_send()$q$)),
('anon', 'review: the public view never has the order or customer',
  pg_temp.sec_check('anon', null, $q$select order_id from public.order_reviews_public$q$, 'error', 'does not exist')),
('anon', 'review: a thumbs down never shows as "liked"',
  pg_temp.sec_check('anon', null, $q$select 1 from public.order_reviews_public where shop_id = pg_temp.demo_id() and cardinality(liked) > 0$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready(); update public.shops set reviews_need_approval = false where id = pg_temp.demo_id();
      select pg_temp.rv_send(2, '{}', jsonb_build_object(pg_temp.demo_item('Building Blocks Set')::text, 'down'))$q$)),
('anon', 'review: the reviews tables are never public',
  pg_temp.sec_check('anon', null, $q$select 1 from public.order_reviews union all select 1 from public.order_review_items$q$, 'denied')),
('anon', 'review: the public can''t send a review directly',
  pg_temp.sec_check('anon', null, $q$select public.review_send(repeat('a', 48), 5, 'x', true, null, '{}')$q$, 'denied')),
('authenticated', 'review: logged-in users can''t send a review directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_send(repeat('a', 48), 5, 'x', true, null, '{}')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'review: staff read their shop''s reviews (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.order_reviews where id = pg_temp.rv_id()$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_staff()$q$)),
('staff', 'review: staff can''t approve',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.review_decide(pg_temp.rv_id(), 'approved')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_staff()$q$)),
('staff', 'review: nobody edits a review directly (stars, text)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.order_reviews set stars = 1, status = 'approved'$q$, 'denied',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner()$q$)),
('owner', 'review: owner approves → it is public (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_decide(pg_temp.rv_id(), 'approved'); select 1 from public.order_reviews_public where id = pg_temp.rv_id()$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner()$q$)),
('owner', 'review: owner hides → it is gone from the public view',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_decide(pg_temp.rv_id(), 'hidden'); select 1 from public.order_reviews_public where id = pg_temp.rv_id()$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner();
      select public.review_decide(pg_temp.rv_id(), 'approved')$q$)),
('owner', 'review: owner replies, the reply is public with the review (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_reply(pg_temp.rv_id(), 'Thank you!'); select 1 from public.order_reviews_public where reply = 'Thank you!'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner();
      select public.review_decide(pg_temp.rv_id(), 'approved')$q$)),
('owner', 'review: a reply is plain text like the review — "<i>" is kept as typed (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_reply(pg_temp.rv_id(), 'Thanks <i>so</i> much'); select 1 from public.order_reviews where id = pg_temp.rv_id() and reply = 'Thanks <i>so</i> much'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner()$q$)),
('other shop', 'review: another shop''s owner can''t approve, hide or reply',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.review_reply(pg_temp.rv_id(), 'hi')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('other shop', 'review: another shop can''t read our reviews',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.order_reviews union all select 1 from public.order_review_items$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('staff', 'review link: a delivered order without a review gets its link (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.order_review_token(pg_temp.last_order_id()) ~ '^[0-9a-f]{48}$'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.as_staff()$q$)),
('staff', 'review link: none before delivery, none once reviewed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.order_review_token(pg_temp.last_order_id()) is not null
          or public.order_review_token((select id from public.orders where shop_id = pg_temp.demo_id() and status = 'unconfirmed' limit 1)) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_staff()$q$)),
('server', 'track: "Rate your order" once delivered (control), gone after the review',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'review_token' is not null$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('server', 'track: delivered but not yet reviewed shows the review link (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where public.order_track(pg_temp.tok(), '1.1.1.1') ->> 'review_token' ~ '^[0-9a-f]{48}$'$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready()$q$)),
('config', 'review photos: nobody but the server can upload',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into storage.objects (bucket_id, name) values ('review-photos', pg_temp.demo_id() || '/x.webp')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('database', 'old per-item reviews are gone (one system)',
  pg_temp.sec_check(null, null, $q$select 1 where to_regclass('public.product_reviews') is not null$q$, 'empty'));

-- =====================================================================
-- G12. Whish = items only, delivery COMPANY shops (migrations 20261225100000 + 20261226100000)
-- =====================================================================
-- A Whish DELIVERY order at a shop on "items only" (p_by = how the shop delivers); staff can act on it.
create or replace function pg_temp.wi_order(p_method text default 'delivery', p_by text default 'company')
returns void language sql as $f$
  select pg_temp.whish_on();
  update public.shops set whish_items_only = true, delivery_by = p_by where slug = 'kefada-demo';
  select set_config('test.reply', pg_temp.pay_order('whish', p_method)::text, true);
  select pg_temp.as_staff();
$f$;
create or replace function pg_temp.wi_reply()
returns jsonb language sql as $f$ select current_setting('test.reply')::jsonb $f$;
-- A company delivered it.
create or replace function pg_temp.wi_company()
returns void language sql as $f$
  select pg_temp.add_company();
  select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
  select public.order_stage(pg_temp.last_order_id(), 'delivered');
$f$;

-- =====================================================================
-- G13. Delivery price lists (migration 20261228100000)
-- =====================================================================
create or replace function pg_temp.pl(p_company uuid)
returns uuid language sql security definer as $f$
  select id from public.delivery_price_lists where shop_id = pg_temp.demo_id() and company_id is not distinct from p_company $f$;
create or replace function pg_temp.co_named(p_name text)
returns uuid language sql security definer as $f$
  select id from public.delivery_companies where shop_id = pg_temp.demo_id() and name = p_name $f$;
-- Two companies: A Express (Main, fixed $7, return fee $2) and B Fast (fixed $5); the shop delivers by company.
create or replace function pg_temp.two_companies()
returns void language sql as $f$
  update public.shops set delivery_by = 'company', main_company_id = null where id = pg_temp.demo_id();
  select pg_temp.add_company('A Express');
  select pg_temp.add_company('B Fast');
  select private.save_list(pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "fixed", "fixed_fee": 7, "return_fee": 2}');
  select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "fixed", "fixed_fee": 5, "return_fee": 1}');
$f$;
-- A cash delivery order (Beirut), confirmed by staff.
create or replace function pg_temp.pl_order()
returns void language sql as $f$
  select pg_temp.pay_order('cod', 'delivery', '{"email": "test@example.test"}');
  select pg_temp.as_staff();
  select public.order_stage(pg_temp.last_order_id(), 'confirmed');
$f$;
create or replace function pg_temp.hand_to(p_name text)
returns void language sql as $f$
  select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co_named(p_name), '{}'::jsonb);
$f$;

-- =====================================================================
-- G15. Loyalty core (migration 20261230100000)
-- =====================================================================
-- Loyalty on for the demo shop: p_kind stamps|points, any other settings in p_extra (admin).
create or replace function pg_temp.loy(p_kind text, p_extra jsonb default '{}')
returns void language plpgsql as $f$
begin
  update public.shop_loyalty_settings set kind = p_kind, card_reward_kind = 'amount', card_reward_value = 5,
    stamp_min = coalesce((p_extra ->> 'stamp_min')::numeric, 10),
    stamps_per_card = coalesce((p_extra ->> 'per_card')::integer, 8),
    points_per_usd = coalesce((p_extra ->> 'rate')::integer, 10),
    earn_types = coalesce((select array_agg(x) from jsonb_array_elements_text(p_extra -> 'earn') x), array['delivery', 'pickup', 'dine_in'])
  where shop_id = pg_temp.demo_id();
  update public.shops set delivery_by = 'own' where id = pg_temp.demo_id();
end $f$;
-- A delivery order ($25 Building Blocks) confirmed, then marked paid (= delivered).
create or replace function pg_temp.loy_done()
returns void language sql as $f$
  select pg_temp.pl_order();
  select public.mark_paid(pg_temp.last_order_id());
$f$;
create or replace function pg_temp.loy_cust()
returns uuid language sql security definer as $f$ select account_id from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.loy_acct()
returns public.loyalty_accounts language sql security definer as $f$
  select * from public.loyalty_accounts where account_id = pg_temp.loy_cust() $f$;

-- =====================================================================
-- G16. Loyalty: using rewards, table bills, the customer's own view (migration 20261231100000)
-- =====================================================================
create or replace function pg_temp.loy_cust_make(p_email text default 'test@example.test')
returns uuid language sql security definer as $f$ select private.account_for(pg_temp.demo_id(), p_email) $f$;
-- THIS device signed in as p_email.
create or replace function pg_temp.loy_link(p_email text default 'test@example.test')
returns void language sql security definer as $f$ select pg_temp.acct_in(p_email) $f$;
-- A ready reward in the test email's wallet ($5 off by default).
create or replace function pg_temp.loy_wallet(p_kind text default 'amount', p_value numeric default 5, p_min numeric default 0, p_item text default 'Building Blocks Set')
returns uuid language sql security definer as $f$
  insert into public.customer_rewards (shop_id, account_id, source, kind, value, product_id, item_name, min_order, expires_at)
  values (pg_temp.demo_id(), pg_temp.loy_cust_make(), 'card', p_kind, case when p_kind = 'free_item' then null else p_value end,
          case when p_kind = 'free_item' then (select id from public.products where shop_id = pg_temp.demo_id() and name = p_item) end,
          case when p_kind = 'free_item' then p_item end, p_min, now() + interval '30 days')
  returning id $f$;
create or replace function pg_temp.loy_rew()
returns public.customer_rewards language sql security definer as $f$
  select * from public.customer_rewards where account_id = pg_temp.loy_cust_make() order by created_at desc limit 1 $f$;
-- A points reward ($5 off for p_cost points) and the test email's points.
create or replace function pg_temp.loy_points(p_have integer, p_cost integer default 300)
returns uuid language sql security definer as $f$
  select pg_temp.loy('points');
  insert into public.loyalty_accounts (shop_id, account_id, points) values (pg_temp.demo_id(), pg_temp.loy_cust_make(), p_have)
  on conflict (shop_id, account_id) do update set points = excluded.points;
  insert into public.loyalty_rewards (shop_id, name, kind, value, cost) values (pg_temp.demo_id(), '{"en": "$5 off"}', 'amount', 5, p_cost)
  returning id $f$;
-- Checkout WITH a reward (Building Blocks Set $25, delivery $3 by default), the order's email p_email,
-- from THIS device (its sign-in token, if any).
create or replace function pg_temp.loy_pay(p_pick jsonb, p_method text default 'delivery', p_email text default 'test@example.test')
returns jsonb language sql as $f$
  select public.place_order_pay('cod', 'kefada-demo', 'Test', '70123456', p_method,
    case when p_method = 'delivery' then 'Beirut' end, case when p_method = 'delivery' then 'Beirut' end,
    case when p_method = 'delivery' then 'Achrafieh' end, null, case when p_method = 'delivery' then 'Street 1' end, null, null,
    jsonb_build_array(jsonb_build_object('product_id', pg_temp.demo_item('Building Blocks Set'), 'variant_id', null, 'quantity', 1)),
    true, jsonb_build_object('reward', p_pick, 'account_token', pg_temp.atok(), 'email', p_email)
          || case when p_method = 'dine_in' then '{"table": "5"}'::jsonb else '{}'::jsonb end)
$f$;
create or replace function pg_temp.loy_w(p uuid) returns jsonb language sql as $f$ select jsonb_build_object('wallet', p) $f$;
create or replace function pg_temp.lo()
returns public.orders language sql security definer as $f$ select * from public.orders where id = pg_temp.last_order_id() $f$;
-- Confirmed then paid (= delivered, own drivers).
create or replace function pg_temp.loy_finish()
returns void language sql as $f$
  select pg_temp.as_staff();
  select public.order_stage(pg_temp.last_order_id(), 'confirmed');
  select public.mark_paid(pg_temp.last_order_id());
$f$;
-- A table bill on T5 from phone A (approved), this phone linked to it.
create or replace function pg_temp.loy_bill()
returns void language sql as $f$
  select pg_temp.loy('stamps');
  select pg_temp.tables_on();
  select pg_temp.round(pg_temp.dev('a'));
  select pg_temp.approve_last();
  select pg_temp.loy_link();
  select public.table_link_account(pg_temp.last_bill(), pg_temp.atok());
$f$;
create or replace function pg_temp.loy_close()
returns void language sql as $f$
  select pg_temp.as_staff();
  select public.table_close_bill(pg_temp.last_bill(), 'cash');
$f$;

-- =====================================================================
-- G17. Loyalty Part 3: Customers with rewards (migration 20270101150000)
-- =====================================================================
-- A second customer (b@example.test) with a ready $5 reward.
create or replace function pg_temp.loy_b_reward()
returns void language sql security definer as $f$
  insert into public.customer_rewards (shop_id, account_id, source, kind, value, min_order, expires_at)
  values (pg_temp.demo_id(), private.account_for(pg_temp.demo_id(), 'b@example.test'), 'card', 'amount', 5, 0, now() + interval '30 days')
$f$;
create or replace function pg_temp.loy_list(p_ready boolean default false, p_q text default null)
returns setof jsonb language sql as $f$ select jsonb_array_elements(public.loyalty_customers(pg_temp.demo_id(), p_ready, p_q) -> 'customers') $f$;

-- =====================================================================
-- G18. Loyalty Part 4: the game (migration 20270101160000)
-- =====================================================================
create or replace function pg_temp.prize(p_label text, p_kind text, p_value numeric, p_chance numeric, p_max integer default null)
returns jsonb language sql as $f$
  select jsonb_build_object('label', jsonb_build_object('en', p_label), 'kind', p_kind, 'value', p_value, 'chance', p_chance,
                            'month_max', p_max, 'active', true)
$f$;
-- The owner turns on the wheel with these prizes (+ settings), stamp card on.
create or replace function pg_temp.game_on(p_prizes jsonb, p_extra jsonb default '{}')
returns void language plpgsql as $f$
begin
  perform pg_temp.loy('stamps');
  perform pg_temp.as_owner();
  perform public.loyalty_save_game(pg_temp.demo_id(),
    jsonb_build_object('kind', 'wheel', 'types', coalesce(p_extra -> 'types', '["delivery", "pickup"]'::jsonb),
                       'min', coalesce(p_extra ->> 'min', '0'), 'days', 3, 'budget', p_extra ->> 'budget',
                       'prize_days', 30, 'prize_min', coalesce(p_extra ->> 'prize_min', '0')),
    p_prizes);
end;
$f$;
create or replace function pg_temp.gtok() returns text language sql security definer as $f$
  select track_token from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.gplay() returns jsonb language sql as $f$
  select public.game_play(pg_temp.demo_id(), pg_temp.gtok(), '9.9.9.9') $f$;
create or replace function pg_temp.gplays() returns bigint language sql security definer as $f$
  select count(*) from public.game_plays where order_id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.five_off() returns jsonb language sql as $f$
  select jsonb_build_array(pg_temp.prize('$5 off', 'amount', 5, 100)) $f$;

-- =====================================================================
-- G19. Free delivery counts the items AFTER the reward (migration 20270101170000)
-- =====================================================================
-- kefada-demo: free delivery from $20 (its active list); the $25 item alone = free delivery.
create or replace function pg_temp.free_from_20() returns void language sql security definer as $f$
  update public.delivery_price_lists set free_on = true, free_above = 20 where id = private.active_list(pg_temp.demo_id());
  update public.shops set free_delivery_on = true, free_delivery_above = 20 where id = pg_temp.demo_id();
$f$;

-- =====================================================================
-- G20. Fix round LF-1 (migration 20270102100000)
-- =====================================================================
-- Whey Protein 1kg: Chocolate $35, Cookies & Cream $38 (own price).
create or replace function pg_temp.whey(p_flavor text) returns uuid language sql security definer as $f$
  select v.id from public.product_variants v join public.products p on p.id = v.product_id
  where p.shop_id = pg_temp.demo_id() and p.name = 'Whey Protein 1kg' and v.label = p_flavor $f$;
-- A free Whey reward in the test email's wallet (p_flavor null = any option).
create or replace function pg_temp.whey_reward(p_flavor text) returns uuid language sql security definer as $f$
  insert into public.customer_rewards (shop_id, account_id, source, kind, product_id, variant_id, item_name, option_label, expires_at)
  select pg_temp.demo_id(), pg_temp.loy_cust_make(), 'card', 'free_item', p.id, pg_temp.whey(p_flavor), p.name, p_flavor, now() + interval '30 days'
  from public.products p where p.shop_id = pg_temp.demo_id() and p.name = 'Whey Protein 1kg'
  returning id $f$;
create or replace function pg_temp.whey_pay(p_reward uuid, p_flavor text) returns jsonb language sql as $f$
  select public.place_order_pay('cod', 'kefada-demo', 'Test', '70123456', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 1', null, null,
    jsonb_build_array(jsonb_build_object('product_id', (select product_id from public.product_variants where id = pg_temp.whey(p_flavor)),
                                         'variant_id', pg_temp.whey(p_flavor), 'quantity', 1)),
    true, jsonb_build_object('reward', jsonb_build_object('wallet', p_reward), 'account_token', pg_temp.atok(), 'email', 'test@example.test'))
$f$;

-- =====================================================================
-- G21. Step 12 Part 1: sources, rights, loyalty only online (migration 20270103100000)
-- =====================================================================
-- The newest test order becomes one the shop entered (WhatsApp).
create or replace function pg_temp.shop_entered()
returns void language sql security definer as $f$
  update public.orders set source = 'whatsapp' where id = pg_temp.last_order_id()
$f$;

-- =====================================================================
-- G22. Step 12 Part 2: one price engine (migration 20270103110000)
-- =====================================================================
-- The shared engine on the test shop (delivery, now, English, the shop's max pieces).
create or replace function pg_temp.price(p_items jsonb, p_method text default 'delivery')
returns jsonb language sql security definer as $f$
  select private.price_lines(s, r, coalesce(r.restaurant_on, false), p_method, now(), 'en', p_items, s.max_pieces)
  from public.shops s left join public.shop_restaurant_settings r on r.shop_id = s.id
  where s.id = pg_temp.demo_id()
$f$;
create or replace function pg_temp.blocks_n(p_qty integer, p_price numeric default null)
returns jsonb language sql as $f$
  select jsonb_build_array(jsonb_build_object('product_id', pg_temp.demo_item('Building Blocks Set'), 'variant_id', null, 'quantity', p_qty)
         || case when p_price is null then '{}'::jsonb else jsonb_build_object('expected_price', p_price) end)
$f$;

-- =====================================================================
-- G23. Step 12 Part 3: "+ New order" (migration 20270103120000)
-- =====================================================================
-- A delivery order the shop types (WhatsApp, Rami 70 123 456, Beirut, 1 Building Blocks Set $25 + $3 delivery).
create or replace function pg_temp.new_order(p_extra jsonb default '{}')
returns jsonb language sql as $f$
  select public.order_create(pg_temp.demo_id(), jsonb_build_object('method', 'delivery', 'source', 'whatsapp',
    'name', 'Rami', 'phone', '70123456', 'governorate', 'Beirut', 'district', 'Beirut', 'city', 'Achrafieh',
    'street', 'Street 1', 'items', pg_temp.blocks_n(1)) || p_extra)
$f$;
create or replace function pg_temp.no()
returns public.orders language sql security definer as $f$ select * from public.orders where id = pg_temp.last_order_id() $f$;
create or replace function pg_temp.blocks_stock()
returns integer language sql security definer as $f$ select stock from public.products where id = pg_temp.demo_item('Building Blocks Set') $f$;

-- =====================================================================
-- G24. Step 12 Part 4: counter sale (migration 20270103130000)
-- =====================================================================
-- A counter sale: pickup, no customer, 1 Building Blocks Set ($25), paid now.
create or replace function pg_temp.counter(p_extra jsonb default '{}')
returns jsonb language sql as $f$
  select public.order_create(pg_temp.demo_id(), jsonb_build_object('counter', true, 'method', 'pickup', 'items', pg_temp.blocks_n(1)) || p_extra)
$f$;

-- =====================================================================
-- G25. Step 12 Part 5: edit an open order (migration 20270103140000)
-- =====================================================================
-- Edit the newest order. keep(q) = its first line with a new quantity.
create or replace function pg_temp.ed(p_data jsonb)
returns jsonb language sql as $f$ select public.order_edit(pg_temp.last_order_id(), p_data) $f$;
create or replace function pg_temp.keep(p_qty integer)
returns jsonb language sql security definer as $f$
  select jsonb_build_array(jsonb_build_object('line_id', (select i.id from public.order_items i where i.order_id = pg_temp.last_order_id()
    order by i.created_at, i.id limit 1), 'quantity', p_qty)) $f$;
-- A pickup order paid on Whish (no delivery fee): $25 a piece.
create or replace function pg_temp.whish_paid(p_qty integer default 1)
returns void language sql as $f$
  select pg_temp.whish_on();
  select pg_temp.as_staff();
  select pg_temp.new_order(jsonb_build_object('method', 'pickup', 'payment', 'whish', 'items', pg_temp.blocks_n(p_qty)));
  select public.whish_received(pg_temp.last_order_id());
$f$;

-- =====================================================================
-- G26. Step 12 Part 6: the Invoices tab (migration 20270103150000)
-- =====================================================================
-- Is the newest order among invoices_find(...)'s rows?
create or replace function pg_temp.inv(p_q text default null, p_state text default null, p_source text default null, p_from date default null, p_to date default null)
returns boolean language sql as $f$
  select exists (select 1 from jsonb_array_elements(public.invoices_find(pg_temp.demo_id(), p_q, p_state, p_source, p_from, p_to) -> 'rows') r
                  where (r ->> 'id')::uuid = pg_temp.last_order_id())
$f$;
-- The newest bill's row in invoices_find(...) (null = not listed).
create or replace function pg_temp.invb(p_q text default null, p_state text default null, p_source text default null)
returns jsonb language sql as $f$
  select r from jsonb_array_elements(public.invoices_find(pg_temp.demo_id(), p_q, p_state, p_source) -> 'rows') r
   where (r ->> 'id')::uuid = pg_temp.last_bill()
$f$;

-- =====================================================================
-- G27. Step 12 Part 7: Exchange (migration 20270103160000)
-- =====================================================================
-- A finished order: delivered + paid ($25 + $3 delivery), 1 piece unless asked.
create or replace function pg_temp.done_order(p_qty integer default 1)
returns void language sql as $f$
  select pg_temp.as_staff();
  select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(p_qty)));
  select public.mark_paid(pg_temp.last_order_id());
$f$;
-- Exchange the newest order: give back q pieces of its first line (damaged or not), take new items.
create or replace function pg_temp.exch(p_qty integer, p_items jsonb, p_extra jsonb default '{}', p_damaged boolean default false)
returns jsonb language plpgsql as $f$
declare v_orig uuid := pg_temp.last_order_id(); v_line uuid;
begin
  perform set_config('test.orig', v_orig::text, false);
  select i.id into v_line from public.order_items i where i.order_id = v_orig order by i.created_at, i.id limit 1;
  return public.order_exchange(v_orig, jsonb_build_object('returns', jsonb_build_array(jsonb_build_object('line_id', v_line, 'quantity', p_qty, 'damaged', p_damaged)),
    'items', p_items) || p_extra);
end $f$;
create or replace function pg_temp.orig()
returns public.orders language sql security definer as $f$ select * from public.orders where id = current_setting('test.orig')::uuid $f$;

-- =====================================================================
-- G29. Step 14.4: back in stock (migration 20270106130000)
-- =====================================================================
-- kefada-demo with "Tell me when it's back" ON and the Building Blocks Set sold out.
create or replace function pg_temp.bis_on()
returns void language sql security definer as $f$
  update public.shops set back_in_stock_on = true where id = pg_temp.demo_id();
  update public.products set stock = 0 where id = pg_temp.demo_item('Building Blocks Set');
$f$;
create or replace function pg_temp.wadd(p_phone text default '70555111', p_ip text default '9.9.9.9')
returns jsonb language sql security definer as $f$
  select public.stock_wait_add(pg_temp.demo_id(), pg_temp.demo_item('Building Blocks Set'), null, p_phone, null, 'ar', p_ip) $f$;
create or replace function pg_temp.waits()
returns jsonb language sql as $f$ select public.stock_waits_list(pg_temp.demo_id()) $f$;
create or replace function pg_temp.wait_ids(p_phone text)
returns uuid[] language sql security definer as $f$ select array(select id from public.stock_waits where phone = p_phone) $f$;
create or replace function pg_temp.restock()
returns void language sql security definer as $f$
  update public.products set stock = 5 where id = pg_temp.demo_item('Building Blocks Set') $f$;

-- =====================================================================
-- RESULTS
-- =====================================================================
insert into sec_results (who, test, result)
select '=====', 'TOTAL',
       format('%s PASS, %s FAIL, %s SKIP',
              count(*) filter (where result like 'PASS%'),
              count(*) filter (where result like 'FAIL%'),
              count(*) filter (where result like 'SKIP%'))
from sec_results;

select who, test, result from sec_results order by n;