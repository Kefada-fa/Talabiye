-- =====================================================================
-- SECURITY TEST — PART 3 OF 3 (made by scripts/split-security-test.mjs from security_test.sql;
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
-- G11. STEP 11 D fix round
-- =====================================================================
insert into sec_results (who, test, result) values
('owner', 'review: a reply over 500 characters is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.review_reply(pg_temp.rv_id(), repeat('a', 501))$q$, 'error', 'too long',
    p_setup => $q$select pg_temp.rv_ready(); select pg_temp.rv_send(); select pg_temp.as_owner()$q$)),
('anon', 'review: item stars count thumbs up AND down ("rated"), "liked" stays up only',
  pg_temp.sec_check('anon', null,
    $q$select 1 from public.order_reviews_public where shop_id = pg_temp.demo_id() and cardinality(rated) = 1 and cardinality(liked) = 0$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready(); update public.shops set reviews_need_approval = false where id = pg_temp.demo_id();
      select pg_temp.rv_send(2, '{}', jsonb_build_object(pg_temp.demo_item('Building Blocks Set')::text, 'down'))$q$)),
('owner', 'review photos: the owner removes them (paths back, review emptied, history line) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select set_config('test.removed', cardinality(public.review_remove_photos(pg_temp.rv_id()))::text, true);
       select 1 where current_setting('test.removed') = '2'
         and (select cardinality(photos) from public.order_reviews where id = pg_temp.rv_id()) = 0
         and exists (select 1 from public.order_history where order_id = pg_temp.last_order_id() and text = 'Review photos removed (2)')$q$, 'rows',
    p_setup => $q$select pg_temp.rv_ready();
      select pg_temp.rv_send(5, array(select pg_temp.demo_id() || '/' || gen_random_uuid() || '.webp' from generate_series(1, 2)));
      select pg_temp.as_owner()$q$)),
('staff', 'review photos: staff can''t remove them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.review_remove_photos(pg_temp.rv_id())$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.rv_ready();
      select pg_temp.rv_send(5, array[pg_temp.demo_id() || '/' || gen_random_uuid() || '.webp']); select pg_temp.as_staff()$q$)),
('other shop', 'review photos: another shop''s owner can''t remove ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.review_remove_photos(pg_temp.rv_id())$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.rv_ready();
      select pg_temp.rv_send(5, array[pg_temp.demo_id() || '/' || gen_random_uuid() || '.webp'])$q$)),
('server', 'my orders: no "Rate it" once reviewed, even when the review is hidden',
  pg_temp.sec_check('service_role', null,
    $q$select 1 where pg_temp.my() -> 'orders' -> 0 ->> 'review_token' is not null or (pg_temp.my() -> 'orders' -> 0 ->> 'rated')::boolean is not true$q$, 'empty',
    p_setup => $q$select pg_temp.rv_ready(); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.acct_in(); select pg_temp.rv_send();
      update public.order_reviews set status = 'hidden' where id = pg_temp.rv_id()$q$)),
('owner', 'review highlight: several reviews of the shop are saved, even one still waiting for approval (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from (select public.save_shop_sections(pg_temp.demo_id(), jsonb_build_array(jsonb_build_object('id', 'r1', 'type', 'review_highlight', 'visible', true, 'content', jsonb_build_object('all', false, 'review_ids', jsonb_build_array(pg_temp.rv_id())))))) x$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('owner', 'review highlight: another shop''s review can''t be picked',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from (select public.save_shop_sections(pg_temp.demo_id(), jsonb_build_array(jsonb_build_object('id', 'r1', 'type', 'review_highlight', 'visible', true, 'content', jsonb_build_object('all', false, 'review_ids', jsonb_build_array(pg_temp.rv_id(), (select r.id from public.order_reviews r join public.shops sh on sh.id = r.shop_id where sh.slug = 'glow-demo' limit 1))))))) x$q$, 'error', 'Only reviews of your shop',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('owner', 'review highlight: a made-up review id is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from (select public.save_shop_sections(pg_temp.demo_id(), jsonb_build_array(jsonb_build_object('id', 'r1', 'type', 'review_highlight', 'visible', true, 'content', jsonb_build_object('all', false, 'review_ids', jsonb_build_array(gen_random_uuid())))))) x$q$, 'error', 'Only reviews of your shop',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'review highlight: at most 30 reviews',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from (select public.save_shop_sections(pg_temp.demo_id(), jsonb_build_array(jsonb_build_object('id', 'r1', 'type', 'review_highlight', 'visible', true, 'content', jsonb_build_object('all', false, 'review_ids', (select jsonb_agg(pg_temp.rv_id()) from generate_series(1, 31))))))) x$q$, 'error', 'at most 30 reviews',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.rv_ready(); select pg_temp.rv_send()$q$)),
('anon', 'review photos: the public can''t remove them',
  pg_temp.sec_check('anon', null, $q$select public.review_remove_photos(gen_random_uuid())$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('server', 'whish items only: the delivery fee leaves the shop''s order (fee 0, total = items) and goes to courier_fee (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.whish_items_only and o.delivery_fee = 0
         and o.courier_fee > 0 and o.total = o.subtotal - o.discount + o.tva_added$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order()$q$)),
('server', 'whish items only: the customer''s receipt = items + the company''s fee; Whish = the items (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id()
         and (pg_temp.wi_reply() ->> 'whish_amount')::numeric = o.total
         and (pg_temp.wi_reply() ->> 'courier_fee')::numeric = o.courier_fee
         and (pg_temp.wi_reply() ->> 'delivery_fee')::numeric = o.courier_fee
         and (pg_temp.wi_reply() ->> 'total')::numeric = o.total + o.courier_fee$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order()$q$)),
('server', 'whish items only: never for shops with their own drivers — Whish = everything',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and (o.whish_items_only or o.courier_fee is not null or o.delivery_fee = 0)$q$, 'empty',
    p_setup => $q$select pg_temp.wi_order('delivery', 'own')$q$)),
('server', 'whish items only: never with both own drivers and companies either',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and (o.whish_items_only or o.courier_fee is not null)$q$, 'empty',
    p_setup => $q$select pg_temp.wi_order('delivery', 'both')$q$)),
('server', 'whish items only: the shop setting off = Whish pays everything (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and not o.whish_items_only and o.courier_fee is null and o.delivery_fee > 0$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); update public.shops set delivery_by = 'company' where slug = 'kefada-demo'; select pg_temp.pay_order('whish')$q$)),
('server', 'whish items only: pickup is untouched (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and not o.whish_items_only and o.courier_fee is null$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order('pickup')$q$)),
('server', 'whish items only: tracking page = items on Whish, the fee as delivery, cash ready = the fee (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id()
         and (private.track_view(o) ->> 'whish_amount')::numeric = o.total
         and (private.track_view(o) ->> 'delivery_fee')::numeric = o.courier_fee
         and (private.track_view(o) ->> 'total')::numeric = o.total + o.courier_fee
         and (private.track_view(o) ->> 'cash')::numeric = o.courier_fee$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order()$q$)),
('staff', 'whish items only: Whish received = paid (the shop''s money is complete) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.whish_received(pg_temp.last_order_id());
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid' and stage = 'confirmed'$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order()$q$)),
('server', 'whish items only: sheet line = collect the delivery fee (the company keeps it), company fee = it, due $0 (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o, private.balance_line(o) b where o.id = pg_temp.last_order_id()
         and o.courier_fee > 0 and o.company_fee = o.courier_fee and b.collect = o.courier_fee and b.fee = o.courier_fee and b.due = 0$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order(); select public.whish_received(pg_temp.last_order_id()); select pg_temp.wi_company()$q$)),
('server', 'whish items only: free delivery = nothing to collect, the shop owes the company''s fee (minus line) (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o, private.balance_line(o) b where o.id = pg_temp.last_order_id()
         and o.courier_fee is null and o.delivery_fee = 0 and b.collect = 0 and b.fee = 3 and b.due = -3$q$, 'rows',
    p_setup => $q$update public.shops set free_delivery_on = true, free_delivery_above = 1 where slug = 'kefada-demo';
      select pg_temp.wi_order(); select public.whish_received(pg_temp.last_order_id());
      select pg_temp.add_company(); update public.delivery_companies set fee_delivery = 3 where shop_id = pg_temp.demo_id();
      select public.orders_handover(pg_temp.demo_id(), array[pg_temp.last_order_id()], 'company', pg_temp.co(), '{}'::jsonb);
      select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('server', 'whish items only: TVA on top + "TVA on delivery": the courier''s fee carries no TVA, items keep theirs (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.courier_fee > 0 and o.delivery_fee = 0
         and o.tva_amount > 0 and o.tva_amount = (select sum(i.tva_amount) from public.order_items i where i.order_id = o.id)
         and o.tva_added = o.tva_amount and o.total = o.subtotal - o.discount + o.tva_added$q$, 'rows',
    p_setup => $q$update public.shops set tva_on = true, tva_rate = 11, tva_included = false, tva_on_delivery = true where slug = 'kefada-demo';
      select pg_temp.wi_order()$q$)),
('server', 'whish items only: returned after Whish was received = refund owed is the Whish amount (items only) (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.stage = 'returned' and o.status = 'paid'
         and o.refund_owed = o.total and o.total = o.subtotal - o.discount + o.tva_added and o.courier_fee > 0$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order(); select public.whish_received(pg_temp.last_order_id()); select pg_temp.wi_company();
      select public.order_return(pg_temp.last_order_id(), 'refused_door', true)$q$)),
('owner', 'whish items only: delivered before the Whish part is in — collecting from the company leaves it unpaid',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select pg_temp.collect_it(0);
       select 1 from public.orders where id = pg_temp.last_order_id() and status = 'paid'$q$, 'empty',
    p_setup => $q$select pg_temp.wi_order(); select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select pg_temp.wi_company(); select pg_temp.as_owner()$q$)),
('server', 'whish items only: customer pays cash instead = the delivery fee is back in the order total (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.payment_method = 'cod' and not o.whish_items_only
         and o.courier_fee is null and o.delivery_fee > 0 and o.total = o.subtotal - o.discount + o.delivery_fee + o.tva_added
         and private.cash_part(o) = o.total and (private.track_view(o) ->> 'cash')::numeric = o.total$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order(); select public.whish_to_cash(pg_temp.last_order_id())$q$)),
('server', 'whish items only: cash instead with TVA on top + on delivery = the fee''s TVA comes back too (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.payment_method = 'cod' and o.delivery_fee > 0
         and o.tva_amount > (select sum(i.tva_amount) from public.order_items i where i.order_id = o.id)
         and o.total = o.subtotal - o.discount + o.delivery_fee + o.tva_added$q$, 'rows',
    p_setup => $q$update public.shops set tva_on = true, tva_rate = 11, tva_included = false, tva_on_delivery = true where slug = 'kefada-demo';
      select pg_temp.wi_order(); select public.whish_to_cash(pg_temp.last_order_id())$q$)),
('server', 'whish items only: cash instead, then a company delivers = it collects everything (items + fee) (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o, private.balance_line(o) b where o.id = pg_temp.last_order_id()
         and b.collect = o.total and o.company_fee = o.delivery_fee and b.due = o.total - o.delivery_fee$q$, 'rows',
    p_setup => $q$select pg_temp.wi_order(); select public.whish_to_cash(pg_temp.last_order_id()); select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select pg_temp.wi_company()$q$)),
('owner', 'whish items only: the owner changes the shop setting (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whish_items_only = false where id = pg_temp.demo_id() returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'whish items only: staff can''t change the shop setting',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set whish_items_only = false where id = pg_temp.demo_id() returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'whish items only: staff can''t change an order''s fee or the choice',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.orders set courier_fee = 0, whish_items_only = false where id = pg_temp.last_order_id()$q$, 'denied',
    p_setup => $q$select pg_temp.wi_order()$q$)),
('anon', 'whish items only: the money helpers are private',
  pg_temp.sec_check('anon', null, $q$select private.cash_part(o) from public.orders o limit 1$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('staff', 'price lists: members read them (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.delivery_price_lists l where l.shop_id = pg_temp.demo_id() and l.return_fee = 2$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_staff()$q$)),
('other shop', 'price lists: another shop sees none of ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select 1 from public.delivery_price_lists l where l.shop_id = pg_temp.demo_id()
       union all select 1 from public.delivery_price_fees f join public.delivery_price_lists l on l.id = f.list_id where l.shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.add_other_shop_owner()$q$)),
('anon', 'price lists: the public can''t read the tables',
  pg_temp.sec_check('anon', null, $q$select 1 from public.delivery_price_lists$q$, 'denied')),
('anon', 'price lists: the shop page never gets a company name, a return fee or another list',
  pg_temp.sec_check('anon', null,
    $q$select 1 where public.delivery_prices(pg_temp.demo_id())::text ~* 'Express|Fast|return'
         or (public.delivery_prices(pg_temp.demo_id()) ->> 'fixed_fee')::numeric <> 7$q$, 'empty',
    p_setup => $q$select pg_temp.two_companies()$q$)),
('staff', 'price lists: staff can''t change one',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.price_list_save(pg_temp.demo_id(), pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "fixed", "fixed_fee": 1}')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_staff()$q$)),
('other shop', 'price lists: another shop''s owner can''t change ours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.price_list_save((select id from public.shops where slug = 'other-test-shop'), pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "fixed", "fixed_fee": 1}')$q$, 'error', 'Price list not found',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.add_other_shop_owner()$q$)),
('owner', 'price lists: the owner saves a company''s list (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.price_list_save(pg_temp.demo_id(), pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "governorate", "fees": {"Beirut": 4}, "return_fee": 3}');
       select 1 from public.delivery_price_lists l join public.delivery_price_fees f on f.list_id = l.id
        where l.id = pg_temp.pl(pg_temp.co_named('B Fast')) and l.mode = 'governorate' and l.return_fee = 3 and f.governorate = 'Beirut' and f.fee = 4$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner()$q$)),
('owner', 'price lists: the own list never has a return fee',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.price_list_save(pg_temp.demo_id(), pg_temp.pl(null), '{"mode": "fixed", "fixed_fee": 2, "return_fee": 3}');
       select 1 from public.delivery_price_lists where id = pg_temp.pl(null) and return_fee is not null$q$, 'empty',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('server', 'checkout: the Main company''s list is what the customer pays (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and delivery_fee = 7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pay_order('cod')$q$)),
('server', 'checkout: another Main company = its list (switch Main → the fee changes)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and delivery_fee = 5$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); update public.shops set main_company_id = pg_temp.co_named('B Fast') where id = pg_temp.demo_id();
      select pg_temp.pay_order('cod')$q$)),
('server', 'checkout: own drivers = the own list (Beirut $3), not the companies''',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and delivery_fee = 3$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select private.save_list(pg_temp.pl(null), '{"mode": "governorate", "fees": {"Beirut": 3}}');
      update public.shops set delivery_by = 'own' where id = pg_temp.demo_id(); select pg_temp.pay_order('cod')$q$)),
('staff', 'hand-over: the company''s fee = ITS own list (B $5 while the customer paid A''s $7) (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and delivery_fee = 7 and company_fee = 5 and not company_fee_check$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast')$q$)),
('staff', 'hand-over: a later price change never changes a handed-over order',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 5$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast');
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "fixed", "fixed_fee": 9}')$q$)),
('staff', 'free delivery: the customer pays $0, the company fee is still its area fee; cash = items − fee (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o, private.balance_line(o) b where o.id = pg_temp.last_order_id()
       and o.delivery_fee = 0 and o.company_fee = 7 and b.collect = o.total and b.due = o.total - 7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "fixed", "fixed_fee": 7, "free_on": true, "free_above": 1}');
      select pg_temp.pl_order(); select pg_temp.hand_to('A Express'); select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('staff', 'free delivery + already paid (deposit = total): "You owe the company $7" minus line (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o, private.balance_line(o) b where o.id = pg_temp.last_order_id()
       and b.collect = 0 and b.fee = 7 and b.due = -7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "fixed", "fixed_fee": 7, "free_on": true, "free_above": 1}');
      select pg_temp.pl_order(); select public.request_deposit(pg_temp.last_order_id(), pg_temp.order_total()); select public.deposit_paid(pg_temp.last_order_id());
      select pg_temp.hand_to('A Express'); select public.order_stage(pg_temp.last_order_id(), 'delivered')$q$)),
('staff', 'hand-over: an order whose place can''t be matched (governorate order, area list) = the fee the customer paid, marked "check fee"',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = delivery_fee and company_fee_check$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "areas", "areas": [{"name": {"en": "Hamra"}, "fee": 3}]}');
      select pg_temp.pl_order(); select pg_temp.hand_to('B Fast')$q$)),
('staff', 'hand-over: fixing the fee by hand clears "check fee" (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.order_set_company_fee(pg_temp.last_order_id(), 4);
       select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 4 and not company_fee_check$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "areas", "areas": [{"name": {"en": "Hamra"}, "fee": 3}]}');
      select pg_temp.pl_order(); select pg_temp.hand_to('B Fast')$q$)),
('staff', 'returns: the return fee comes from that company''s list (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_return_fee = 1$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast');
      select public.order_return(pg_temp.last_order_id(), 'refused_door', true)$q$)),
('owner', 'companies: the Main company can''t be removed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', jsonb_build_array(jsonb_build_object('id', pg_temp.co_named('B Fast'), 'name', 'B Fast')))$q$, 'error', 'make another company Main first',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner()$q$)),
('owner', 'companies: the Main company can''t be set inactive',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', jsonb_build_array(
         jsonb_build_object('id', pg_temp.co_named('A Express'), 'name', 'A Express', 'active', false),
         jsonb_build_object('id', pg_temp.co_named('B Fast'), 'name', 'B Fast')))$q$, 'error', 'make another company Main first',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner()$q$)),
('owner', 'companies: one with parcels on the way can''t be removed (set it inactive instead)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', jsonb_build_array(jsonb_build_object('id', pg_temp.co_named('A Express'), 'name', 'A Express')))$q$, 'error', 'set it inactive',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast'); select pg_temp.as_owner()$q$)),
('owner', 'companies: … but it can be set inactive; its hand-over stays (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_delivery_partners(pg_temp.demo_id(), 'company', jsonb_build_array(
         jsonb_build_object('id', pg_temp.co_named('A Express'), 'name', 'A Express'),
         jsonb_build_object('id', pg_temp.co_named('B Fast'), 'name', 'B Fast', 'active', false)));
       select 1 from public.delivery_companies c join public.order_handovers h on h.company_id = c.id where c.id = pg_temp.co_named('B Fast') and not c.active$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast'); select pg_temp.as_owner()$q$)),
('owner', 'Main company: the owner picks another one (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.set_main_company(pg_temp.demo_id(), pg_temp.co_named('B Fast'));
       select 1 from public.shops where id = pg_temp.demo_id() and main_company_id = pg_temp.co_named('B Fast')$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner()$q$)),
('staff', 'Main company: staff can''t change it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.set_main_company(pg_temp.demo_id(), pg_temp.co_named('B Fast'))$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_staff()$q$)),
('owner', 'Main company: never one of another shop, nor an inactive one',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.set_main_company(pg_temp.demo_id(), (select id from public.delivery_companies where name = 'Their Co'))$q$, 'error', 'active delivery companies',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner();
      insert into public.delivery_companies (shop_id, name) select id, 'Their Co' from public.shops where slug = 'other-test-shop'$q$)),
('owner', 'Main company: owners can''t set it directly (function only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set main_company_id = null where id = pg_temp.demo_id()$q$, 'denied',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.as_owner()$q$)),
('server', 'who delivers: company → own drivers starts the own list from the Main company''s ($7)',
  pg_temp.sec_check(null, null, $q$select 1 from public.delivery_price_lists where id = pg_temp.pl(null) and mode = 'fixed' and fixed_fee = 7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); update public.delivery_price_lists set customized = false where id = pg_temp.pl(null);
      update public.shops set delivery_by = 'own' where id = pg_temp.demo_id()$q$)),
('server', 'who delivers: an own list the owner saved is never overwritten',
  pg_temp.sec_check(null, null, $q$select 1 from public.delivery_price_lists where id = pg_temp.pl(null) and fixed_fee = 2$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select private.save_list(pg_temp.pl(null), '{"mode": "fixed", "fixed_fee": 2}');
      update public.shops set delivery_by = 'own' where id = pg_temp.demo_id()$q$)),
('server', 'who delivers: back to company = the Main list as it was ($7), nothing lost',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and delivery_fee = 7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); update public.shops set delivery_by = 'own' where id = pg_temp.demo_id();
      update public.shops set delivery_by = 'company' where id = pg_temp.demo_id(); select pg_temp.pay_order('cod')$q$)),
('server', 'new company: its list starts as a copy of what customers see (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.delivery_price_lists where id = pg_temp.pl(pg_temp.co_named('C Late')) and mode = 'fixed' and fixed_fee = 7$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.add_company('C Late')$q$)),
('database', 'moved settings: glow-demo = City Express Main with the shop''s settings + $2 return fee; Fast Lane has its own list',
  pg_temp.sec_check(null, null, $q$select 1 from public.shops s
       join public.delivery_companies c on c.id = s.main_company_id and c.name = 'City Express'
       join public.delivery_price_lists l on l.company_id = c.id and l.return_fee = 2
      where s.slug = 'glow-demo'
        and exists (select 1 from public.delivery_price_lists f join public.delivery_companies x on x.id = f.company_id where x.name = 'Fast Lane Delivery' and x.shop_id = s.id)$q$, 'rows')),
('database', 'moved settings: menu-demo (own drivers) keeps its areas in its own list',
  pg_temp.sec_check(null, null, $q$select 1 from public.shops s join public.delivery_price_lists l on l.id = private.active_list(s.id) and l.company_id is null and l.mode = 'areas'
      where s.slug = 'menu-demo' and exists (select 1 from public.shop_delivery_areas a where a.list_id = l.id and a.visible)$q$, 'rows')),
('database', 'every shop has its own list',
  pg_temp.sec_check(null, null, $q$select s.slug from public.shops s where not exists (select 1 from public.delivery_price_lists l where l.shop_id = s.id and l.company_id is null)$q$, 'empty')),
('anon', 'price lists: the public can''t save or pick a Main company',
  pg_temp.sec_check('anon', null, $q$select public.set_main_company(pg_temp.demo_id(), null)$q$, 'denied'));
-- =====================================================================
-- G14. A company only takes orders it delivers to (migration 20261229100000)
-- =====================================================================
insert into sec_results (who, test, result) values
('staff', 'coverage: a company whose list has no fee for the order''s governorate can''t take it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select pg_temp.hand_to('B Fast')$q$, 'error', 'company_no_coverage',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "governorate", "fees": {"North": 6}}');
      select pg_temp.pl_order(); select pg_temp.as_staff()$q$)),
('staff', 'coverage: nothing is handed over (no hand-over row, the order stays confirmed)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and stage = 'confirmed' and handover_id is null
         and not exists (select 1 from public.order_handovers where shop_id = pg_temp.demo_id())$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "governorate", "fees": {"North": 6}}');
      select pg_temp.pl_order();
      do $d$ begin perform pg_temp.hand_to('B Fast'); exception when others then null; end $d$$q$)),
('staff', 'coverage: bulk = all or nothing (one order outside the area blocks the hand-over)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.orders_handover(pg_temp.demo_id(), array(select id from public.orders where shop_id = pg_temp.demo_id() and stage = 'confirmed'), 'company', pg_temp.co_named('B Fast'), '{}'::jsonb)$q$,
    'error', 'company_no_coverage',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "governorate", "fees": {"Beirut": 4}}');
      select pg_temp.pl_order(); select pg_temp.pl_order();
      update public.orders set governorate = 'North', district = (select d.name from public.lebanon_districts d where d.governorate = 'North' limit 1) where id = pg_temp.last_order_id();
      select pg_temp.as_staff()$q$)),
('staff', 'coverage: the governorate is in the company''s list → handed over with its fee (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 4 and not company_fee_check and stage = 'in_transit'$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "governorate", "fees": {"Beirut": 4}}');
      select pg_temp.pl_order(); select pg_temp.hand_to('B Fast')$q$)),
('staff', 'coverage: a fixed-fee list delivers everywhere (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and company_fee = 5$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies(); select pg_temp.pl_order(); select pg_temp.hand_to('B Fast')$q$)),
('staff', 'coverage: an area list delivers only to its SHOWN areas (a hidden area = doesn''t deliver)',
  pg_temp.sec_check(null, null,
    $q$select private.list_reach(pg_temp.pl(pg_temp.co_named('B Fast')), o) from public.orders o where o.id = pg_temp.last_order_id()
       except select 'no'$q$, 'empty',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "areas", "areas": [{"name": {"en": "Verdun"}, "fee": 3}, {"name": {"en": "Hamra"}, "fee": 3, "visible": false}]}');
      select pg_temp.pl_order(); update public.orders set area_name = 'Hamra' where id = pg_temp.last_order_id()$q$)),
('staff', 'coverage: an area list matches the order''s area by name in any language (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and private.list_reach(pg_temp.pl(pg_temp.co_named('B Fast')), o) = 'yes'$q$, 'rows',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('B Fast')), '{"mode": "areas", "areas": [{"name": {"en": "Hamra", "ar": "الحمرا"}, "fee": 3}]}');
      select pg_temp.pl_order(); update public.orders set area_name = 'الحمرا' where id = pg_temp.last_order_id()$q$)),
('server', 'checkout: customers can only choose a governorate the Main company''s list delivers to',
  pg_temp.sec_check(null, null, $q$select pg_temp.pay_order('cod')$q$, 'error', 'does not deliver to',
    p_setup => $q$select pg_temp.two_companies();
      select private.save_list(pg_temp.pl(pg_temp.co_named('A Express')), '{"mode": "governorate", "fees": {"North": 6}}')$q$)),
('anon', 'coverage: the coverage helper is private',
  pg_temp.sec_check('anon', null, $q$select private.list_reach(null, o) from public.orders o limit 1$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('server', 'loyalty: every shop has a settings row, Off by default',
  pg_temp.sec_check(null, null, $q$select 1 from public.shops s left join public.shop_loyalty_settings l on l.shop_id = s.id where l.shop_id is null
      union all select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shop_loyalty_settings'
        and column_name = 'kind' and column_default not like '''off''%'$q$, 'empty')),
('server', 'loyalty: a paid + delivered order earns 1 stamp',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 1
      and (select count(*) from public.loyalty_ledger where order_id = pg_temp.last_order_id() and kind = 'earn' and qty = 1) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done()$q$)),
('server', 'loyalty: points = floor(products after discounts x points per $1) ($25 x 10 = 250)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 250 and (pg_temp.loy_acct()).stamps = 0$q$, 'rows',
    p_setup => $q$select pg_temp.loy('points'); select pg_temp.loy_done()$q$)),
('server', 'loyalty: an order earns ONCE (settling it again changes nothing)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 1
      and (select count(*) from public.loyalty_ledger where order_id = pg_temp.last_order_id()) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done();
      select private.loyalty_settle(o) from public.orders o where o.id = pg_temp.last_order_id();
      update public.orders set notes = 'again' where id = pg_temp.last_order_id();
      select private.loyalty_settle(o) from public.orders o where o.id = pg_temp.last_order_id()$q$)),
('server', 'loyalty: delivered but NOT paid yet earns nothing (yet)',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order();
      update public.orders set stage = 'delivered' where id = pg_temp.last_order_id()$q$)),
('server', 'loyalty: an order type that isn''t ticked earns nothing ("no stamp" line, reason type_off)',
  pg_temp.sec_check(null, null, $q$select 1 where coalesce((pg_temp.loy_acct()).stamps, 0) = 0
      and exists (select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id() and kind = 'skip' and reason = 'type_off')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps', '{"earn": ["pickup"]}'); select pg_temp.loy_done()$q$)),
('server', 'loyalty: below the stamp minimum earns nothing ("no stamp" line, reason below_min)',
  pg_temp.sec_check(null, null, $q$select 1 where coalesce((pg_temp.loy_acct()).stamps, 0) = 0
      and exists (select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id() and kind = 'skip' and reason = 'below_min')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps', '{"stamp_min": 30}'); select pg_temp.loy_done()$q$)),
('server', 'loyalty: Off = nothing is recorded',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.loy('off'); select pg_temp.loy_done()$q$)),
('server', 'loyalty: a full card puts the reward in the wallet and starts again',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 0 and (pg_temp.loy_acct()).cards_done = 1
      and (select count(*) from public.customer_rewards where account_id = pg_temp.loy_cust() and state = 'ready'
           and source = 'card' and kind = 'amount' and value = 5 and expires_at > now() + interval '89 days') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps', '{"per_card": 2}'); select pg_temp.loy_done(); select pg_temp.loy_done()$q$)),
('server', 'loyalty: a cancelled order never earns',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order();
      select public.cancel_order(pg_temp.last_order_id(), 'Customer changed mind')$q$)),
('server', 'loyalty: a returned order that had earned gives it back (history line)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 0
      and exists (select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id() and kind = 'take_back' and qty = -250 and reason = 'returned')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('points'); select pg_temp.loy_done();
      select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('server', 'loyalty: taking back never goes below 0',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 0
      and exists (select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id() and kind = 'take_back' and qty = -100 and balance = 0)$q$, 'rows',
    p_setup => $q$select pg_temp.loy('points'); select pg_temp.loy_done();
      update public.loyalty_accounts set points = 100 where account_id = pg_temp.loy_cust();
      select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('server', 'loyalty: a returned order takes back the (unused) card it filled (its other stamp stays)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 1 and (pg_temp.loy_acct()).cards_done = 0
      and not exists (select 1 from public.customer_rewards where account_id = pg_temp.loy_cust() and state = 'ready')
      and exists (select 1 from public.customer_rewards where account_id = pg_temp.loy_cust() and state = 'revoked')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps', '{"per_card": 2}'); select pg_temp.loy_done(); select pg_temp.loy_done();
      select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('server', 'loyalty: stamps / points expire after N months without an earning order',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 0
      and exists (select 1 from public.loyalty_ledger where account_id = pg_temp.loy_cust() and kind = 'expire' and qty = -1)$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done();
      update public.loyalty_accounts set expires_at = now() - interval '1 day' where account_id = pg_temp.loy_cust();
      select private.loyalty_expire()$q$)),
('server', 'loyalty: ready rewards past their date expire',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_rewards where account_id = pg_temp.loy_cust() and state = 'expired'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps', '{"per_card": 2}'); select pg_temp.loy_done(); select pg_temp.loy_done();
      update public.customer_rewards set expires_at = now() - interval '1 minute' where account_id = pg_temp.loy_cust();
      select private.loyalty_expire()$q$)),
('server', 'loyalty: switching Stamps -> Points keeps the stamps (hidden, back when switched back)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).stamps = 1 and (pg_temp.loy_acct()).points = 250$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.loy('points'); select pg_temp.loy_done()$q$)),
('owner', 'loyalty: owners save the settings + points rewards',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.loyalty_save_settings(pg_temp.demo_id(),
        '{"kind": "points", "stamp_min": 10, "stamps_per_card": 8, "card_reward_kind": "amount", "card_reward_value": 5,
          "points_per_usd": 10, "earn_types": ["delivery", "pickup"], "use_types": ["delivery"], "expiry_months": 12}',
        '[{"name": {"en": "$5 off"}, "kind": "amount", "value": 5, "cost": 500}]');
       select 1 from public.loyalty_rewards where shop_id = pg_temp.demo_id() and cost = 500$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'loyalty: a stamp card needs its reward (free item without an item is refused)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.loyalty_save_settings(pg_temp.demo_id(),
        '{"kind": "stamps", "stamp_min": 10, "stamps_per_card": 8, "card_reward_kind": "free_item",
          "points_per_usd": 10, "earn_types": ["delivery"], "use_types": ["delivery"]}', '[]')$q$, 'error', 'Choose the free item',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'loyalty: at least one order type must earn',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.loyalty_save_settings(pg_temp.demo_id(),
        '{"kind": "points", "stamps_per_card": 8, "points_per_usd": 10, "earn_types": [], "use_types": ["delivery"]}', '[]')$q$,
    'error', 'at least one kind of order that earns',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'loyalty: a free item must be an item of THIS shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select public.loyalty_save_settings(pg_temp.demo_id(),
        '{"kind": "points", "stamps_per_card": 8, "points_per_usd": 10, "earn_types": ["delivery"], "use_types": ["delivery"]}',
        '[{"name": {"en": "Free"}, "kind": "free_item", "product_id": "%s", "cost": 100}]')$q$,
      (select id from public.products where shop_id <> (select id from public.shops where slug = 'kefada-demo') limit 1)),
    'error', 'Choose the free item',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('staff', 'loyalty: staff can''t change loyalty settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.loyalty_save_settings(pg_temp.demo_id(), '{"kind": "off"}', '[]')$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'loyalty: staff don''t see the settings table (owners only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.shop_loyalty_settings where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'loyalty: staff can''t read the This month numbers',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.loyalty_month(pg_temp.demo_id())$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('owner', 'loyalty: owners read the This month numbers (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 where (public.loyalty_month(pg_temp.demo_id()) ->> 'customers')::integer = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner()$q$)),
('staff', 'loyalty: staff see the order''s loyalty line (stamp card 1/8)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.loyalty_brief(pg_temp.last_order_id()) @> '{"kind": "stamps", "stamps": 1, "per_card": 8}'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done()$q$)),
('auth', 'loyalty: a user of another shop can''t read an order''s loyalty line',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009',
    $q$select public.loyalty_brief(pg_temp.last_order_id())$q$, 'denied',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done()$q$)),
('staff', 'loyalty: accounts, history and wallet are never readable directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from public.loyalty_accounts union all select 1 from public.loyalty_ledger union all select 1 from public.customer_rewards$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('server', 'loyalty: an order without an email earns nothing (loyalty belongs to the email)',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pay_order('cod'); select pg_temp.as_staff();
      select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select public.mark_paid(pg_temp.last_order_id())$q$)),
('anon', 'loyalty: anon reads nothing (settings)',
  pg_temp.sec_check('anon', null, $q$select 1 from public.shop_loyalty_settings$q$, 'denied')),
('anon', 'loyalty: anon can''t call loyalty functions',
  pg_temp.sec_check('anon', null, $q$select public.loyalty_brief(gen_random_uuid())$q$, 'denied')),
('anon', 'loyalty: the earning helpers are private',
  pg_temp.sec_check('anon', null, $q$select private.loyalty_expire()$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('server', 'rewards: $5 off at checkout = a discount; the total follows; the reward is HELD on the order',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.lo()).discount = 5 and (pg_temp.lo()).reward_amount = 5
      and (pg_temp.lo()).total = 23 and (pg_temp.loy_rew()).state = 'held' and (pg_temp.loy_rew()).order_id = pg_temp.last_order_id()$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$)),
('server', 'rewards: a signed-out device can''t use a reward, even typing the right email (nothing saved)',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$, 'error', 'reward_signin',
    p_setup => $q$select pg_temp.loy('stamps')$q$)),
('server', 'rewards: the order''s email must be the signed-in email (reward_email)',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()), 'delivery', 'other@example.test')$q$, 'error', 'reward_email',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link()$q$)),
('server', 'rewards: signed in as another email can''t use this email''s rewards',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(current_setting('test.rew')::uuid))$q$, 'error', 'reward_email',
    p_setup => $q$select pg_temp.loy('stamps'); select set_config('test.rew', pg_temp.loy_wallet()::text, true); select pg_temp.loy_link('other@example.test')$q$)),
('server', 'rewards: a sign-in for another shop can''t use them here',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$, 'error', 'reward_signin',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.acct_in('test@example.test', (select id from public.shops where slug = 'glow-demo'))$q$)),
('server', 'rewards: another email''s wallet reward id is "gone" for this account',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(current_setting('test.rew')::uuid), 'delivery', 'other@example.test')$q$, 'error', 'reward_gone',
    p_setup => $q$select pg_temp.loy('stamps'); select set_config('test.rew', pg_temp.loy_wallet()::text, true); select pg_temp.loy_link('other@example.test')$q$)),
('server', 'rewards: only where rewards can be used (order type)',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$, 'error', 'reward_type',
    p_setup => $q$select pg_temp.loy('stamps'); update public.shop_loyalty_settings set use_types = '{pickup}' where shop_id = pg_temp.demo_id();
      select pg_temp.loy_link()$q$)),
('server', 'rewards: the reward''s minimum order (products before the reward)',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 5, 30)))$q$, 'error', 'reward_min',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link()$q$)),
('server', 'rewards: a free item must be in the cart',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('free_item', null, 0,
      (select name from public.products where shop_id = pg_temp.demo_id() and name <> 'Building Blocks Set' limit 1))))$q$, 'error', 'reward_item',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link()$q$)),
('server', 'rewards: a free item = that item''s price, its line marked free, stock goes down as usual',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.lo()).reward_amount = 25 and (pg_temp.lo()).total = 3
      and exists (select 1 from public.order_items where order_id = pg_temp.last_order_id() and reward_free)
      and exists (select 1 from public.stock_changes where order_id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('free_item')))$q$)),
('server', 'rewards: ONE order per reward (a held reward can''t be used again)',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(pg_temp.loy_w((pg_temp.loy_rew()).id))$q$, 'error', 'reward_gone',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$)),
('server', 'rewards: USED when the order is done (paid + delivered)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'used' and (pg_temp.loy_rew()).used_amount = 5$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()));
      select pg_temp.loy_finish()$q$)),
('server', 'rewards: given back when the order is cancelled',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'ready' and (pg_temp.loy_rew()).order_id is null$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()));
      select pg_temp.as_staff(); select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('server', 'rewards: given back when the order is refused',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'ready'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()));
      select pg_temp.as_staff(); select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select public.mark_refused(pg_temp.last_order_id())$q$)),
('server', 'rewards: given back when the order is returned (wrong address), even after it was used',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'ready'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()));
      select pg_temp.loy_finish(); select public.order_return(pg_temp.last_order_id(), 'wrong_address', true, null)$q$)),
('server', 'points: taken at checkout (500 - 300 = 200)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 200 and (pg_temp.lo()).reward_amount = 5
      and exists (select 1 from public.loyalty_ledger where account_id = pg_temp.loy_cust() and kind = 'spend' and qty = -300)$q$, 'rows',
    p_setup => $q$select pg_temp.loy_link(); select pg_temp.loy_pay(jsonb_build_object('points', pg_temp.loy_points(500)))$q$)),
('server', 'points: given back when the order is cancelled',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 500
      and exists (select 1 from public.loyalty_ledger where account_id = pg_temp.loy_cust() and kind = 'refund' and qty = 300)$q$, 'rows',
    p_setup => $q$select pg_temp.loy_link(); select pg_temp.loy_pay(jsonb_build_object('points', pg_temp.loy_points(500)));
      select pg_temp.as_staff(); select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('server', 'points: not enough points = refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.loy_pay(jsonb_build_object('points', pg_temp.loy_points(100)))$q$, 'error', 'reward_points',
    p_setup => $q$select pg_temp.loy_link()$q$)),
('server', 'points: earned on products AFTER the reward ($25 - $5 = $20 x 10 = 200 -> 200 + 200 left = 400)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_acct()).points = 400$q$, 'rows',
    p_setup => $q$select pg_temp.loy_link(); select pg_temp.loy_pay(jsonb_build_object('points', pg_temp.loy_points(500)));
      select pg_temp.loy_finish()$q$)),
('server', 'rewards: TVA is worked out AFTER the reward (11% included on $20, not $25)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.lo()).tva_items = private.tva_part(20, 11, true) and (pg_temp.lo()).total = 23$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); update public.shops set tva_on = true, tva_rate = 11, tva_included = true, tva_on_delivery = false where id = pg_temp.demo_id();
      select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$)),
('server', 'rewards: TVA added on top is also after the reward (11% of $20 = $2.20)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.lo()).tva_added = 2.20 and (pg_temp.lo()).total = 25.20$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); update public.shops set tva_on = true, tva_rate = 11, tva_included = false, tva_on_delivery = false where id = pg_temp.demo_id();
      select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet()))$q$)),
('server', 'table bill: a closed bill = 1 dine-in order (1 stamp for the signed-in customer, once)',
  pg_temp.sec_check(null, null, $q$select 1 where (select stamps from public.loyalty_accounts where account_id = pg_temp.loy_cust_make()) = 1
      and (select count(*) from public.loyalty_ledger where bill_id is not null and kind = 'earn') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_close()$q$)),
('server', 'table bill: without a customer nothing is earned',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where bill_id is not null$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.approve_last();
      select pg_temp.loy_close()$q$)),
('server', 'table bill: reopened = the stamp is taken back',
  pg_temp.sec_check(null, null, $q$select 1 where (select stamps from public.loyalty_accounts where account_id = pg_temp.loy_cust_make()) = 0
      and exists (select 1 from public.loyalty_ledger where bill_id is not null and kind = 'take_back')$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_close(); select pg_temp.as_owner();
      select public.table_reopen_bill(pg_temp.last_bill(), 'Wrong table')$q$)),
('staff', 'table bill: staff can''t attach a customer (adding an email is gone)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_bill_add_email(gen_random_uuid(), 'rami@example.test')$q$, 'error', 'does not exist')),
('server', 'table bill: a customer staff added before (old bill) doesn''t earn when it closes',
  pg_temp.sec_check(null, null, $q$select 1 where not exists (select 1 from public.loyalty_accounts where account_id = pg_temp.loy_cust_make('rami@example.test') and stamps > 0)$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.approve_last();
      insert into public.table_bill_accounts (shop_id, bill_id, account_id, added_by, added_by_name)
      values (pg_temp.demo_id(), pg_temp.last_bill(), pg_temp.loy_cust_make('rami@example.test'), '00000000-0000-4000-8000-000000000003', 'Staff');
      select pg_temp.loy_close()$q$)),
('server', 'table bill: a signed-out device can''t put a reward on the bill',
  pg_temp.sec_check(null, null, $q$select public.table_bill_reward(pg_temp.last_bill(), repeat('cd', 32), pg_temp.loy_w(pg_temp.loy_wallet()))$q$, 'error', 'reward_signin',
    p_setup => $q$select pg_temp.loy_bill()$q$)),
('server', 'table bill: a reward on the bill = a discount on its rounds, used when the bill closes',
  pg_temp.sec_check(null, null, $q$select 1 from public.table_bills b where b.id = pg_temp.last_bill() and b.reward_amount = 5
      and (select sum(o.reward_amount) from public.orders o where o.table_bill_id = b.id) = 5
      and (pg_temp.loy_rew()).state = 'used' and (pg_temp.loy_rew()).bill_id = b.id$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_wallet();
      select public.table_bill_reward(pg_temp.last_bill(), pg_temp.atok(), pg_temp.loy_w((pg_temp.loy_rew()).id)); select pg_temp.loy_close()$q$)),
('server', 'table bill: a new round keeps the bill''s % reward up to date (10% of $50 = $5)',
  pg_temp.sec_check(null, null, $q$select 1 from public.table_bills b where b.id = pg_temp.last_bill() and b.reward_amount = 5$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_wallet('percent', 10);
      select public.table_bill_reward(pg_temp.last_bill(), pg_temp.atok(), pg_temp.loy_w((pg_temp.loy_rew()).id));
      select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill()); select pg_temp.approve_last()$q$)),
('server', 'table bill: a cancelled bill gives the reward back',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'ready' and (pg_temp.loy_rew()).bill_id is null$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_wallet();
      select public.table_bill_reward(pg_temp.last_bill(), pg_temp.atok(), pg_temp.loy_w((pg_temp.loy_rew()).id));
      update public.orders set status = 'cancelled', cancel_reason = 'Test' where table_bill_id = pg_temp.last_bill()$q$)),
('staff', 'table bill: staff can take the reward off (it goes back to the customer)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_rew()).state = 'ready'
      and (select reward_amount from public.table_bills where id = pg_temp.last_bill()) = 0
      and (select coalesce(sum(discount), 0) from public.orders where table_bill_id = pg_temp.last_bill()) = 0$q$, 'rows',
    p_setup => $q$select pg_temp.loy_bill(); select pg_temp.loy_wallet();
      select public.table_bill_reward(pg_temp.last_bill(), pg_temp.atok(), pg_temp.loy_w((pg_temp.loy_rew()).id));
      select pg_temp.as_staff(); select public.table_bill_reward_remove(pg_temp.last_bill())$q$)),
('staff', 'table bill: staff can''t put a reward on a bill themselves (server only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_bill_reward(gen_random_uuid(), repeat('ab', 32), '{}')$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('server', 'My account: the signed-in customer reads their own rewards',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.account_view(pg_temp.demo_id(), pg_temp.atok(), false) -> 'loyalty' -> 'ready') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_wallet()$q$)),
('server', 'My account: another email signed in sees none of them',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.account_view(pg_temp.demo_id(), pg_temp.atok(), false) -> 'loyalty' -> 'ready') > 0$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_wallet(); select pg_temp.loy_link('other@example.test')$q$)),
('server', 'My account: a signed-out device sees nothing',
  pg_temp.sec_check(null, null, $q$select 1 where public.account_view(pg_temp.demo_id(), repeat('cd', 32), false) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_wallet()$q$)),
('server', 'My account: another shop sees nothing with this sign-in',
  pg_temp.sec_check(null, null, $q$select 1 where public.account_view((select id from public.shops where slug = 'glow-demo'), pg_temp.atok(), false) is not null$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_wallet()$q$)),
('server', 'My account: delivered but not paid yet = "coming soon"',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.account_view(pg_temp.demo_id(), pg_temp.atok(), false) -> 'loyalty' -> 'coming') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); update public.orders set stage = 'delivered' where id = pg_temp.last_order_id();
      select pg_temp.loy_link()$q$)),
('anon', 'My account: server only (anon)',
  pg_temp.sec_check('anon', null, $q$select public.account_view(gen_random_uuid(), repeat('ab', 32), false)$q$, 'denied')),
('staff', 'My account: server only (logged-in users)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.account_view(pg_temp.demo_id(), repeat('ab', 32), false)$q$, 'denied',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('owner', 'email fix: the owner corrects an order''s email (it moves to that account, history line)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o join public.customer_accounts a on a.id = o.account_id
      where o.id = pg_temp.last_order_id() and a.email = 'right@example.test'
        and exists (select 1 from public.order_history h where h.order_id = o.id and h.text like 'Email corrected by %test@example.test → right@example.test')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.as_owner();
      select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$)),
('server', 'free item reward: the free piece includes its add-ons (Fries $3 with Spicy mayo +$0.50 = $3.50 free)',
  pg_temp.sec_check(null, null, $q$select 1 where private.free_unit(jsonb_populate_record(null::public.order_items,
      '{"unit_price": 3.5, "addons": [{"group": "Sauce", "name": "Spicy mayo", "price": 0.5}]}'::jsonb)) = 3.5$q$, 'rows')),
('server', 'free item reward on a piece WITH an add-on: the order goes through, item + add-on free',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o
      where o.id = pg_temp.last_order_id() and o.reward_amount = 26 and o.discount = 26$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.extras_on_blocks();
      select public.place_order_pay('cod', 'kefada-demo', 'Test', '70123456', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 1', null, null,
        pg_temp.blocks(pg_temp.pick(array['Cheese'])), true,
        jsonb_build_object('reward', pg_temp.loy_w(pg_temp.loy_wallet('free_item')), 'account_token', pg_temp.atok(), 'email', 'test@example.test'))$q$)),
('owner', 'email fix: the saved address moves with the order (the old email no longer has it)',
  pg_temp.sec_check(null, null, $q$select 1 where
      not exists (select 1 from public.customer_addresses a join public.customer_accounts c on c.id = a.account_id
                   where c.email = 'test@example.test' and a.shop_id = pg_temp.demo_id())
      and exists (select 1 from public.customer_addresses a join public.customer_accounts c on c.id = a.account_id
                   where c.email = 'right@example.test' and a.shop_id = pg_temp.demo_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.as_owner();
      select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$)),
('owner', 'email fix: the old email keeps an address another of its orders still has (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_addresses a join public.customer_accounts c on c.id = a.account_id
      where c.email = 'test@example.test' and a.shop_id = pg_temp.demo_id()$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.pl_order(); select pg_temp.as_owner();
      select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$)),
('owner', 'email fix: then the order earns for the corrected email',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_accounts where account_id = pg_temp.loy_cust_make('right@example.test') and stamps = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.as_owner();
      select public.order_set_email(pg_temp.last_order_id(), 'right@example.test'); select public.mark_paid(pg_temp.last_order_id())$q$)),
('owner', 'email fix: refused once the order has earned',
  pg_temp.sec_check(null, null, $q$select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$, 'error', 'already earned',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner()$q$)),
('owner', 'email fix: refused when the order used a reward',
  pg_temp.sec_check(null, null, $q$select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$, 'error', 'used a reward',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet())); select pg_temp.as_owner()$q$)),
('staff', 'email fix: staff can''t correct an email',
  pg_temp.sec_check(null, null, $q$select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.as_staff()$q$)),
('auth', 'email fix: another shop''s user can''t',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009',
    $q$select public.order_set_email(pg_temp.last_order_id(), 'right@example.test')$q$, 'denied',
    p_setup => $q$select pg_temp.pl_order()$q$)),
('auth', 'table bill loyalty: another shop''s user can''t read it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009',
    $q$select public.table_bill_loyalty(pg_temp.last_bill())$q$, 'denied',
    p_setup => $q$select pg_temp.loy_bill()$q$)),
('anon', 'rewards: the reward helpers are private',
  pg_temp.sec_check('anon', null, $q$select private.release_reward(gen_random_uuid(), 'x')$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('staff', 'customers: staff see the list (email, name, phone, stamps)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from pg_temp.loy_list() x where x ->> 'email' = 'test@example.test' and x ->> 'name' = 'Test'
        and x ->> 'phone' like '+961%' and (x ->> 'stamps')::int = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_staff()$q$)),
('owner', 'customers: ready rewards come first',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 where (public.loyalty_customers(pg_temp.demo_id()) -> 'customers' -> 0 ->> 'email') = 'b@example.test'
        and (public.loyalty_customers(pg_temp.demo_id()) -> 'customers' -> 0 ->> 'ready')::int = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.loy_b_reward(); select pg_temp.as_owner()$q$)),
('owner', 'customers: "only ready rewards" hides the others',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from pg_temp.loy_list(true) x where x ->> 'email' = 'test@example.test'$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.loy_b_reward(); select pg_temp.as_owner()$q$)),
('owner', 'customers: search by email part',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 where (select count(*) from pg_temp.loy_list(false, 'B@EXAMPLE')) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.loy_b_reward(); select pg_temp.as_owner()$q$)),
('owner', 'customers: search by phone digits',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from pg_temp.loy_list(false, '70 123 456') x where x ->> 'email' = 'test@example.test'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner()$q$)),
('owner', 'customers: someone with nothing (no stamps, no rewards) is not listed',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from pg_temp.loy_list() x where x ->> 'email' = 'nobody@example.test'$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_cust_make('nobody@example.test'); select pg_temp.as_owner()$q$)),
('anon', 'customers: visitors can''t read the list',
  pg_temp.sec_check('anon', null, $q$select public.loyalty_customers(pg_temp.demo_id())$q$, 'denied')),
('auth', 'customers: another shop''s user can''t read the list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009', $q$select public.loyalty_customers(pg_temp.demo_id())$q$, 'denied')),
('staff', 'customers: staff read a customer''s history (the earn line)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from jsonb_array_elements(public.loyalty_customer_history(pg_temp.demo_id(), pg_temp.loy_cust_make()) -> 'lines') l
        where l ->> 'kind' = 'earn'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_staff()$q$)),
('auth', 'customers: another shop''s user can''t read a history',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009',
    $q$select public.loyalty_customer_history(pg_temp.demo_id(), pg_temp.loy_cust_make())$q$, 'denied')),
('owner', 'customers: history of an account of another shop is refused',
  pg_temp.sec_check(null, null, $q$select public.loyalty_customer_history(pg_temp.demo_id(), gen_random_uuid())$q$, 'error', 'Not a customer',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'adjust: the owner adds 3 stamps with a reason (history keeps reason + who)',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_accounts a
      where a.account_id = pg_temp.loy_cust_make() and a.stamps = 4
        and exists (select 1 from public.loyalty_ledger l where l.account_id = a.account_id and l.kind = 'adjust'
                     and l.qty = 3 and l.reason = 'Missed stamps' and l.by_name is not null)$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner();
      select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 3, 'Missed stamps')$q$)),
('owner', 'adjust: added stamps fill a card (1 + 8 = a reward + 1 stamp)',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_accounts a
      where a.account_id = pg_temp.loy_cust_make() and a.stamps = 1
        and (select count(*) from public.customer_rewards r where r.account_id = a.account_id and r.state = 'ready') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner();
      select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 8, 'Old paper card')$q$)),
('owner', 'adjust: points in a points shop',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_accounts where account_id = pg_temp.loy_cust_make() and points = 50$q$, 'rows',
    p_setup => $q$select pg_temp.loy('points'); select pg_temp.loy_cust_make(); select pg_temp.as_owner();
      select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 50, 'Welcome gift')$q$)),
('owner', 'adjust: can''t take away more than the customer has',
  pg_temp.sec_check(null, null, $q$select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), -2, 'Mistake')$q$, 'error', 'only has 1',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner()$q$)),
('owner', 'adjust: a reason is required',
  pg_temp.sec_check(null, null, $q$select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 1, ' ')$q$, 'error', 'short reason',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_owner()$q$)),
('owner', 'adjust: refused while loyalty is off',
  pg_temp.sec_check(null, null, $q$select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 1, 'Gift')$q$, 'error', 'Loyalty is off',
    p_setup => $q$select pg_temp.loy('off'); select pg_temp.loy_cust_make(); select pg_temp.as_owner()$q$)),
('owner', 'adjust: an account of another shop is refused',
  pg_temp.sec_check(null, null, $q$select public.loyalty_adjust(pg_temp.demo_id(), gen_random_uuid(), 1, 'Gift')$q$, 'error', 'Not a customer',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.as_owner()$q$)),
('staff', 'adjust: staff can''t adjust',
  pg_temp.sec_check(null, null, $q$select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 1, 'Gift')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.as_staff()$q$)),
('auth', 'adjust: another shop''s user can''t',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009',
    $q$select public.loyalty_adjust(pg_temp.demo_id(), pg_temp.loy_cust_make(), 1, 'Gift')$q$, 'denied')),
('anon', 'adjust: visitors can''t',
  pg_temp.sec_check('anon', null, $q$select public.loyalty_adjust(gen_random_uuid(), gen_random_uuid(), 1, 'Gift')$q$, 'denied'));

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

insert into sec_results (who, test, result) values
('owner', 'game: the owner saves a wheel (chances = 100) (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.shop_loyalty_settings s where s.shop_id = pg_temp.demo_id() and s.game_kind = 'wheel'
      and (select count(*) from public.game_prizes g where g.shop_id = s.shop_id) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('$5 off', 'amount', 5, 30), pg_temp.prize('Next time', 'nothing', null, 70)))$q$)),
('owner', 'game: chances must add up to 100',
  pg_temp.sec_check(null, null, $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('$5 off', 'amount', 5, 30), pg_temp.prize('Next time', 'nothing', null, 60)))$q$,
    'error', 'add up to 100')),
('owner', 'game: a label with HTML is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('<script>x', 'amount', 5, 100)))$q$, 'error', 'no HTML')),
('owner', 'game: a free item must be one of the shop''s items',
  pg_temp.sec_check(null, null, $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('Free', 'free_item', null, 100) || jsonb_build_object('product_id', gen_random_uuid())))$q$,
    'error', 'one of your items')),
('owner', 'game: no cash prize type exists',
  pg_temp.sec_check(null, null, $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('Cash', 'cash', 5, 100)))$q$, 'error', 'choose a prize type')),
('staff', 'game: staff can''t change the game',
  pg_temp.sec_check(null, null, $q$select public.loyalty_save_game(pg_temp.demo_id(), '{"kind": "off", "types": ["delivery"]}', '[]')$q$, 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('auth', 'game: another shop''s user can''t change it',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000009', $q$select public.loyalty_save_game(pg_temp.demo_id(), '{"kind": "off", "types": ["delivery"]}', '[]')$q$, 'denied')),
('staff', 'game: staff can''t read the prizes (owners only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select 1 from public.game_prizes where shop_id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.as_staff()$q$)),
('server', 'game: a done order (paid + delivered, with an email) gets ONE play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 1$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done()$q$)),
('server', 'game: an order that isn''t done yet has no play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.pl_order()$q$)),
('server', 'game: an order under the game minimum has no play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off(), '{"min": 100}'); select pg_temp.loy_done()$q$)),
('server', 'game: an order type that isn''t ticked has no play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off(), '{"types": ["pickup"]}'); select pg_temp.loy_done()$q$)),
('server', 'game: an order without an email has no play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.pay_order('cod'); select pg_temp.as_staff();
      select public.order_stage(pg_temp.last_order_id(), 'confirmed'); select public.mark_paid(pg_temp.last_order_id())$q$)),
('server', 'game: a $5 prize goes to the email''s wallet (game, prize minimum, valid 30 days)',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_rewards r where r.account_id = pg_temp.loy_cust_make() and r.source = 'game'
      and r.kind = 'amount' and r.value = 5 and r.state = 'ready' and r.min_order = 20 and r.expires_at > now() + interval '29 days'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off(), '{"prize_min": 20}'); select pg_temp.loy_done(); select pg_temp.gplay()$q$)),
('server', 'game: pressing twice gives the same result and ONE prize',
  pg_temp.sec_check(null, null, $q$select 1 where (select count(*) from public.customer_rewards r where r.account_id = pg_temp.loy_cust_make() and r.source = 'game') = 1
      and (pg_temp.gplay() -> 'result' ->> 'kind') = 'amount'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done(); select pg_temp.gplay(); select pg_temp.gplay()$q$)),
('server', 'game: "Next time" gives nothing',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.gplay() -> 'result' ->> 'kind') = 'nothing'
      and not exists (select 1 from public.customer_rewards r where r.account_id = pg_temp.loy_cust_make() and r.source = 'game')$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('Next time', 'nothing', null, 100))); select pg_temp.loy_done()$q$)),
('server', 'game: a prize at its monthly max gives "Next time" (its slice stays)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.gplay() -> 'result' ->> 'kind') = 'nothing'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('$5 off', 'amount', 5, 100, 1)));
      select pg_temp.loy_done(); select pg_temp.gplay(); select pg_temp.loy_done()$q$)),
('server', 'game: a prize that can''t come out stops the wheel on a "Next time" slice',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.gplay() -> 'result' ->> 'slice')::int = 1$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('$5 off', 'amount', 5, 100), pg_temp.prize('Next time', 'nothing', null, 0)), '{"budget": 1}');
      select pg_temp.loy_done()$q$)),
('server', 'game: a prize that doesn''t fit the monthly budget gives "Next time"',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.gplay() -> 'result' ->> 'kind') = 'nothing'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off(), '{"budget": 3}'); select pg_temp.loy_done()$q$)),
('server', 'game: the budget counts won prizes (a second $5 doesn''t fit $8)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.gplay() -> 'result' ->> 'kind') = 'nothing'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off(), '{"budget": 8}'); select pg_temp.loy_done(); select pg_temp.gplay(); select pg_temp.loy_done()$q$)),
('server', 'game: bonus stamps are added (history line "game")',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_accounts a where a.account_id = pg_temp.loy_cust_make() and a.stamps = 3
      and exists (select 1 from public.loyalty_ledger l where l.account_id = a.account_id and l.kind = 'game' and l.qty = 2)$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(jsonb_build_array(pg_temp.prize('+2 stamps', 'bonus', 2, 100))); select pg_temp.loy_done(); select pg_temp.gplay()$q$)),
('server', 'game: a play past its date is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.gplay()$q$, 'error', 'game_expired',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done();
      update public.game_plays set play_until = now() - interval '1 minute' where order_id = pg_temp.last_order_id()$q$)),
('server', 'game: another shop''s address can''t play this order',
  pg_temp.sec_check(null, null, $q$select public.game_play(gen_random_uuid(), pg_temp.gtok(), '9.9.9.9')$q$, 'error', 'game_none',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done()$q$)),
('server', 'game: the page sees the slices but never the chances',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.game_state(pg_temp.demo_id(), pg_temp.gtok()) -> 'slices') = 1
      and not (public.game_state(pg_temp.demo_id(), pg_temp.gtok()) -> 'slices' -> 0 ? 'chance')$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done()$q$)),
('server', 'game: My account lists the play of the signed-in email',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.game_mine(pg_temp.demo_id(), pg_temp.atok())) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done(); select pg_temp.loy_link()$q$)),
('server', 'game: another email signed in sees no play',
  pg_temp.sec_check(null, null, $q$select 1 where jsonb_array_length(public.game_mine(pg_temp.demo_id(), pg_temp.atok())) = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done(); select pg_temp.loy_link('other@example.test')$q$)),
('anon', 'game: visitors can''t call the game functions directly',
  pg_temp.sec_check('anon', null, $q$select public.game_play(gen_random_uuid(), repeat('a', 48), '1.1.1.1')$q$, 'denied')),
('staff', 'game: logged-in users can''t call game_state directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.game_state(pg_temp.demo_id(), repeat('a', 48))$q$, 'denied')),
('server', 'game: an order that comes back before playing loses its play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done(); select pg_temp.as_staff();
      select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('server', 'game: a prize from an order that comes back is taken back while unused',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_rewards r where r.account_id = pg_temp.loy_cust_make() and r.source = 'game' and r.state = 'revoked'$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.loy_done(); select pg_temp.gplay(); select pg_temp.as_staff();
      select public.order_return(pg_temp.last_order_id(), 'damaged', false, null)$q$)),
('anon', 'game: plays are never readable',
  pg_temp.sec_check('anon', null, $q$select * from public.game_plays$q$, 'denied'));

-- =====================================================================
-- G19. Free delivery counts the items AFTER the reward (migration 20270101170000)
-- =====================================================================
-- kefada-demo: free delivery from $20 (its active list); the $25 item alone = free delivery.
create or replace function pg_temp.free_from_20() returns void language sql security definer as $f$
  update public.delivery_price_lists set free_on = true, free_above = 20 where id = private.active_list(pg_temp.demo_id());
  update public.shops set free_delivery_on = true, free_delivery_above = 20 where id = pg_temp.demo_id();
$f$;
insert into sec_results (who, test, result) values
('server', 'free delivery: a $10 reward takes $25 under $20 → the delivery fee comes back ($3), total follows',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id()
      and o.delivery_fee = 3 and o.discount = 10 and o.total = 18$q$, 'rows',
    p_setup => $q$select pg_temp.free_from_20(); select pg_temp.loy('stamps'); select pg_temp.loy_link();
      select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 10)))$q$)),
('server', 'free delivery: the reply shows the delivery fee that came back',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 10))) ->> 'delivery_fee')::numeric = 3$q$, 'rows',
    p_setup => $q$select pg_temp.free_from_20(); select pg_temp.loy('stamps'); select pg_temp.loy_link()$q$)),
('server', 'free delivery: a $5 reward keeps $25 at $20 → still free',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.delivery_fee = 0 and o.total = 20$q$, 'rows',
    p_setup => $q$select pg_temp.free_from_20(); select pg_temp.loy('stamps'); select pg_temp.loy_link();
      select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 5)))$q$)),
('server', 'free delivery: a free item alone pays delivery (items after the reward = $0)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.delivery_fee = 3 and o.total = 3$q$, 'rows',
    p_setup => $q$select pg_temp.free_from_20(); select pg_temp.loy('stamps'); select pg_temp.loy_link();
      select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('free_item')))$q$));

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
insert into sec_results (who, test, result) values
('server', 'free item: a Chocolate reward on Cookies & Cream covers $35, the customer pays the $3 difference',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id()
      and o.subtotal = 38 and o.discount = 35 and o.reward_amount = 35 and o.total = 6$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.whey_pay(pg_temp.whey_reward('Chocolate'), 'Cookies & Cream')$q$)),
('server', 'free item: a Chocolate reward on Chocolate = all free',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.discount = 35 and o.total = 3$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.whey_pay(pg_temp.whey_reward('Chocolate'), 'Chocolate')$q$)),
('server', 'free item: "any option" covers the dearest one ($38)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.discount = 38 and o.total = 3$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.whey_pay(pg_temp.whey_reward(null), 'Cookies & Cream')$q$)),
('owner', 'customers list: a Chocolate reward is worth $35; "any option" = the dearest ($38)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$select 1 from pg_temp.loy_list() x where x ->> 'email' = 'test@example.test' and (x ->> 'ready_value')::numeric = 73$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.whey_reward('Chocolate'); select pg_temp.whey_reward(null); select pg_temp.as_owner()$q$)),
('server', 'my account: a reward held on an open order is listed with the order number',
  pg_temp.sec_check(null, null, $q$select 1 where (public.account_view(pg_temp.demo_id(), pg_temp.atok()) -> 'loyalty' -> 'held' -> 0 ->> 'order')
      = (select display_number from public.orders where id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.whey_pay(pg_temp.whey_reward('Chocolate'), 'Chocolate')$q$)),
('owner', 'customers list: a cancelled order counts in neither "orders" nor "Last order"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$select 1 from pg_temp.loy_list() x where x ->> 'email' = 'test@example.test'
      and (x ->> 'orders')::int = 1 and (x ->> 'last_order_at')::timestamptz < (select created_at from public.orders where id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_done(); select pg_temp.pl_order();
      update public.orders set created_at = now() + interval '1 minute' where id = pg_temp.last_order_id();
      select pg_temp.as_staff(); select public.cancel_order(pg_temp.last_order_id(), 'Customer changed mind'); select pg_temp.as_owner()$q$));

-- =====================================================================
-- G21. Step 12 Part 1: sources, rights, loyalty only online (migration 20270103100000)
-- =====================================================================
-- The newest test order becomes one the shop entered (WhatsApp).
create or replace function pg_temp.shop_entered()
returns void language sql security definer as $f$
  update public.orders set source = 'whatsapp' where id = pg_temp.last_order_id()
$f$;
insert into sec_results (who, test, result) values
('server', 'source: a website order is saved as "website"',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and source = 'website'$q$, 'rows',
    p_setup => $q$select pg_temp.pl_order()$q$)),
('server', 'source: a table round is saved as "table" (and waits for the shop)',
  pg_temp.sec_check(null, null, $q$select 1 from public.orders where id = pg_temp.last_order_id() and source = 'table' and status = 'unconfirmed'$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a'))$q$)),
('database', 'source: only known sources (no "manual" any more)',
  pg_temp.sec_check(null, null, $q$insert into public.orders (shop_id, customer_id, source, status)
       select shop_id, id, 'manual', 'pending' from public.customers limit 1$q$, 'error', 'orders_source_check')),
('database', 'source: an order the shop enters at the counter starts pending',
  pg_temp.sec_check(null, null, $q$insert into public.orders (shop_id, customer_id, source, status)
       select shop_id, id, 'counter', 'pending' from public.customers limit 1 returning id$q$, 'rows')),
('owner', 'rights: owners can give a discount, change prices and the delivery fee',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'give_discount') and private.can(pg_temp.demo_id(), 'change_price')
      and private.can(pg_temp.demo_id(), 'change_delivery_fee') and private.can(pg_temp.demo_id(), 'exchange')$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('staff', 'rights: staff create, edit and exchange orders',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'create_order') and private.can(pg_temp.demo_id(), 'edit_order')
      and private.can(pg_temp.demo_id(), 'exchange') and private.can(pg_temp.demo_id(), 'refund')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'rights: staff can''t change prices, give discounts or change the delivery fee',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'give_discount') or private.can(pg_temp.demo_id(), 'change_price')
      or private.can(pg_temp.demo_id(), 'change_delivery_fee')$q$, 'empty',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'rights: require_right refuses staff a discount',
  pg_temp.sec_check(null, null, $q$select private.require_right(pg_temp.demo_id(), 'give_discount')$q$, 'error', 'right_missing',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('other', 'rights: someone from another shop can do nothing here',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'create_order')$q$, 'empty',
    p_setup => $q$select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('anon', 'rights: a visitor (not signed in) can do nothing',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'create_order')$q$, 'empty',
    p_setup => $q$select set_config('request.jwt.claim.sub', '', true)$q$)),
('database', 'rights: an unknown action is refused',
  pg_temp.sec_check(null, null, $q$select private.can(pg_temp.demo_id(), 'delete_everything')$q$, 'error', 'Unknown action')),
('anon', 'rights: the helper itself can''t be called from the browser',
  pg_temp.sec_check('anon', null, $q$select private.can(gen_random_uuid(), 'create_order')$q$, 'error', 'permission denied')),
('staff', 'Step 13 rights: staff view the invoice settings, share, print, download and resend — but don''t edit the settings',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'invoice_settings_view') and private.can(pg_temp.demo_id(), 'invoice_share')
      and private.can(pg_temp.demo_id(), 'invoice_print') and private.can(pg_temp.demo_id(), 'invoice_download') and private.can(pg_temp.demo_id(), 'email_resend')
      and private.can(pg_temp.demo_id(), 'packing_print')
      and not private.can(pg_temp.demo_id(), 'invoice_settings_edit')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('owner', 'Step 13 rights: owners edit the invoice settings',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'invoice_settings_edit')$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner()$q$)),
-- Step 14.1: Customers
('database', 'customers: every phone record gets a person automatically (no setup)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.customers c where not exists (select 1 from public.shop_customer_keys k where k.customer_id = c.id)
       union all select 1 from public.customer_accounts a where not exists (select 1 from public.shop_customer_keys k where k.account_id = a.id)$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111')$q$)),
('database', 'customers: search ignores Arabic letter variants, accents and Arabic digits (= normalizeSearch)',
  pg_temp.sec_check(null, null,
    $q$select 1 where private.search_norm('  أحمد  إبراهيم ') = 'احمد ابراهيم' and private.search_norm('مدرسة') = 'مدرسه'
         and private.search_norm('مُصطفى') = 'مصطفي' and private.search_norm('Élodie ÇA') = 'elodie ca'
         and private.search_norm('٠٣ ١٢٣') = '03 123' and private.search_norm('رؤى') = 'روي'$q$, 'rows')),
('database', 'customers: phone / email are hidden without the contact right (masking)',
  pg_temp.sec_check(null, null,
    $q$select 1 where private.mask_phone('+96170123456') = '70 ••• 456' and private.mask_email('rana@gmail.com') = 'ra•••@gmail.com'$q$, 'rows')),
('staff', 'customers: staff see the shop''s customer with their orders (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (pg_temp.cust_row('70555111') ->> 'orders')::int = 2 and pg_temp.cust_row('70555111') ->> 'phone' = '+96170555111'
         and (pg_temp.cust() ->> 'total')::int >= 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111'); select pg_temp.demo_order(p_phone => '70555111')$q$)),
('staff', 'customers: cancelled / refused / returned orders don''t count (orders + total spent)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (pg_temp.cust_row('70555111') ->> 'orders')::int = 1
         and (pg_temp.cust_row('70555111') ->> 'spent')::numeric = (select total from public.orders where id = current_setting('test.kept')::uuid)$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111'); select set_config('test.kept', pg_temp.last_order_id()::text, false);
      select pg_temp.demo_order(p_phone => '70555111');
      update public.orders set status = 'cancelled', cancel_reason = 'test' where id = pg_temp.last_order_id();
      select pg_temp.demo_order(p_phone => '70555111'); update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      update public.orders set status = 'refused' where id = pg_temp.last_order_id()$q$)),
('staff', 'customers: an exchange is NOT an extra order; its money back lowers total spent',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (pg_temp.cust_row('70555111') ->> 'orders')::int = 1
         and (pg_temp.cust_row('70555111') ->> 'spent')::numeric
             = (select total from public.orders where id = current_setting('test.kept')::uuid) - 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111'); select set_config('test.kept', pg_temp.last_order_id()::text, false);
      select pg_temp.demo_order(p_phone => '70555111');
      update public.orders set source = 'exchange', exchange_of = current_setting('test.kept')::uuid where id = pg_temp.last_order_id();
      update public.orders set refund_owed = total + 2 where id = pg_temp.last_order_id()$q$)),
('staff', 'customers: only THIS shop''s customers (glow-demo''s are never listed)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from jsonb_array_elements(pg_temp.cust('70555222') -> 'rows')$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products p where p.shop_id = (select id from public.shops where slug = 'glow-demo') and p.stock is distinct from 0 limit 1), 'variant_id', null, 'quantity', 1)),
        '70555222', 'delivery', 'Beirut', 'Beirut', true, 'glow-demo', 'Street 1')$q$)),
('staff', 'customers: filters new / returning and sort by orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where exists (select 1 from jsonb_array_elements(pg_temp.cust(null, '{"kind": "returning"}') -> 'rows') r where r ->> 'phone' = '+96170555111')
         and not exists (select 1 from jsonb_array_elements(pg_temp.cust(null, '{"kind": "new"}') -> 'rows') r where r ->> 'phone' = '+96170555111')
         and (pg_temp.cust(null, '{}', 'orders') -> 'rows' -> 0 ->> 'orders')::int >= 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111'); select pg_temp.demo_order(p_phone => '70555111')$q$)),
('staff', 'customers: the customer page lists every order (also cancelled) + stats',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where jsonb_array_length(public.customer_view(pg_temp.last_person()) -> 'order_list') = 2
         and (public.customer_view(pg_temp.last_person()) ->> 'orders')::int = 1
         and jsonb_array_length(public.customer_view(pg_temp.last_person()) -> 'addresses') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); update public.orders set status = 'cancelled', cancel_reason = 'test' where id = pg_temp.last_order_id()$q$)),
('database', 'customers: an email customer''s page shows the phone of their orders + gets the order',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.shop_customer_keys k join public.orders o on o.account_id = k.account_id
       where o.id = pg_temp.last_order_id()
         and (select x.phones from private.customer_rows(pg_temp.demo_id()) x join public.shop_customers p on p.id = x.gid
               where p.id = k.person_id) = array['+96170123456']
         and (select x.orders from private.customer_rows(pg_temp.demo_id()) x where x.gid = k.person_id) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$)),
('staff', 'customers: staff save the private note → a history line with who',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (public.customer_note_save(pg_temp.last_person(), 'Prefers evening delivery') ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70555111')$q$)),
('database', 'customers: a note change writes the history line',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.customer_history h join public.shop_customers p on p.id = h.person_id
        where h.person_id = pg_temp.last_person() and h.text = 'Note changed' and h.actor_label <> 'System'
          and p.note = 'VIP' and p.note_by is not null$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111'); select pg_temp.as_staff();
      select public.customer_note_save(pg_temp.last_person(), 'VIP')$q$)),
('staff', 'customers: a note over 2000 characters is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.customer_note_save(pg_temp.last_person(), repeat('a', 2001))$q$, 'error', '2000 characters',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70555111')$q$)),
('non-member', 'customers: another shop''s member can''t list, open or note them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.customers_find(pg_temp.demo_id())$q$, 'error', 'right_missing')),
('non-member', 'customers: another shop''s member can''t open a customer page',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.customer_view(pg_temp.last_person())$q$, 'error', 'Customer not found',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111')$q$)),
('anon', 'customers: the public can''t call the customer functions',
  pg_temp.sec_check('anon', null, $q$select public.customers_find(gen_random_uuid())$q$, 'denied')),
('staff', 'customers: the tables themselves are closed (functions only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from public.shop_customers$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'Step 14 rights: every member can use the customer actions (temporary rule)',
  pg_temp.sec_check(null, null, $q$select 1 where private.can(pg_temp.demo_id(), 'customers_view') and private.can(pg_temp.demo_id(), 'customers_contact_view')
      and private.can(pg_temp.demo_id(), 'customers_export') and private.can(pg_temp.demo_id(), 'customer_note_edit')
      and private.can(pg_temp.demo_id(), 'customer_link') and private.can(pg_temp.demo_id(), 'customer_block')
      and private.can(pg_temp.demo_id(), 'back_in_stock_view') and private.can(pg_temp.demo_id(), 'settings_search')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff()$q$)),
-- Step 14.2: link / unlink / export
('staff', 'customer links: "Maybe the same person" = the phone record of the email customer''s orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 from jsonb_array_elements(public.customer_links(pg_temp.pb()) -> 'suggestions') s
       where s ->> 'id' = pg_temp.pa()::text and s ->> 'reason' = 'phone' and (s ->> 'can_link')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$)),
('staff', 'customer links: staff can link a phone customer with an email customer',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (public.customer_link(pg_temp.pa(), pg_temp.pb()) ->> 'head') = pg_temp.pb()::text$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$)),
('database', 'customer links: once linked = ONE customer with both orders, two records',
  pg_temp.sec_check(null, null,
    $q$select 1 where pg_temp.gid_orders(pg_temp.pa()) = 2 and pg_temp.gid_orders(pg_temp.pb()) = 2
         and (select count(*) from private.customer_rows(pg_temp.demo_id()) x where '+96170555111' = any (x.phones)) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb())$q$)),
('staff', 'customer links: the customer page lists both records of the group',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where jsonb_array_length(public.customer_links(pg_temp.pa()) -> 'records') = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb())$q$)),
('database', 'customer links: linking writes a history line + keeps both notes on the head',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.shop_customers h where h.id = pg_temp.pb() and h.note = E'Email note\nPhone note'
         and exists (select 1 from public.customer_history x where x.person_id = h.id and x.text like 'Linked %')
         and (select linked_to from public.shop_customers where id = pg_temp.pa()) = h.id
         and (select note from public.shop_customers where id = pg_temp.pa()) is null$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff();
      select public.customer_note_save(pg_temp.pa(), 'Phone note'); select public.customer_note_save(pg_temp.pb(), 'Email note');
      select public.customer_link(pg_temp.pa(), pg_temp.pb())$q$)),
('staff', 'customer links: two email accounts can''t be linked',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.customer_link(pg_temp.pb(), pg_temp.pb('other@example.test'))$q$, 'error', 'two_accounts',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.demo_order(p_phone => '70555333'); select private.set_order_email(pg_temp.last_order_id(), 'other@example.test')$q$)),
('staff', 'customer links: a group already holding an email can''t take a second one through a phone record',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.customer_link(pg_temp.pa(), pg_temp.pb('other@example.test'))$q$, 'error', 'two_accounts',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb());
      select pg_temp.demo_order(p_phone => '70555333'); select private.set_order_email(pg_temp.last_order_id(), 'other@example.test')$q$)),
('database', 'customer links: unlink puts the record back on its own',
  pg_temp.sec_check(null, null,
    $q$select 1 where pg_temp.gid_orders(pg_temp.pa()) = 1 and pg_temp.gid_orders(pg_temp.pb()) = 1
         and exists (select 1 from public.customer_history h where h.person_id = pg_temp.pa() and h.text like 'Unlinked %')$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb()); select public.customer_unlink(pg_temp.pa())$q$)),
('staff', 'customer links: unlinking the head hands the group (and its note) to the other record',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (public.customer_unlink(pg_temp.pb()) ->> 'head') = pg_temp.pa()::text
         and (public.customer_view(pg_temp.pa()) ->> 'note') = 'Kept'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb()); select public.customer_note_save(pg_temp.pb(), 'Kept')$q$)),
('non-member', 'customer links: another shop''s member can''t link',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.customer_link(pg_temp.pa(), pg_temp.pb())$q$, 'error', 'Customer not found',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$)),
('staff', 'customer links: customers of two different shops can''t be linked',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.customer_link(pg_temp.pa(), pg_temp.glow_person())$q$,
    'error', 'Customer not found',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products p where p.shop_id = (select id from public.shops where slug = 'glow-demo') and p.stock is distinct from 0 limit 1), 'variant_id', null, 'quantity', 1)),
        '70555222', 'delivery', 'Beirut', 'Beirut', true, 'glow-demo', 'Street 1')$q$)),
('staff', 'customers export: staff export the list → one shop history line "Exported N customers"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where jsonb_array_length(public.customers_export(pg_temp.demo_id(), '70555111') -> 'rows') = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$)),
('staff', 'customers export: the shop history shows "Exported 2 customers" with who',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (public.customers_exports(pg_temp.demo_id()) -> 0 ->> 'text') = 'Exported 2 customers'
         and (public.customers_exports(pg_temp.demo_id()) -> 0 ->> 'who') is not null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customers_export(pg_temp.demo_id(), '70555111')$q$)),
('staff', 'customers export: the rows carry the note; the page list never does',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where exists (select 1 from jsonb_array_elements(public.customers_export(pg_temp.demo_id(), '70555111') -> 'rows') r where r ->> 'note' = 'VIP')
         and not exists (select 1 from jsonb_array_elements(pg_temp.cust('70555111') -> 'rows') r where r ? 'note')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test'); select pg_temp.as_staff(); select public.customer_note_save(pg_temp.pa(), 'VIP')$q$)),
('non-member', 'customers export: another shop''s member can''t export',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.customers_export(pg_temp.demo_id())$q$, 'error', 'right_missing')),
('anon', 'customers export: the public can''t export or link',
  pg_temp.sec_check('anon', null, $q$select public.customer_link(gen_random_uuid(), gen_random_uuid())$q$, 'denied')),
-- Step 13.5: the customer's "Order confirmed" email (outbox)
('database', 'invoice email: confirming a website order with an email queues ONE email to that address (lower case)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'
         and channel = 'email' and recipient = 'buyer@example.test' and status = 'pending'
       having count(*) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail(); update public.orders set status = 'paid' where id = pg_temp.last_order_id()$q$)),
('database', 'invoice email: nothing while the order is still unconfirmed',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(); select private.set_order_email(pg_temp.last_order_id(), 'buyer@example.test')$q$)),
('database', 'invoice email: a confirmed order without an email queues nothing',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(); update public.orders set status = 'pending' where id = pg_temp.last_order_id()$q$)),
('database', 'invoice email: an order the SHOP saves (pending, email added in the same save) is emailed',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'
         and recipient = 'walkin@example.test'$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      select private.set_order_email(pg_temp.last_order_id(), 'walkin@example.test')$q$)),
('database', 'invoice email: an email added LATER to an older order does not send by itself',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id() and event_type = 'order.confirmed'$q$, 'empty',
    p_setup => $q$select pg_temp.demo_order(); update public.orders set status = 'pending', created_at = now() - interval '1 hour' where id = pg_temp.last_order_id();
      select private.set_order_email(pg_temp.last_order_id(), 'later@example.test')$q$)),
('database', 'invoice email: it never changes the order''s email_status (= the shop''s new-order alert)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and email_status = 'none'$q$, 'rows',
    p_setup => $q$update public.shop_notification_settings set email_enabled = false where shop_id = pg_temp.demo_id();
      select pg_temp.inv_mail()$q$)),
('server', 'invoice email: a failed try waits (1 min) and is not claimed again at once',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.notification_outbox where id = pg_temp.inv_row() and status = 'pending' and last_error = 'boom'
         and next_attempt_at > now() + interval '50 seconds'
         and not exists (select 1 from public.claim_notifications(100) c where c.id = pg_temp.inv_row())$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail(); select count(*) from public.claim_notifications(100);
      select public.notification_failed(pg_temp.inv_row(), 'boom')$q$)),
('server', 'invoice email: the 2nd failure waits 10 min, the 3rd 60 min',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.notification_outbox where id = pg_temp.inv_row() and status = 'pending'
         and next_attempt_at > now() + interval '55 minutes'$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail();
      update public.notification_outbox set attempts = 2 where id = pg_temp.inv_row();
      select count(*) from public.claim_notifications(100);
      select public.notification_failed(pg_temp.inv_row(), 'boom')$q$)),
('server', 'invoice email: after the 4th try it is marked failed (with the error)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.notification_outbox where id = pg_temp.inv_row() and status = 'failed' and last_error = 'still down'$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail();
      update public.notification_outbox set attempts = 3 where id = pg_temp.inv_row();
      select count(*) from public.claim_notifications(100);
      select public.notification_failed(pg_temp.inv_row(), 'still down')$q$)),
('server', 'invoice email: sent → the history line "Invoice emailed to …"',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.order_history where order_id = pg_temp.last_order_id() and text = 'Invoice emailed to buyer@example.test'
         and exists (select 1 from public.notification_outbox where id = pg_temp.inv_row() and status = 'sent')$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail(); select count(*) from public.claim_notifications(100);
      select public.notification_sent(pg_temp.inv_row())$q$)),
('anon', 'invoice email: the public can''t mark emails sent / failed',
  pg_temp.sec_check('anon', null, $q$select public.notification_sent(gen_random_uuid())$q$, 'denied')),
('staff', 'invoice email: members can''t mark emails sent / failed either',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select public.notification_failed(gen_random_uuid(), 'x')$q$, 'denied')),
('staff', 'invoice email: staff can resend a sent invoice email',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.email_resend(pg_temp.last_order_id()) ->> 'to' = 'buyer@example.test'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.inv_mail();
      update public.notification_outbox set status = 'sent', attempts = 1, sent_at = now() - interval '5 minutes' where id = pg_temp.inv_row()$q$)),
('database', 'invoice email: a resend queues it again (fresh tries, one more send) + a history line with who',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox n where n.id = pg_temp.inv_row() and n.status = 'pending' and n.attempts = 0 and n.sends = 1
         and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like 'Invoice email resent to buyer@example.test by %')$q$, 'rows',
    p_setup => $q$select pg_temp.inv_mail();
      update public.notification_outbox set status = 'sent', attempts = 1, sent_at = now() - interval '5 minutes' where id = pg_temp.inv_row();
      select pg_temp.as_staff(); select public.email_resend(pg_temp.last_order_id())$q$)),
('staff', 'invoice email: resend is refused while the email is still on its way',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.email_resend(pg_temp.last_order_id())$q$, 'error', 'already on its way',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.inv_mail()$q$)),
('staff', 'invoice email: resend needs an email on the order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.email_resend(pg_temp.last_order_id())$q$, 'error', 'no email address',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id()$q$)),
('non-member', 'invoice email: another shop''s member can''t resend',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.email_resend(pg_temp.last_order_id())$q$, 'error', 'Not your order',
    p_setup => $q$select pg_temp.inv_mail()$q$)),
('anon', 'invoice email: the public can''t resend',
  pg_temp.sec_check('anon', null, $q$select public.email_resend(gen_random_uuid())$q$, 'denied')),
('owner', 'invoice settings: an owner saves the policy + codes off',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$update public.shops set invoice_policy = '{"en": "All sales final."}', invoice_show_codes = false where id = pg_temp.demo_id() returning id$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000001', 'owner')$q$)),
('staff', 'invoice settings: staff can''t change them',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set invoice_show_codes = false where id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('database', 'invoice settings: the policy may be up to 1200 characters (built from the shop policy + days)',
  pg_temp.sec_check(null, null, $q$update public.shops set invoice_policy = jsonb_build_object('en', repeat('a', 1200)) where id = pg_temp.demo_id() returning id$q$, 'rows')),
('database', 'invoice settings: the policy refuses more than 1200 characters',
  pg_temp.sec_check(null, null, $q$update public.shops set invoice_policy = jsonb_build_object('en', repeat('a', 1201)) where id = pg_temp.demo_id()$q$, 'error', 'shops_invoice_policy_ok')),
('database', 'invoice settings: the policy refuses HTML',
  pg_temp.sec_check(null, null, $q$update public.shops set invoice_policy = '{"en": "<script>x</script>"}' where id = pg_temp.demo_id()$q$, 'error', 'shops_invoice_policy_ok')),
('database', 'invoice settings: codes shown by default, no policy (= built from the exchange days)',
  pg_temp.sec_check(null, null, $q$select 1 from public.shops where id = pg_temp.demo_id() and invoice_show_codes and invoice_policy is null$q$, 'rows')),
('config', 'invoice PDFs: the bucket is private, PDF only, max 5 MB',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'invoices'
         and not public and file_size_limit = 5242880 and allowed_mime_types::text[] = array['application/pdf']$q$, 'rows')),
('config', 'invoice PDFs: no storage policy mentions the invoices bucket (only the server reads / writes it)',
  pg_temp.sec_check(null, null,
    $q$select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
         and (coalesce(qual, '') ilike '%''invoices''%' or coalesce(with_check, '') ilike '%''invoices''%')$q$, 'empty')),
('database', 'reserved shop addresses: render, invoice, invoices',
  pg_temp.sec_check(null, null, $q$insert into public.shops (name, slug) values ('X', 'invoices')$q$, 'error', 'shops_slug_not_reserved_step13')),
('database', 'exchange days: 3 by default, empty = no limit, 1–365',
  pg_temp.sec_check(null, null, $q$update public.shops set exchange_days = 0 where id = pg_temp.demo_id()$q$, 'error', 'exchange_days',
    p_setup => $q$select 1 where (select exchange_days from public.shops where id = pg_temp.demo_id()) = 3$q$)),
('server', 'loyalty: an order the shop entered never earns (paid + delivered)',
  pg_temp.sec_check(null, null, $q$select 1 where coalesce((pg_temp.loy_acct()).stamps, 0) = 0
      and not exists (select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.shop_entered();
      select public.mark_paid(pg_temp.last_order_id())$q$)),
('server', 'game: an order the shop entered never gets a play',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.gplays() = 0$q$, 'rows',
    p_setup => $q$select pg_temp.game_on(pg_temp.five_off()); select pg_temp.pl_order(); select pg_temp.shop_entered();
      select public.mark_paid(pg_temp.last_order_id())$q$)),
('server', 'rewards: an order the shop entered can''t use a reward',
  pg_temp.sec_check(null, null, $q$select private.apply_order_reward(pg_temp.last_order_id(), pg_temp.loy_w(pg_temp.loy_wallet()), pg_temp.atok())$q$, 'error', 'reward_gone',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.pl_order(); select pg_temp.shop_entered()$q$));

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
insert into sec_results (who, test, result) values
('server', 'price engine: 2 x Building Blocks Set ($25) = $50, one line with its snapshot',
  pg_temp.sec_check(null, null, $q$select 1 from pg_temp.price(pg_temp.blocks_n(2)) r
      where (r ->> 'subtotal')::numeric = 50 and jsonb_array_length(r -> 'lines') = 1
        and (r -> 'lines' -> 0 ->> 'unit_price')::numeric = 25 and r -> 'lines' -> 0 ->> 'name' = 'Building Blocks Set'
        and (r -> 'lines' -> 0 ->> 'tracked')::boolean and (r ->> 'pieces')::int = 2$q$, 'rows')),
('server', 'price engine: = place_order for the same cart (same subtotal)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.price(pg_temp.blocks_n(1)) ->> 'subtotal')::numeric
      = (select subtotal from public.orders where id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.pl_order()$q$)),
('server', 'price engine: more than in stock = a stock problem (nothing raised)',
  pg_temp.sec_check(null, null, $q$select 1 from pg_temp.price(pg_temp.blocks_n(9)) r
      where jsonb_array_length(r -> 'problems') = 1 and (r -> 'problems' -> 0 ->> 'available')::int = 4$q$, 'rows')),
('server', 'price engine: a price the customer didn''t see = a price change',
  pg_temp.sec_check(null, null, $q$select 1 from pg_temp.price(pg_temp.blocks_n(1, 20)) r
      where (r -> 'changes' -> 0 ->> 'old_price')::numeric = 20 and (r -> 'changes' -> 0 ->> 'new_price')::numeric = 25$q$, 'rows')),
('server', 'price engine: an item not "Available for" the order type is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.price(pg_temp.blocks_n(1), 'pickup')$q$, 'error', 'item_not_for_type',
    p_setup => $q$update public.products set order_types = array['delivery'] where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('server', 'price engine: the max pieces limit applies',
  pg_temp.sec_check(null, null, $q$select pg_temp.price(pg_temp.blocks_n(3))$q$, 'error', 'at most 2 pieces',
    p_setup => $q$update public.shops set max_pieces = 2 where id = pg_temp.demo_id()$q$)),
('server', 'cart shape: an empty cart is refused',
  pg_temp.sec_check(null, null, $q$select private.cart_shape_check('[]'::jsonb)$q$, 'error', 'Your cart is empty')),
('server', 'cart shape: a quantity of 0 is refused',
  pg_temp.sec_check(null, null, $q$select private.cart_shape_check(jsonb_build_array(jsonb_build_object('product_id', gen_random_uuid(), 'quantity', 0)))$q$,
    'error', 'whole number')),
('anon', 'price engine: can''t be called from the browser',
  pg_temp.sec_check('anon', null, $q$select private.cart_shape_check('[]'::jsonb)$q$, 'error', 'permission denied'));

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
insert into sec_results (who, test, result) values
('staff', 'new order: staff save it, confirmed at once (pending + stage confirmed), source + who typed it kept',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'whatsapp' and (pg_temp.no()).status = 'pending'
      and (pg_temp.no()).stage = 'confirmed' and (pg_temp.no()).created_by = '00000000-0000-4000-8000-000000000003'
      and (pg_temp.no()).total = 28 and (pg_temp.no()).delivery_fee = 3$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'new order: stock goes down (4 → 2 for 2 pieces)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 2$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(2)))$q$)),
('staff', 'new order: the invoice number continues the shop''s numbering',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).order_number = (select max(order_number) from public.orders o
      where o.shop_id = pg_temp.demo_id() and o.id <> pg_temp.last_order_id()) + 1 and (pg_temp.no()).display_number is not null$q$, 'rows',
    p_setup => $q$select pg_temp.pl_order(); select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'new order: a history line "Order created" by the shop',
  pg_temp.sec_check(null, null, $q$select 1 from public.order_history h where h.order_id = pg_temp.last_order_id()
      and h.text = 'Order created' and h.actor_label = 'Shop'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'new order: staff can''t give a discount',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"discount": 5}')$q$, 'error', 'right_missing: give_discount',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'new order: staff can''t type their own delivery fee',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"delivery_fee": 0}')$q$, 'error', 'right_missing: change_delivery_fee',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('owner', 'new order: an owner''s discount ($5): total = 25 − 5 + 3, kept as the shop''s discount',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).discount = 5 and (pg_temp.no()).shop_discount = 5 and (pg_temp.no()).total = 23$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"discount": 5}')$q$)),
('owner', 'new order: a discount can''t be more than the items',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"discount": 26}')$q$, 'error', 'more than the items',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('owner', 'new order: an owner''s own delivery fee ($0)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).delivery_fee = 0 and (pg_temp.no()).total = 25$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"delivery_fee": 0}')$q$)),
('staff', 'new order: works while the shop is closed / paused and below the minimum order (website-only rules)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'whatsapp'$q$, 'rows',
    p_setup => $q$update public.shops set accepting_orders = false, min_order_amount = 100 where id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'new order: delivery coverage still checked (no delivery to Akkar)',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"governorate": "Akkar", "district": "Akkar"}')$q$, 'error', 'does not deliver',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'new order: "Available for" still checked',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"method": "pickup"}')$q$, 'error', 'item_not_for_type',
    p_setup => $q$update public.products set order_types = array['delivery'] where id = pg_temp.demo_item('Building Blocks Set');
      select pg_temp.as_staff()$q$)),
('staff', 'new order: pickup works even when the website has pickup off',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).method = 'pickup' and (pg_temp.no()).delivery_fee = 0$q$, 'rows',
    p_setup => $q$update public.shops set pickup_on = false where id = pg_temp.demo_id(); select pg_temp.as_staff(); select pg_temp.new_order('{"method": "pickup"}')$q$)),
('staff', 'new order: more than in stock = nothing saved, the stock problem comes back',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(9))) ->> 'error' = 'stock'
      and pg_temp.blocks_stock() = 4$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'new order: source must be WhatsApp / Instagram / Phone / Other',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"source": "website"}')$q$, 'error', 'where the order came from',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'new order: no dine-in (delivery or pickup only)',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"method": "dine_in"}')$q$, 'error', 'pickup or delivery',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'new order: Whish only when the shop has Whish on',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"payment": "whish"}')$q$, 'error', 'whish_off',
    p_setup => $q$update public.shops set whish_on = false where id = pg_temp.demo_id(); select pg_temp.as_staff()$q$)),
('staff', 'new order: the email is saved (My account) but the order never earns',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).customer_email = 'rami@example.test' and (pg_temp.no()).account_id is not null
      and not exists (select 1 from public.loyalty_ledger l where l.order_id = pg_temp.last_order_id())$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.as_staff(); select pg_temp.new_order('{"email": "Rami@Example.test"}');
      select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'new order: no "new order" email for an order the shop typed',
  pg_temp.sec_check(null, null, $q$select 1 from public.notification_outbox where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$update public.shop_notification_settings set email_enabled = true, order_emails = array['shop@example.test'] where shop_id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('server', 'new order: the "shop order" key can''t be faked (place_order without it = a normal website order)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'website' and (pg_temp.no()).status = 'unconfirmed'$q$, 'rows',
    p_setup => $q$select public.place_order('kefada-demo', 'Test', '70123456', 'delivery', 'Beirut', 'Beirut', 'Achrafieh', null, 'Street 1', null, null,
      pg_temp.blocks_n(1), true, '{"shop_order": "x", "source": "phone"}')$q$)),
('anon', 'new order: a visitor can''t call it',
  pg_temp.sec_check('anon', null, $q$select public.order_create(gen_random_uuid(), '{}')$q$, 'error', 'permission denied')),
('other', 'new order: someone from another shop can''t create one here',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order()$q$, 'error', 'right_missing',
    p_setup => $q$select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('staff', 'phone lookup: a known phone gives the name, email and its delivery addresses',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_lookup(pg_temp.demo_id(), '03 123 456') r where (r ->> 'known')::boolean
      and r ->> 'name' = 'Rami' and r ->> 'email' = 'rami@example.test' and jsonb_array_length(r -> 'addresses') = 2
      and r -> 'addresses' -> 0 ->> 'street' = 'New street'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order('{"phone": "03123456", "email": "rami@example.test"}');
      select pg_temp.new_order('{"phone": "03123456"}');
      select pg_temp.new_order('{"phone": "03123456", "street": "New street"}');
      update public.orders set created_at = now() + interval '2 minutes' where shop_id = pg_temp.demo_id() and street = 'New street'$q$)),
('owner', 'new order: a higher total ($35 for $25 + $3) adds $7 to the item price',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).total = 35 and (pg_temp.no()).subtotal = 32 and (pg_temp.no()).discount = 0
      and (select unit_price from public.order_items where order_id = pg_temp.last_order_id()) = 32
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Prices raised by $7.00 (new total)')$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"markup": 7}')$q$)),
('owner', 'new order: a higher total over 2 pieces = whole cents per piece, total exact ($0.50 on 2 x $25)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).total = 53.50
      and (select unit_price from public.order_items where order_id = pg_temp.last_order_id()) = 25.25$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(2), 'markup', 0.5))$q$)),
('staff', 'new order: staff can''t raise the prices (a higher total)',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"markup": 7}')$q$, 'error', 'right_missing: change_price',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('owner', 'new order: a discount and a higher total can''t go together',
  pg_temp.sec_check(null, null, $q$select pg_temp.new_order('{"markup": 7, "discount": 2}')$q$, 'error', 'can''t go together',
    p_setup => $q$select pg_temp.as_owner()$q$)),
('staff', 'phone lookup: a newer PICKUP order doesn''t hide the address (auto-fill = the latest order with an address)',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_lookup(pg_temp.demo_id(), '03 123 457') r
      where jsonb_array_length(r -> 'addresses') = 1 and r -> 'addresses' -> 0 ->> 'street' = 'Old street'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order('{"phone": "03123457", "street": "Old street"}');
      select pg_temp.new_order('{"phone": "03123457", "method": "pickup", "street": null, "city": null, "governorate": null, "district": null}');
      update public.orders set created_at = now() + interval '2 minutes' where id = pg_temp.last_order_id()$q$)),
('staff', 'phone lookup: an unknown phone = empty',
  pg_temp.sec_check(null, null, $q$select 1 from public.customer_lookup(pg_temp.demo_id(), '81999888') r where not (r ->> 'known')::boolean and r ->> 'name' is null$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('other', 'phone lookup: someone from another shop gets nothing',
  pg_temp.sec_check(null, null, $q$select public.customer_lookup(pg_temp.demo_id(), '70123456')$q$, 'error', 'Shop not found',
    p_setup => $q$select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$));

-- =====================================================================
-- G24. Step 12 Part 4: counter sale (migration 20270103130000)
-- =====================================================================
-- A counter sale: pickup, no customer, 1 Building Blocks Set ($25), paid now.
create or replace function pg_temp.counter(p_extra jsonb default '{}')
returns jsonb language sql as $f$
  select public.order_create(pg_temp.demo_id(), jsonb_build_object('counter', true, 'method', 'pickup', 'items', pg_temp.blocks_n(1)) || p_extra)
$f$;
insert into sec_results (who, test, result) values
('staff', 'counter sale: no customer needed; paid + picked up at once, source "counter", stock down',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'counter' and (pg_temp.no()).status = 'paid'
      and (pg_temp.no()).stage = 'picked_up' and (pg_temp.no()).customer_id is null and pg_temp.blocks_stock() = 3
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Paid at the counter (cash)')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter()$q$)),
('staff', 'counter sale: cash $30 for $25 = $5 change',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).cash_received = 30 and (pg_temp.no()).cash_change = 5$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter('{"received_usd": 30}')$q$)),
('staff', 'counter sale: $10 + 1,342,500 LBP at 89,500 = $25, no change; the rate is kept',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).cash_change = 0 and (pg_temp.no()).cash_received_lbp = 1342500
      and (pg_temp.no()).cash_rate = 89500$q$, 'rows',
    p_setup => $q$update public.shops set lbp_rate = 89500 where id = pg_temp.demo_id();
      select pg_temp.as_staff(); select pg_temp.counter('{"received_usd": 10, "received_lbp": 1342500}')$q$)),
('staff', 'counter sale: too little cash = refused, nothing saved',
  pg_temp.sec_check(null, null, $q$select pg_temp.counter('{"received_usd": 20}')$q$, 'error', 'cash_short',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'counter sale: LBP without a rate is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.counter('{"received_lbp": 3000000}')$q$, 'error', 'LBP rate',
    p_setup => $q$update public.shops set lbp_rate = null where id = pg_temp.demo_id(); select pg_temp.as_staff()$q$)),
('staff', 'counter sale: Whish = received now, paid',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).payment_method = 'whish' and (pg_temp.no()).whish_status = 'received'
      and (pg_temp.no()).status = 'paid'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); select pg_temp.as_staff(); select pg_temp.counter('{"payment": "whish"}')$q$)),
('staff', 'counter sale: in Restaurant mode it is paid but still goes through the kitchen (stage kept)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'paid' and (pg_temp.no()).stage = 'confirmed'
      and (pg_temp.no()).kitchen_state = 'new'$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.as_staff(); select pg_temp.counter()$q$)),
('staff', 'counter sale: a pickup only',
  pg_temp.sec_check(null, null, $q$select pg_temp.counter('{"method": "delivery"}')$q$, 'error', 'counter sale is a pickup',
    p_setup => $q$select pg_temp.as_staff()$q$)),
('staff', 'counter sale: a phone, when given, must be a real mobile; then the customer is kept',
  pg_temp.sec_check(null, null, $q$select 1 where (select c.phone from public.customers c where c.id = (pg_temp.no()).customer_id) = '+96170123456'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter('{"phone": "70123456"}')$q$)),
('server', 'counter sale: never earns stamps',
  pg_temp.sec_check(null, null, $q$select 1 from public.loyalty_ledger where order_id = pg_temp.last_order_id()$q$, 'empty',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.as_staff(); select pg_temp.counter('{"email": "rami@example.test", "name": "Rami"}')$q$));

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
insert into sec_results (who, test, result) values
('staff', 'edit: 1 → 2 pieces: stock 3 → 2, total $53, one history line with the change',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 2 and (pg_temp.no()).subtotal = 50 and (pg_temp.no()).total = 53
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id()
                  and h.text like 'Order edited: Building Blocks Set: 1 → 2;%Total $28.00 → $53.00%' and h.actor_label = 'Shop')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$)),
('staff', 'edit: stock is given back FIRST (4 pieces = all the stock, replaced by 4 new ones)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 0 and (select sum(quantity) from public.order_items where order_id = pg_temp.last_order_id()) = 4
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like '%Removed 4 × Building Blocks Set%Added 4 × Building Blocks Set%')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(4)));
      select pg_temp.ed(jsonb_build_object('items', pg_temp.blocks_n(4)))$q$)),
('staff', 'edit: a smaller quantity gives the stock back (3 → 1: stock 1 → 3)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 3$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(3)));
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1)))$q$)),
('staff', 'edit: not enough stock = refused, nothing changed',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(5)))$q$, 'error', 'Not enough stock',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'edit: a new line follows the price rules (a price the shop didn''t see is refused)',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1) || pg_temp.blocks_n(1, 20)))$q$, 'error', 'edit_problems',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'edit: at least one item (cancel the order instead)',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed('{"items": []}')$q$, 'error', 'edit_empty',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'edit: not once it is delivered / paid at the door (stage done)',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$, 'error', 'edit_locked',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'edit: never a table round (table bills keep their own editing)',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$, 'error', 'edit_locked',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.as_staff()$q$)),
('staff', 'edit: staff keep the owner''s discount but can''t change it',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'discount', 3))$q$, 'error', 'right_missing: give_discount',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"discount": 5}'); select pg_temp.as_staff();
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2), 'discount', 5))$q$)),
('staff', 'edit: staff can''t change the delivery fee',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'delivery_fee', 0))$q$, 'error', 'right_missing: change_delivery_fee',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('owner', 'edit: an owner changes the discount ($5 → $8) and the fee ($3 → $0)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).shop_discount = 8 and (pg_temp.no()).discount = 8 and (pg_temp.no()).delivery_fee = 0
      and (pg_temp.no()).total = 17$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"discount": 5}');
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'discount', 8, 'delivery_fee', 0))$q$)),
('owner', 'edit: "Free order" while editing (S12-1: same choices as New order) = items + delivery off, total $0',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).discount = 25 and (pg_temp.no()).delivery_fee = 0 and (pg_temp.no()).total = 0$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order();
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'discount', 25, 'delivery_fee', 0))$q$)),
('staff', 'edit: the address changes (same governorate = same fee) with a history line',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).street = 'Street 9' and (pg_temp.no()).delivery_fee = 3
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like '%Address: Achrafieh, Street 9%')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order();
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'address', jsonb_build_object('governorate', 'Beirut', 'district', 'Beirut',
        'city', 'Achrafieh', 'street', 'Street 9')))$q$)),
('staff', 'edit: a place the delivery prices don''t cover is refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'address', jsonb_build_object('governorate', 'Akkar', 'district', 'Akkar',
        'city', 'Halba', 'street', 'Street 1')))$q$, 'error', 'edit_not_covered',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'edit: a PAID order that goes up = back to pending, "Customer owes $25", paid amount kept, cash to collect $25',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'pending' and (pg_temp.no()).paid_amount = 25 and (pg_temp.no()).total = 50
      and private.cash_part(pg_temp.no()) = 25 and (private.track_view(pg_temp.no()) ->> 'to_pay')::numeric = 25
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like '%Customer owes $25.00%')
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Waiting for the extra $25.00')$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$)),
('staff', 'edit: a PAID order that goes down stays paid with "Refund owed $25"',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'paid' and (pg_temp.no()).refund_owed = 25 and (pg_temp.no()).total = 25$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(2); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1)))$q$)),
('staff', 'S12-2: paid on Whish, edited up, then CANCELLED = "Refund owed $25" (what was received) + history line',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'cancelled' and (pg_temp.no()).refund_owed = 25 and (pg_temp.no()).paid_amount is null
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Refund owed $25.00 (money already received)')$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)));
      select public.cancel_order(pg_temp.last_order_id(), 'Customer changed mind')$q$)),
('staff', 'S12-2: then "Refund sent by Whish" clears it',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null and (pg_temp.no()).refunded = 25$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)));
      select public.cancel_order(pg_temp.last_order_id(), 'x'); select public.refund_sent(pg_temp.last_order_id())$q$)),
('staff', 'S12-2: a paid deposit + the shop cancels = the deposit is owed back',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed = 5 and (pg_temp.no()).deposit_kept is null$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.request_deposit(pg_temp.last_order_id(), 5);
      select public.deposit_paid(pg_temp.last_order_id()); select public.cancel_order(pg_temp.last_order_id(), 'Out of stock')$q$)),
('staff', 'S12-2: a paid deposit + the customer REFUSED = the deposit stays with the shop (nothing owed)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null and (pg_temp.no()).deposit_kept = 5$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.request_deposit(pg_temp.last_order_id(), 5);
      select public.deposit_paid(pg_temp.last_order_id()); select public.mark_refused(pg_temp.last_order_id())$q$)),
('staff', 'S12-2: a cash order cancelled = nothing owed, no refund line',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null
      and not exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like 'Refund owed%')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.cancel_order(pg_temp.last_order_id(), 'x')$q$)),
('staff', 'edit: up then back down = paid again, nothing owed',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'paid' and (pg_temp.no()).paid_amount is null and (pg_temp.no()).refund_owed is null$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)));
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1)))$q$)),
('staff', 'edit: a restaurant order already in the kitchen is marked "Changed"',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).kitchen_changed_at is not null and (pg_temp.no()).kitchen_change_note like 'Changed:%'$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.as_staff(); select pg_temp.new_order(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$)),
('staff', 'edit: the kitchen "Changed" line = items only (no prices, fees or totals; S12-1)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).kitchen_change_note like 'Changed: Building Blocks Set: 1 → 2; Added 1 × Building Blocks Set%' and (pg_temp.no()).kitchen_change_note not like '%Discount%' and (pg_temp.no()).kitchen_change_note not like '%Total%'
      and (pg_temp.no()).kitchen_change_note not like '%$%'$q$, 'rows',
    p_setup => $q$select pg_temp.rest_on(); select pg_temp.as_owner(); select pg_temp.new_order();
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2) || pg_temp.blocks_n(1), 'discount', 2, 'delivery_fee', 0))$q$)),
('staff', 'table edit: the kitchen line has no price (" @ $" dropped)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.table_edit_line(pg_temp.last_line(), 2, null, null);
       select 1 from public.orders o where o.id = pg_temp.last_order_id() and o.kitchen_change_note like 'Changed: 2 ×%' and o.kitchen_change_note not like '%$%'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5()$q$)),
('server', 'edit: a held reward stays while the order still meets its rules ($5 off, 2 pieces: total 50 − 5 + 3)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).reward_amount = 5 and (pg_temp.no()).discount = 5 and (pg_temp.no()).total = 48
      and (pg_temp.loy_rew()).state = 'held'$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 5, 20)));
      select pg_temp.as_owner(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$)),
('server', 'edit: a held reward whose minimum isn''t met any more is released (back in the wallet)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).reward_id is null and (pg_temp.no()).discount = 10 and (pg_temp.loy_rew()).state = 'ready'
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like '%Reward removed:%')$q$, 'rows',
    p_setup => $q$select pg_temp.loy('stamps'); select pg_temp.loy_link(); select pg_temp.loy_pay(pg_temp.loy_w(pg_temp.loy_wallet('amount', 5, 20)));
      select pg_temp.as_owner(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1), 'discount', 10))$q$)),
('other shop', 'edit: another shop''s member can''t edit the order',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$, 'error', 'Order not found',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order();
      select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('staff', 'owed fix: a Whish-paid order edited up asks the rest on Whish again (waiting, new due time, old screenshots cleared)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).whish_status = 'waiting' and (pg_temp.no()).whish_due_at > now()
      and (pg_temp.no()).whish_proofs = '{}' and (pg_temp.no()).whish_proof_path is null$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$)),
('staff', 'owed fix: Whish received for the rest = paid, nothing owed, history says the rest',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'paid' and (pg_temp.no()).paid_amount is null and (pg_temp.no()).whish_status = 'received'
      and private.cash_part(pg_temp.no()) = 0
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like 'Whish payment received (the rest after an edit: $25.00)%')$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2))); select public.whish_received(pg_temp.last_order_id())$q$)),
('staff', 'owed fix: edited up then back down = Whish received again',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'paid' and (pg_temp.no()).whish_status = 'received'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)));
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1)))$q$)),
('staff', 'owed fix: items-only Whish waiting for the rest collects only the courier fee; "pays cash instead" = the rest + the delivery fee',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).payment_method = 'cod' and (pg_temp.no()).total = 53 and private.cash_part(pg_temp.no()) = 28$q$, 'rows',
    p_setup => $q$select pg_temp.whish_on(); update public.shops set delivery_by = 'company', whish_items_only = true where slug = 'kefada-demo';
      select pg_temp.pay_order('whish'); select pg_temp.as_staff(); select public.whish_received(pg_temp.last_order_id());
      select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)));
      do $d$ begin
        if (pg_temp.no()).courier_fee <> 3 or private.cash_part(pg_temp.no()) <> 0 or private.whish_cash(pg_temp.no()) <> 3 or (pg_temp.no()).whish_status <> 'waiting' then
          raise exception 'items-only waiting state wrong';
        end if;
      end $d$;
      select public.whish_to_cash(pg_temp.last_order_id())$q$)),
('anon', 'edit: not from the browser without a login',
  pg_temp.sec_check('anon', null, $q$select public.order_edit(gen_random_uuid(), '{"items": []}')$q$, 'error', 'permission denied'));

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
insert into sec_results (who, test, result) values
('staff', 'invoices: a counter sale (paid + picked up) is listed, under Paid and Counter',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.inv() and pg_temp.inv(null, 'paid') and pg_temp.inv(null, null, 'counter')
      and not pg_temp.inv(null, 'unpaid') and not pg_temp.inv(null, null, 'website')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter()$q$)),
('staff', 'invoices: an open order is NOT an invoice (it is on Live)',
  pg_temp.sec_check(null, null, $q$select 1 where not pg_temp.inv()$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'invoices: a cancelled order is listed under Cancelled',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.inv(null, 'cancelled') and not pg_temp.inv(null, 'paid')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('staff', 'invoices: search by phone (any way it is typed), name and number',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.inv('70 123 456') and pg_temp.inv('+961 70123456') and pg_temp.inv('rami')
      and pg_temp.inv((pg_temp.no()).display_number) and pg_temp.inv(right((pg_temp.no()).display_number, 4)) and not pg_temp.inv('Nobody here')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order(); select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('staff', 'invoices: days in Beirut time (today yes, up to yesterday no)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.inv(null, null, null, (now() at time zone 'Asia/Beirut')::date, (now() at time zone 'Asia/Beirut')::date)
      and not pg_temp.inv(null, null, null, null, (now() at time zone 'Asia/Beirut')::date - 1)$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter()$q$)),
('staff', 'invoices: "%" in the search is a plain character, not "everything"',
  pg_temp.sec_check(null, null, $q$select 1 where not pg_temp.inv('%')$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter()$q$)),
('staff', 'invoices: a table round is not an invoice',
  pg_temp.sec_check(null, null, $q$select 1 where not pg_temp.inv()$q$, 'rows',
    p_setup => $q$select pg_temp.tables_on(); select pg_temp.round(pg_temp.dev('a')); select pg_temp.as_staff()$q$)),
('staff', 'invoices: a CLOSED table bill is ONE row (kind bill, Paid, Table, cash, its total), its rounds are not',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.invb()) ->> 'kind' = 'bill' and (pg_temp.invb()) ->> 'paid_with' = 'cash'
      and (pg_temp.invb()) ->> 'table_name' = 'T5' and ((pg_temp.invb()) ->> 'rounds')::int >= 1
      and ((pg_temp.invb()) ->> 'total')::numeric = (select sum(total) from public.orders where table_bill_id = pg_temp.last_bill() and status = 'paid')
      and pg_temp.invb(null, 'paid') is not null and pg_temp.invb(null, null, 'table') is not null
      and pg_temp.invb(null, 'unpaid') is null and pg_temp.invb(null, null, 'website') is null and not pg_temp.inv()$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      select pg_temp.round(pg_temp.dev('a'), pg_temp.last_bill()); select pg_temp.as_staff();
      select public.table_close_bill(pg_temp.last_bill(), 'cash')$q$)),
('staff', 'invoices: a bill is found by its table, its check number ("#N") and not by a random name',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.invb('t5') is not null
      and pg_temp.invb('#' || (select check_number from public.table_bills where id = pg_temp.last_bill())) is not null
      and pg_temp.invb('Nobody here') is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5();
      select pg_temp.as_staff(); select public.table_close_bill(pg_temp.last_bill(), 'card')$q$)),
('staff', 'invoices: an OPEN bill is not an invoice yet',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.invb() is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.open_t5(); select pg_temp.as_staff()$q$)),
('other shop', 'invoices: another shop''s member gets nothing',
  pg_temp.sec_check(null, null, $q$select public.invoices_find(pg_temp.demo_id())$q$, 'error', 'Shop not found',
    p_setup => $q$select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('anon', 'invoices: not from the browser without a login',
  pg_temp.sec_check('anon', null, $q$select public.invoices_find(gen_random_uuid())$q$, 'error', 'permission denied'));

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
insert into sec_results (who, test, result) values
('staff', 'exchange: same item back + taken again = a NEW linked order (source exchange), $0 to pay; the new piece leaves stock now, the returned one waits',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'exchange' and (pg_temp.no()).exchange_of = (pg_temp.orig()).id
      and (pg_temp.no()).exchange_credit = 25 and (pg_temp.no()).discount = 25 and (pg_temp.no()).total = 0 and (pg_temp.no()).refund_owed is null
      and (pg_temp.no()).status = 'pending' and (pg_temp.no()).stage = 'confirmed' and (pg_temp.no()).customer_id = (pg_temp.orig()).customer_id
      and (pg_temp.no()).notes like 'Exchange of %' and pg_temp.blocks_stock() = 2
      and (select exchanged_qty from public.order_items where order_id = (pg_temp.orig()).id limit 1) = 1
      and not exists (select 1 from public.stock_changes c where c.order_id = (pg_temp.orig()).id and c.reason = 'order_exchange')
      and (select count(*) from public.order_exchange_lines x where x.exchange_id = pg_temp.last_order_id() and x.restocked_at is null) = 1
      and exists (select 1 from public.order_history h where h.order_id = (pg_temp.orig()).id and h.text like 'Exchange → %back in stock%credit $25.00%')
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like 'Exchange of %customer pays $0.00%')
      and (pg_temp.orig()).status = 'paid' and not private.online_order(pg_temp.no())$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: an exchange delivery fee = what the customer pays',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).delivery_fee = 4 and (pg_temp.no()).total = 4$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1), '{"delivery_fee": 4}')$q$)),
('staff', 'exchange: a damaged piece does NOT go back in stock',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 2
      and exists (select 1 from public.order_history h where h.order_id = (pg_temp.orig()).id and h.text like '%damaged%')$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1), '{}', true); select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'exchange: more new items = the customer pays the difference (2 × $25 − $25 credit)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).subtotal = 50 and (pg_temp.no()).discount = 25 and (pg_temp.no()).total = 25$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(2))$q$)),
('staff', 'exchange: fewer new items = a $21 refund WAITING for the exchange to be done (2 back, 1 new: $25), the fee comes off first',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).total = 0 and (pg_temp.no()).delivery_fee = 0 and (pg_temp.no()).refund_owed is null
      and (pg_temp.no()).exchange_refund = 21
      and (pg_temp.no()).exchange_credit = 50$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}')$q$)),
('staff', 'exchange: the credit = what was really paid (a $5 discount: 2 pieces paid $45 → $22.50 each)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).exchange_credit = 22.5 and (pg_temp.no()).total = 2.5$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order(jsonb_build_object('items', pg_temp.blocks_n(2), 'discount', 5));
      select public.mark_paid(pg_temp.last_order_id()); select pg_temp.as_staff(); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: never more pieces than are left on the line (twice the same piece = refused)',
  pg_temp.sec_check(null, null, $q$select public.order_exchange((pg_temp.orig()).id, jsonb_build_object('returns', jsonb_build_array(jsonb_build_object(
      'line_id', (select id from public.order_items where order_id = (pg_temp.orig()).id limit 1), 'quantity', 1)), 'items', pg_temp.blocks_n(1)))$q$,
    'error', 'exchange_too_many',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1)); select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'exchange: not enough stock for the new items = refused and NOTHING changes',
  pg_temp.sec_check(null, null, $q$select pg_temp.exch(1, pg_temp.blocks_n(9))$q$, 'error', 'exchange_problems',
    p_setup => $q$select pg_temp.done_order()$q$)),
('staff', 'exchange: only within the shop''s exchange days',
  pg_temp.sec_check(null, null, $q$select pg_temp.exch(1, pg_temp.blocks_n(1))$q$, 'error', 'exchange_too_late',
    p_setup => $q$select pg_temp.done_order(); update public.shops set exchange_days = 1 where id = pg_temp.demo_id();
      update public.orders set stage_at = now() - interval '2 days' where id = pg_temp.last_order_id()$q$)),
('staff', 'exchange: no limit when exchange days is empty',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'exchange'$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); update public.shops set exchange_days = null where id = pg_temp.demo_id();
      update public.orders set stage_at = now() - interval '200 days' where id = pg_temp.last_order_id(); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: only a delivered / picked-up order (not one still open)',
  pg_temp.sec_check(null, null, $q$select pg_temp.exch(1, pg_temp.blocks_n(1))$q$, 'error', 'exchange_locked',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.new_order()$q$)),
('staff', 'exchange: never in Restaurant mode (food is not exchanged)',
  pg_temp.sec_check(null, null, $q$select pg_temp.exch(1, pg_temp.blocks_n(1))$q$, 'error', 'exchange_restaurant',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.rest_on()$q$)),
('staff', 'exchange: a counter sale (no customer) can be exchanged too',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'exchange' and (pg_temp.no()).customer_id is null and (pg_temp.no()).method = 'pickup'$q$, 'rows',
    p_setup => $q$select pg_temp.as_staff(); select pg_temp.counter(); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: the exchange order can''t be edited (its credit stays as made)',
  pg_temp.sec_check(null, null, $q$select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(2)))$q$, 'error', 'edit_locked',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: settings — staff can''t change the exchange days',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$update public.shops set exchange_days = 9 where id = pg_temp.demo_id()$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other shop', 'exchange: another shop''s member can''t',
  pg_temp.sec_check(null, null, $q$select pg_temp.exch(1, pg_temp.blocks_n(1))$q$, 'error', 'Order not found',
    p_setup => $q$select pg_temp.done_order(); select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('staff', 'exchange: the returned piece is back in stock once the exchange order is delivered + paid (stock 2 → 3)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 3
      and exists (select 1 from public.stock_changes c where c.order_id = (pg_temp.orig()).id and c.reason = 'order_exchange' and c.change = 1)
      and (select restocked_at from public.order_exchange_lines x where x.exchange_id = pg_temp.last_order_id()) is not null$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1)); select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'exchange: one at a time (a second one while the first is still open is refused)',
  pg_temp.sec_check(null, null, $q$select public.order_exchange((pg_temp.orig()).id, jsonb_build_object('returns', jsonb_build_array(jsonb_build_object(
      'line_id', (select id from public.order_items where order_id = (pg_temp.orig()).id limit 1), 'quantity', 1)), 'items', pg_temp.blocks_n(1)))$q$,
    'error', 'exchange_open',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(1, pg_temp.blocks_n(1))$q$)),
('staff', 'exchange: cancelling the exchange order undoes it (new piece back, original piece exchangeable again, history)',
  pg_temp.sec_check(null, null, $q$select 1 where pg_temp.blocks_stock() = 3
      and (select exchanged_qty from public.order_items where order_id = (pg_temp.orig()).id limit 1) = 0
      and (select undone_at from public.order_exchange_lines x where x.exchange_id = pg_temp.last_order_id()) is not null
      and exists (select 1 from public.order_history h where h.order_id = (pg_temp.orig()).id and h.text like 'Exchange % undone%')$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1)); select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$)),
('staff', 'exchange: after a cancelled exchange, a new one is allowed',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'exchange' and (pg_temp.no()).status = 'pending'$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(); select pg_temp.exch(1, pg_temp.blocks_n(1)); select public.cancel_order(pg_temp.last_order_id(), 'x');
      select public.order_exchange((pg_temp.orig()).id, jsonb_build_object('returns', jsonb_build_array(jsonb_build_object(
        'line_id', (select id from public.order_items where order_id = (pg_temp.orig()).id limit 1), 'quantity', 1)), 'items', pg_temp.blocks_n(1)))$q$)),
('staff', 'exchange: the exchange lines are readable by members only (anon none)',
  pg_temp.sec_check('anon', null, $q$select * from public.order_exchange_lines$q$, 'denied')),
('staff', 'exchange: the typed exchange fee is kept (exchange_fee) even when the credit paid part of it',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).exchange_fee = 4 and (pg_temp.no()).delivery_fee = 0 and (pg_temp.no()).exchange_refund = 21$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}')$q$)),
('staff', 'exchange: "No refund" = the customer loses the difference (kept by the shop, nothing owed)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null and (pg_temp.no()).exchange_kept = 21 and (pg_temp.no()).total = 0
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text like '%no refund: $21.00 kept by the shop%')$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4, "no_refund": true}')$q$)),
('staff', 'refund: "Refund sent by Whish" records it (order_refunds), clears Refund owed, keeps the total refunded, history',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null and (pg_temp.no()).refunded = 21
      and (select sum(amount) from public.order_refunds r where r.order_id = pg_temp.last_order_id() and r.method = 'whish') = 21
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Refund sent on Whish $21.00 — sent to 70 123 456')$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}');
      select public.mark_paid(pg_temp.last_order_id()); select public.refund_sent(pg_temp.last_order_id(), 'sent to 70 123 456')$q$)),
('staff', 'S12-2: the exchange refund opens ("Refund owed $21") once the exchange order is delivered, with a history line',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed = 21 and (pg_temp.no()).stage in ('delivered', 'picked_up')
      and exists (select 1 from public.order_history h where h.order_id = pg_temp.last_order_id() and h.text = 'Exchange done: refund owed $21.00')$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}'); select public.mark_paid(pg_temp.last_order_id())$q$)),
('staff', 'S12-2: refund_sent refuses while the exchange is not done yet (nothing owed yet)',
  pg_temp.sec_check(null, null, $q$select public.refund_sent(pg_temp.last_order_id())$q$, 'error', 'refund_none',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}')$q$)),
('staff', 'S12-2: an exchange with money back CANCELLED = nothing owed',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).status = 'cancelled' and (pg_temp.no()).refund_owed is null$q$, 'rows',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1), '{"delivery_fee": 4}');
      select public.cancel_order(pg_temp.last_order_id(), 'Customer kept the old one')$q$)),
('staff', 'refund: an edited-down paid order can be refunded too',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).refund_owed is null and (pg_temp.no()).refunded = 25 and (pg_temp.no()).status = 'paid'$q$, 'rows',
    p_setup => $q$select pg_temp.whish_paid(2); select pg_temp.ed(jsonb_build_object('items', pg_temp.keep(1))); select public.refund_sent(pg_temp.last_order_id())$q$)),
('staff', 'refund: nothing owed = refused',
  pg_temp.sec_check(null, null, $q$select public.refund_sent(pg_temp.last_order_id())$q$, 'error', 'refund_none',
    p_setup => $q$select pg_temp.done_order()$q$)),
('other shop', 'refund: another shop''s member can''t',
  pg_temp.sec_check(null, null, $q$select public.refund_sent(pg_temp.last_order_id())$q$, 'error', 'Order not found',
    p_setup => $q$select pg_temp.done_order(2); select pg_temp.exch(2, pg_temp.blocks_n(1));
      select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true)$q$)),
('anon', 'refund: not from the browser without a login (function + table)',
  pg_temp.sec_check('anon', null, $q$select public.refund_sent(gen_random_uuid())$q$, 'error', 'permission denied')),
('anon', 'refund: the refunds list is never public',
  pg_temp.sec_check('anon', null, $q$select * from public.order_refunds$q$, 'denied')),
('owner', 'free order (on the house): every item off + delivery $0 = total $0, items still taken from stock',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).total = 0 and (pg_temp.no()).discount = 25 and (pg_temp.no()).delivery_fee = 0
      and pg_temp.blocks_stock() = 3$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); select pg_temp.new_order('{"discount": 25, "delivery_fee": 0}')$q$)),
('anon', 'exchange: not from the browser without a login',
  pg_temp.sec_check('anon', null, $q$select public.order_exchange(gen_random_uuid(), '{}')$q$, 'error', 'permission denied'));

-- =====================================================================
-- G28. Step 14.3: blocking customers (migration 20270106120000)
-- =====================================================================
insert into sec_results (who, test, result) values
('staff', 'block: a reason is required (3–200 characters)',
  pg_temp.sec_check(null, null, $q$select public.customer_block(pg_temp.pa(), ' x ')$q$, 'error', 'block_reason',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff()$q$)),
('staff', 'block: staff block with a reason → status + history line with who',
  pg_temp.sec_check(null, null,
    $q$select 1 where public.customer_status(pg_temp.pa()) -> 'blocked' ->> 'reason' = 'Refused 3 times'
         and public.customer_status(pg_temp.pa()) -> 'blocked' ->> 'by' is not null
         and exists (select 1 from public.customer_history h where h.person_id = pg_temp.pa() and h.text = 'Blocked: Refused 3 times')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Refused 3 times')$q$)),
('customer', 'block: a website order from a blocked PHONE is refused (neutral code)',
  pg_temp.sec_check(null, null, $q$select pg_temp.demo_order(p_phone => '70555111')$q$, 'error', 'customer_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders')$q$)),
('customer', 'block: a website order with a blocked EMAIL (new phone) is refused when the email is linked',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.demo_order(p_phone => '70555999'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$,
    'error', 'customer_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders')$q$)),
('customer', 'block: linked records share the block (phone blocked → its linked email is blocked too)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.demo_order(p_phone => '70555888'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test')$q$,
    'error', 'customer_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_link(pg_temp.pa(), pg_temp.pb()); select public.customer_block(pg_temp.pa(), 'Fake orders')$q$)),
('customer', 'block: other customers still order (control)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.demo_order(p_phone => '70555777') ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders')$q$)),
('staff', 'block: the SHOP can still enter an order for a blocked customer (+ New order)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.no()).source = 'whatsapp' and (pg_temp.no()).customer_id is not null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders'); select pg_temp.new_order('{"phone": "70555111"}')$q$)),
('staff', 'block: + New order''s phone lookup shows the block',
  pg_temp.sec_check(null, null,
    $q$select 1 where public.customer_lookup(pg_temp.demo_id(), '70555111') -> 'blocked' ->> 'reason' = 'Fake orders'
         and public.customer_lookup(pg_temp.demo_id(), '70555111') ->> 'person' = pg_temp.pa()::text$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders')$q$)),
('staff', 'block: the Customers list marks them',
  pg_temp.sec_check(null, null,
    $q$select 1 from jsonb_array_elements(pg_temp.cust('70555111') -> 'rows') r where (r ->> 'blocked')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders')$q$)),
('customer', 'unblock: they can order online again + history line',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.demo_order(p_phone => '70555111') ->> 'ok')::boolean
         and exists (select 1 from public.customer_history h where h.person_id = pg_temp.pa() and h.text = 'Unblocked')$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders'); select public.customer_unblock(pg_temp.pa())$q$)),
('database', 'block: an OLD order of a blocked customer can still be edited / get its email corrected',
  pg_temp.sec_check(null, null,
    $q$select 1 where (select account_id from public.orders where id = current_setting('test.old')::uuid) is not null$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111'); select set_config('test.old', pg_temp.last_order_id()::text, false);
      update public.orders set created_at = now() - interval '1 day' where id = current_setting('test.old')::uuid;
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pa(), 'Fake orders');
      select private.set_order_email(current_setting('test.old')::uuid, 'later@example.test')$q$)),
('customer', 'block fix: blocking an EMAIL customer also blocks the phone on their orders (no email, phone typed without +961)',
  pg_temp.sec_check(null, null, $q$select pg_temp.demo_order(p_phone => '70555222')$q$, 'error', 'customer_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders')$q$)),
('customer', 'block fix: a blocked PHONE trying again with a brand-new email is still refused',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'brand.new@example.test')$q$,
    'error', 'customer_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pc(), 'Fake orders')$q$)),
('staff', 'block fix: the phone customer''s own page / list / + New order show the block too',
  pg_temp.sec_check(null, null,
    $q$select 1 where public.customer_status(pg_temp.pc()) -> 'blocked' ->> 'reason' = 'Fake orders'
         and public.customer_lookup(pg_temp.demo_id(), '70555222') -> 'blocked' ->> 'reason' = 'Fake orders'
         and exists (select 1 from jsonb_array_elements(pg_temp.cust('70555222') -> 'rows') r where (r ->> 'blocked')::boolean)$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders')$q$)),
('customer', 'block fix: Unblock from the PHONE customer''s page lifts the email customer''s block too',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.demo_order(p_phone => '70555222') ->> 'ok')::boolean
         and not exists (select 1 from private.group_block(pg_temp.pb()))$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders'); select public.customer_unblock(pg_temp.pc())$q$)),
('staff', 'block fix: a customer covered by another one''s block can''t be blocked twice',
  pg_temp.sec_check(null, null, $q$select public.customer_block(pg_temp.pc(), 'Again')$q$, 'error', 'already_blocked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders')$q$)),
('customer', 'block fix: other phones still order (control)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.demo_order(p_phone => '70555111') ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111');
      select pg_temp.demo_order(p_phone => '70555222'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.as_staff(); select public.customer_block(pg_temp.pb(), 'Fake orders')$q$)),
('non-member', 'block: another shop''s member can''t block',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.customer_block(pg_temp.pa(), 'Fake orders')$q$, 'error', 'Customer not found',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111')$q$)),
('anon', 'block: not from the browser without a login',
  pg_temp.sec_check('anon', null, $q$select public.customer_block(gen_random_uuid(), 'x')$q$, 'denied'));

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