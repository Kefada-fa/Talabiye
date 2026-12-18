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

-- Ids used below:
--   00000000-0000-4000-8000-000000000001  logged-in user, member of NO shop
--   00000000-0000-4000-8000-000000000002  temporary user, member of the demo shop
--   00000000-0000-4000-8000-000000000003  temporary user, STAFF of the demo shop
--   00000000-0000-4000-8000-000000000004  temporary user, owner of ANOTHER shop

-- =====================================================================
-- A. ANON (not logged in) — reading private data
-- =====================================================================
insert into sec_results (who, test, result) values
('anon', 'read customers',
  pg_temp.sec_check('anon', null, 'select * from public.customers', 'denied')),
('anon', 'read orders',
  pg_temp.sec_check('anon', null, 'select * from public.orders', 'denied')),
('anon', 'read orders.confirm_token',
  pg_temp.sec_check('anon', null, 'select confirm_token from public.orders', 'denied')),
('anon', 'read order_items',
  pg_temp.sec_check('anon', null, 'select * from public.order_items', 'denied')),
('anon', 'read delivery_outcomes',
  pg_temp.sec_check('anon', null, 'select * from public.delivery_outcomes', 'denied')),
('anon', 'read shop_members',
  pg_temp.sec_check('anon', null, 'select * from public.shop_members', 'denied')),
('anon', 'read Vault salt (vault.decrypted_secrets)',
  pg_temp.sec_check('anon', null, 'select * from vault.decrypted_secrets', 'denied')),
('anon', 'read Vault (vault.secrets)',
  pg_temp.sec_check('anon', null, 'select * from vault.secrets', 'denied')),
('anon', 'call private.phone_hash()',
  pg_temp.sec_check('anon', null, $q$select private.phone_hash('70123456')$q$, 'denied')),
('anon', 'call get_phone_risk()',
  pg_temp.sec_check('anon', null, $q$select * from public.get_phone_risk('70123456')$q$, 'denied')),
('anon', 'see inactive shop',
  pg_temp.sec_check('anon', null, $q$select * from public.shops where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$update public.shops set is_active = false where slug = 'kefada-demo'$q$)),
('anon', 'see inactive product',
  pg_temp.sec_check('anon', null, $q$select * from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$update public.products set is_active = false where name = 'Building Blocks Set'$q$));

-- =====================================================================
-- B. ANON — writing
-- =====================================================================
insert into sec_results (who, test, result) values
('anon', 'insert order directly',
  pg_temp.sec_check('anon', null, $q$insert into public.orders (shop_id, customer_id, delivery_address)
     select id, gen_random_uuid(), 'x' from public.shops limit 1$q$, 'denied')),
('anon', 'insert customer directly',
  pg_temp.sec_check('anon', null, $q$insert into public.customers (shop_id, name, phone)
     select id, 'x', '70123456' from public.shops limit 1$q$, 'denied')),
('anon', 'insert order item directly',
  pg_temp.sec_check('anon', null, $q$insert into public.order_items (shop_id, order_id, name, unit_price, list_price, quantity)
     select id, gen_random_uuid(), 'x', 0, 0, 1 from public.shops limit 1$q$, 'denied')),
('anon', 'insert product',
  pg_temp.sec_check('anon', null, $q$insert into public.products (shop_id, name, price)
     select id, 'x', 1 from public.shops limit 1$q$, 'denied')),
('anon', 'change product price',
  pg_temp.sec_check('anon', null, 'update public.products set price = 0', 'denied')),
('anon', 'change stock',
  pg_temp.sec_check('anon', null, 'update public.product_variants set stock = 999', 'denied')),
('anon', 'change shop plan',
  pg_temp.sec_check('anon', null, $q$update public.shops set plan = 'pro'$q$, 'denied')),
('anon', 'delete products',
  pg_temp.sec_check('anon', null, 'delete from public.products', 'denied')),
('anon', 'add shop category',
  pg_temp.sec_check('anon', null, $q$insert into public.shop_categories (slug, name) values ('hack', 'Hack')$q$, 'denied')),
('anon', 'join a shop as owner',
  pg_temp.sec_check('anon', null, $q$insert into public.shop_members (shop_id, user_id, role)
     select id, gen_random_uuid(), 'owner' from public.shops limit 1$q$, 'denied'));

-- =====================================================================
-- C. LOGGED-IN NON-MEMBER — reading
-- =====================================================================
insert into sec_results (who, test, result) values
('non-member', 'read customers',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.customers', 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'read orders (and confirm_token)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select confirm_token from public.orders', 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'read order_items',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select id, name, quantity from public.order_items', 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'read shop_members',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.shop_members', 'empty')),
('non-member', 'read delivery_outcomes',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.delivery_outcomes', 'denied')),
('non-member', 'read Vault salt',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from vault.decrypted_secrets', 'denied')),
('non-member', 'call private.phone_hash()',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$select private.phone_hash('70123456')$q$, 'denied')),
('non-member', 'call get_phone_risk()',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$select * from public.get_phone_risk('70123456')$q$, 'denied'));

-- =====================================================================
-- D. LOGGED-IN NON-MEMBER — writing
-- =====================================================================
insert into sec_results (who, test, result) values
('non-member', 'insert product into demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$insert into public.products (shop_id, name, price)
     select id, 'x', 1 from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('non-member', 'insert order into demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$insert into public.orders (shop_id, customer_id, delivery_address)
     select id, gen_random_uuid(), 'x' from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('non-member', 'make self owner of demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$insert into public.shop_members (shop_id, user_id, role)
     select id, '00000000-0000-4000-8000-000000000001', 'owner' from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('non-member', 'change product prices',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'update public.products set price = 0', 'empty')),
('non-member', 'change stock',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'update public.product_variants set stock = 999', 'empty')),
('non-member', 'change shop settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'update public.shops set delivery_fixed = 0', 'empty')),
('non-member', 'change shop plan',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$update public.shops set plan = 'pro'$q$, 'denied')),
('non-member', 'delete products',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'delete from public.products', 'empty')),
('non-member', 'change an order status directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$update public.orders set status = 'pending'$q$, 'denied',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'delete orders',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'delete from public.orders', 'denied')),
('non-member', 'change order_number',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'update public.orders set order_number = 1', 'denied'));

-- =====================================================================
-- E. get_phone_risk — only members of ACTIVE shops
-- =====================================================================
insert into sec_results (who, test, result) values
('member', 'member of ACTIVE shop CAN call get_phone_risk (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$select * from public.get_phone_risk('70123456')$q$, 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('member', 'member of INACTIVE shop cannot call get_phone_risk',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$select * from public.get_phone_risk('70123456')$q$, 'denied',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo';
      update public.shops set is_active = false where slug = 'kefada-demo'$q$));

-- =====================================================================
-- F. place_order — SERVER ONLY, plus all its rules (run as the server)
-- =====================================================================
insert into sec_results (who, test, result) values
('anon', 'call place_order directly (must go through our checkout)',
  pg_temp.sec_check('anon', null, 'select pg_temp.demo_order()', 'denied')),
('owner', 'logged-in users cannot call place_order directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', 'select pg_temp.demo_order()', 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('server', 'valid order works (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order() r) x
       where (r ->> 'ok')::boolean and r ->> 'display_number' like 'KF-%' and not (r ? 'confirm_token')$q$, 'rows')),
('server', 'new website order: unconfirmed + history "Order placed"',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.orders o join public.order_history h on h.order_id = o.id
       where o.id = pg_temp.last_order_id() and o.status = 'unconfirmed' and o.source = 'website'
         and h.text = 'Order placed on the website' and h.actor_label = 'Customer'$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('server', 'unknown shop',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with('[]'::jsonb, p_shop => 'no-such-shop')$q$, 'error', 'Shop not found')),
('server', 'inactive shop',
  pg_temp.sec_check('service_role', null, 'select pg_temp.demo_order()', 'error', 'Shop not found',
    p_setup => $q$update public.shops set is_active = false where slug = 'kefada-demo'$q$)),
('server', 'inactive product (using its saved id)',
  pg_temp.sec_check('service_role', null, 'select pg_temp.demo_order()', 'error', 'no longer available',
    p_setup => $q$update public.products set is_active = false where name = 'Building Blocks Set'$q$)),
('server', 'product from ANOTHER shop',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order('SecTest Product')$q$, 'error', 'no longer available',
    p_setup => $q$insert into public.shops (name, slug) values ('Security Test Shop', 'sec-test-shop');
      insert into public.products (shop_id, name, price) select id, 'SecTest Product', 5 from public.shops where slug = 'sec-test-shop'$q$)),
('server', 'option from ANOTHER shop',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(jsonb_build_object(
       'product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
       'variant_id', (select id from public.product_variants where label = 'SecTest Red'), 'quantity', 1)))$q$,
    'error', 'option in your cart is no longer available',
    p_setup => $q$insert into public.shops (name, slug) values ('Security Test Shop', 'sec-test-shop');
      insert into public.products (shop_id, name, price) select id, 'SecTest Product', 5 from public.shops where slug = 'sec-test-shop';
      insert into public.product_variants (shop_id, product_id, label, stock) select shop_id, id, 'SecTest Red', 5 from public.products where name = 'SecTest Product' and shop_id = (select id from public.shops where slug = 'sec-test-shop')$q$)),
('server', 'product with options but none chosen (uses the option''s own names)',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order('Kids Hoodie')$q$, 'error', 'Please choose Color and Size for Kids Hoodie')),
('server', 'quantity 0',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_qty => 0)$q$, 'error', 'from 1 to 99')),
('server', 'quantity -1',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_qty => -1)$q$, 'error', 'from 1 to 99')),
('server', 'quantity 100 (over the 99 safety cap)',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_qty => 100)$q$, 'error', 'from 1 to 99')),
('server', 'more than 20 of ONE item when the shop allows it (25, max pieces 30)',
  pg_temp.sec_check('service_role', null, $q$select 1 where (pg_temp.demo_order(p_qty => 25) ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.products set stock = null where name = 'Building Blocks Set';
      update public.shops set max_pieces = 30 where slug = 'kefada-demo'$q$)),
('server', 'one item is still limited by the shop''s max pieces (25 > 20)',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_qty => 25)$q$, 'error', 'at most 20 pieces',
    p_setup => $q$update public.products set stock = null where name = 'Building Blocks Set'$q$)),
('server', 'quantity 1.5',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', 1.5)))$q$,
    'error', 'from 1 to 99')),
('server', 'quantity as text "2"',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', '2')))$q$,
    'error', 'from 1 to 99')),
('server', 'hide -5 inside a total (-5 + 10)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(
       jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', -5),
       jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', 10)))$q$,
    'error', 'from 1 to 99')),
('server', 'same item twice, 60 + 50 = 110 (over 99)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(
       jsonb_build_object('product_id', (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                          'variant_id', (select id from public.product_variants where label = 'Chocolate'), 'quantity', 60),
       jsonb_build_object('product_id', (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                          'variant_id', (select id from public.product_variants where label = 'Chocolate'), 'quantity', 50)))$q$,
    'error', 'at most 99 of each item')),
('server', 'more than 20 pieces in total (5 + 8 + 10)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with(jsonb_build_array(
       jsonb_build_object('product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                          'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id where p.name = 'Cotton T-Shirt' and v.label = '2Y'), 'quantity', 5),
       jsonb_build_object('product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                          'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id where p.name = 'Cotton T-Shirt' and v.label = '4Y'), 'quantity', 8),
       jsonb_build_object('product_id', (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                          'variant_id', (select id from public.product_variants where label = 'Chocolate'), 'quantity', 10)))$q$,
    'error', 'at most 20 pieces')),
('server', '31 cart entries',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.order_with((select jsonb_agg(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', 1))
       from generate_series(1, 31)))$q$, 'error', 'Too many items')),
('server', 'landline phone refused',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_phone => '01 123 456')$q$, 'error', 'valid Lebanese mobile')),
-- stock problems
('server', 'not enough stock → list with how many are left (no options)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Building Blocks Set', 5) r) x
       where r ->> 'ok' = 'false' and r -> 'stock_problems' -> 0 ->> 'available' = '4'
         and r -> 'stock_problems' -> 0 ->> 'requested' = '5'$q$, 'rows')),
('server', 'not enough stock → message uses the option''s own name',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Whey Protein 1kg', 4, p_variant => 'Vanilla') r) x
       where r ->> 'ok' = 'false' and r -> 'stock_problems' -> 0 ->> 'option' = 'Flavor: Vanilla'
         and r ->> 'message' like '%Not enough stock for Whey Protein 1kg (Flavor: Vanilla): only 3 left%'$q$, 'rows')),
('server', 'sold-out combination of 2 options → listed as sold out',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Kids Hoodie', 1, p_variant => 'Red / M') r) x
       where r ->> 'ok' = 'false' and r -> 'stock_problems' -> 0 ->> 'option' = 'Color: Red / Size: M'
         and r ->> 'message' like '%sold out%'$q$, 'rows')),
('server', 'stock problem saves NOTHING',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order('Building Blocks Set', 5);
       select 1 from public.orders where shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty')),
('server', 'stock is held when the order is placed (2 options)',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order('Kids Hoodie', 2, p_variant => 'Navy / S');
       select 1 from public.product_variants where label = 'Navy / S' and stock = 2$q$, 'rows')),
-- prices
('server', 'sale price used; list price kept',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Cotton T-Shirt', 2, p_variant => '2Y') r) x
       where (r -> 'items' -> 0 ->> 'unit_price')::numeric = 10 and (r -> 'items' -> 0 ->> 'list_price')::numeric = 12
         and (r ->> 'subtotal')::numeric = 20$q$, 'rows')),
('server', 'option''s own price wins over the sale price',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Whey Protein 1kg', 1, p_variant => 'Cookies & Cream') r) x
       where (r -> 'items' -> 0 ->> 'unit_price')::numeric = 38$q$, 'rows',
    p_setup => $q$update public.products set sale_price = 30 where name = 'Whey Protein 1kg'$q$)),
('server', 'line keeps code, option label and cost',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.order_items where order_id = pg_temp.last_order_id()
       and code = 'WP-2001' and option_label = 'Flavor: Chocolate' and cost = 20$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order('Whey Protein 1kg', 1, p_variant => 'Chocolate')$q$)),
-- delivery fee (decided by the database)
('server', 'delivery to Beirut costs $3',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order() r) x where (r ->> 'delivery_fee')::numeric = 3 and (r ->> 'total')::numeric = 28$q$, 'rows')),
('server', 'delivery to Mount Lebanon / Matn costs $4',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order(p_gov => 'Mount Lebanon', p_district => 'Matn') r) x where (r ->> 'delivery_fee')::numeric = 4$q$, 'rows')),
('server', 'delivery to North / Tripoli costs $5',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order(p_gov => 'North', p_district => 'Tripoli') r) x where (r ->> 'delivery_fee')::numeric = 5$q$, 'rows')),
('server', 'no delivery to Akkar',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order(p_gov => 'Akkar', p_district => 'Akkar')$q$, 'error', 'does not deliver to Akkar')),
('server', 'free delivery at $60 or more',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Whey Protein 1kg', 2, p_variant => 'Chocolate') r) x
       where (r ->> 'delivery_fee')::numeric = 0 and (r ->> 'free_delivery')::boolean and (r ->> 'total')::numeric = 70$q$, 'rows')),
('server', 'pickup ON: no fee, no address needed (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order(p_method => 'pickup', p_gov => null, p_district => null) r) x
       where (r ->> 'delivery_fee')::numeric = 0 and (r ->> 'total')::numeric = 25$q$, 'rows',
    p_setup => $q$update public.shops set pickup_on = true where slug = 'kefada-demo'$q$)),
('server', 'pickup OFF (the default): pickup refused',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order(p_method => 'pickup', p_gov => null, p_district => null)$q$, 'error', 'does not offer pickup')),
('database', 'new shops are delivery-only by default',
  pg_temp.sec_check(null, null,
    $q$insert into public.shops (name, slug) values ('Default Shop', 'default-shop');
       select 1 from public.shops where slug = 'default-shop' and delivery_on and not pickup_on$q$, 'rows')),
('database', 'a shop cannot turn off BOTH delivery and pickup',
  pg_temp.sec_check(null, null,
    $q$update public.shops set delivery_on = false, pickup_on = false where slug = 'kefada-demo'$q$, 'error', 'shops_delivery_or_pickup')),
('owner', 'owner CAN turn pickup on (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set pickup_on = true where slug = 'kefada-demo' returning id$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff cannot change the pickup setting',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set pickup_on = true where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'change the pickup setting',
  pg_temp.sec_check('anon', null, 'update public.shops set pickup_on = true', 'denied')),
('server', 'fixed delivery fee mode uses the shop''s fixed fee',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order(p_gov => 'Akkar', p_district => 'Akkar') r) x where (r ->> 'delivery_fee')::numeric = 7$q$, 'rows',
    p_setup => $q$update public.shops set delivery_mode = 'fixed', delivery_fixed = 7 where slug = 'kefada-demo'$q$)),
('server', 'delivery turned off → must choose pickup',
  pg_temp.sec_check('service_role', null, 'select pg_temp.demo_order()', 'error', 'does not deliver at the moment',
    p_setup => $q$update public.shops set pickup_on = true, delivery_on = false where slug = 'kefada-demo'$q$)),
('server', 'district must belong to the governorate',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order(p_gov => 'Beirut', p_district => 'Tripoli')$q$, 'error', 'Please choose a district in Beirut')),
('server', 'delivery needs a street',
  pg_temp.sec_check('service_role', null,
    $q$select pg_temp.demo_order(p_street => '  ')$q$, 'error', 'Please enter your street')),
-- policy
('server', 'policy on: must be accepted',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_policy => false)$q$, 'error', 'accept the shop''s policy')),
('server', 'policy OFF: no agreement needed (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order(p_policy => false) r) x where (r ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.shops set policy_on = false where slug = 'kefada-demo'$q$)),
-- spam limits (per shop)
('server', 'max 3 unconfirmed orders per phone per shop',
  pg_temp.sec_check('service_role', null, 'select pg_temp.demo_order()', 'error', 'waiting for confirmation',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.demo_order(); select pg_temp.demo_order()$q$)),
('server', 'max 6 orders per phone per shop in 24 hours',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order('Whey Protein 1kg', 1, p_variant => 'Chocolate')$q$, 'error', 'limit of 6 orders in 24 hours',
    p_setup => $q$update public.products set stock = 50 where shop_id = (select id from public.shops where slug = 'kefada-demo') and name = 'Building Blocks Set'; select pg_temp.demo_order(); select pg_temp.demo_order();
      update public.orders set status = 'pending' where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order(); select pg_temp.demo_order();
      update public.orders set status = 'pending' where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order(); select pg_temp.demo_order()$q$)),
('server', 'the 5th and 6th orders of a phone in 24 hours still go through (control)',
  pg_temp.sec_check('service_role', null, $q$select 1 from (select pg_temp.demo_order() r) x where (r ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.products set stock = 50 where shop_id = (select id from public.shops where slug = 'kefada-demo') and name = 'Building Blocks Set'; select pg_temp.demo_order(); select pg_temp.demo_order();
      update public.orders set status = 'pending' where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order(); select pg_temp.demo_order();
      update public.orders set status = 'pending' where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order()$q$)),
('server', 'the 24h limit is PER SHOP: same phone can order in another shop (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order() r) x where (r ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$insert into public.shops (name, slug, delivery_fixed) values ('Other Shop', 'other-shop', 2);
      insert into public.products (shop_id, name, price) select id, 'Mug', 9 from public.shops where slug = 'other-shop';
      select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Mug' and shop_id = (select id from public.shops where slug = 'other-shop')), 'quantity', 1)), p_shop => 'other-shop') from generate_series(1, 3);
      update public.orders set status = 'pending' where shop_id = (select id from public.shops where slug = 'other-shop');
      select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Mug' and shop_id = (select id from public.shops where slug = 'other-shop')), 'quantity', 1)), p_shop => 'other-shop');
      select 1 where (select count(*) from public.orders where shop_id = (select id from public.shops where slug = 'other-shop')) = 4$q$)),
('server', 'max 25 website orders per hour per shop',
  pg_temp.sec_check('service_role', null, $q$select pg_temp.demo_order(p_phone => '81 999 999')$q$, 'error', 'receiving a lot of orders',
    p_setup => $q$update public.products set stock = null where name = 'Building Blocks Set';
      select pg_temp.demo_order(p_phone => '70' || lpad(i::text, 6, '0')) from generate_series(1, 25) i$q$)),
('server', 'existing customer is not renamed by a new order',
  pg_temp.sec_check(null, null, $q$select 1 from public.customers where phone = '+96170999888' and name = 'Test'$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70999888');
      select pg_temp.order_with(jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'quantity', 1)),
                                p_phone => '70 999 888', p_name => 'Someone Else')$q$));

-- =====================================================================
-- H. NOTIFICATIONS (settings, push tokens, outbox)
-- Temporary users:  …0002 = OWNER of the demo shop
--                   …0003 = STAFF of the demo shop
-- =====================================================================
insert into sec_results (who, test, result) values
-- anon
('anon', 'read shop_notification_settings',
  pg_temp.sec_check('anon', null, 'select * from public.shop_notification_settings', 'denied')),
('anon', 'read device_push_tokens',
  pg_temp.sec_check('anon', null, 'select * from public.device_push_tokens', 'denied')),
('anon', 'read notification_outbox',
  pg_temp.sec_check('anon', null, 'select * from public.notification_outbox', 'denied')),
('anon', 'add a row to notification_outbox',
  pg_temp.sec_check('anon', null, $q$insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
     select shop_id, id, 'order.created', 'email', 'x@example.com' from public.orders limit 1$q$, 'denied')),
('anon', 'call claim_notifications()',
  pg_temp.sec_check('anon', null, 'select * from public.claim_notifications(10)', 'denied')),
-- non-member
('non-member', 'read notification settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    'select * from public.shop_notification_settings', 'empty')),
('non-member', 'change notification emails',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$update public.shop_notification_settings set order_emails = array['hacker@example.com']$q$, 'empty')),
('non-member', 'read notification_outbox',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    'select * from public.notification_outbox', 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'read other users'' push tokens',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    'select * from public.device_push_tokens', 'empty',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo';
      insert into public.device_push_tokens (user_id, shop_id, platform, token)
      select '00000000-0000-4000-8000-000000000002', id, 'web', 'tok-owner' from public.shops where slug = 'kefada-demo'$q$)),
('non-member', 'register a push token for the demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$insert into public.device_push_tokens (shop_id, platform, token)
       select id, 'web', 'tok-hacker' from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('non-member', 'call claim_notifications()',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    'select * from public.claim_notifications(10)', 'denied')),
('non-member', 'add a row to notification_outbox',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
       values (gen_random_uuid(), gen_random_uuid(), 'order.created', 'email', 'x@example.com')$q$, 'denied')),
-- owner / staff
('owner', 'owner CAN read own notification settings (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select * from public.shop_notification_settings', 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('owner', 'owner CAN change own notification emails (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_notification_settings set order_emails = array['me@example.com'] returning id$q$, 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('owner', 'invalid email address is rejected',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_notification_settings set order_emails = array['not an email']$q$, 'error', 'check constraint',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('owner', 'owner CAN read own shop''s outbox (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select * from public.notification_outbox', 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo';
      select pg_temp.demo_order()$q$)),
('owner', 'owner cannot mark outbox rows as sent',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.notification_outbox set status = 'sent'$q$, 'denied',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('staff', 'staff CAN read (not change) notification settings (Step 8)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    'select * from public.shop_notification_settings', 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000003');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000003', 'staff' from public.shops where slug = 'kefada-demo'$q$)),
('staff', 'staff cannot read the owner''s push tokens',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    'select * from public.device_push_tokens', 'empty',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002'), ('00000000-0000-4000-8000-000000000003');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo';
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000003', 'staff' from public.shops where slug = 'kefada-demo';
      insert into public.device_push_tokens (user_id, shop_id, platform, token)
      select '00000000-0000-4000-8000-000000000002', id, 'web', 'tok-owner' from public.shops where slug = 'kefada-demo'$q$)),
('staff', 'staff CAN register own push token (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.device_push_tokens (shop_id, platform, token)
       select id, 'android', 'tok-staff' from public.shops where slug = 'kefada-demo' returning id$q$, 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000003');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000003', 'staff' from public.shops where slug = 'kefada-demo'$q$)),
-- the trigger itself
('database', 'new order automatically queues an email',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox o join public.orders r on r.id = o.order_id
       where o.channel = 'email' and o.status = 'pending' and o.recipient = 'trigger-test@example.com'$q$, 'rows',
    p_setup => $q$update public.shop_notification_settings set order_emails = array['trigger-test@example.com'], email_enabled = true
        where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order()$q$)),
('database', 'email turned off → no email queued',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.notification_outbox o
       where o.shop_id = (select id from public.shops where slug = 'kefada-demo') and o.channel = 'email'$q$, 'empty',
    p_setup => $q$update public.shop_notification_settings set order_emails = array['trigger-test@example.com'], email_enabled = false
        where shop_id = (select id from public.shops where slug = 'kefada-demo');
      delete from public.notification_outbox where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order()$q$)),
('server', 'server CAN claim queued notifications (control)',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from public.claim_notifications(10) c where c.status = 'sending' and c.attempts = 1$q$, 'rows',
    p_setup => $q$update public.shop_notification_settings set order_emails = array['claim-test@example.com'], email_enabled = true
        where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order()$q$)),
('server', 'place_order receipt has items but no confirm_token',
  pg_temp.sec_check('service_role', null,
    $q$select 1 from (select pg_temp.demo_order('Building Blocks Set', 2) r) x
       where jsonb_array_length(r -> 'items') = 1 and not (r ? 'confirm_token')
         and (r -> 'items' -> 0 ->> 'line_total')::numeric = 50$q$, 'rows'));

-- =====================================================================
-- I. CATALOG, SETTINGS, COSTS, MONEY (Step 6, migration 1)
-- =====================================================================
insert into sec_results (who, test, result) values
-- anon: private things
('anon', 'read product_costs',
  pg_temp.sec_check('anon', null, 'select * from public.product_costs', 'denied')),
('anon', 'read shop_private_settings',
  pg_temp.sec_check('anon', null, 'select * from public.shop_private_settings', 'denied')),
('anon', 'read money_entries',
  pg_temp.sec_check('anon', null, 'select * from public.money_entries', 'denied')),
('anon', 'add a money entry',
  pg_temp.sec_check('anon', null, $q$insert into public.money_entries (shop_id, kind, name, amount)
     select id, 'expense', 'x', 1 from public.shops limit 1$q$, 'denied')),
-- anon: public things
('anon', 'CAN read Lebanon districts (control)',
  pg_temp.sec_check('anon', null, 'select * from public.lebanon_districts', 'rows')),
('anon', 'CAN read delivery fees of an active shop (control)',
  pg_temp.sec_check('anon', null, $q$select 1 where (public.delivery_prices((select id from public.shops where slug = 'kefada-demo')) -> 'fees' ->> 'Beirut')::numeric = 3$q$, 'rows',
    p_setup => $q$insert into public.shop_delivery_fees (shop_id, governorate, fee)
      select id, 'Beirut', 3 from public.shops where slug = 'kefada-demo'
      on conflict (shop_id, governorate) do update set fee = excluded.fee$q$)),
('anon', 'see delivery fees of an INACTIVE shop',
  pg_temp.sec_check('anon', null, $q$select 1 where public.delivery_prices((select id from public.shops where slug = 'kefada-demo')) is not null$q$, 'empty',
    p_setup => $q$insert into public.shop_delivery_fees (shop_id, governorate, fee)
      select id, 'Beirut', 3 from public.shops where slug = 'kefada-demo'
      on conflict (shop_id, governorate) do update set fee = excluded.fee;
      update public.shops set is_active = false where slug = 'kefada-demo'$q$)),
('anon', 'CAN see photos of a visible product (control)',
  pg_temp.sec_check('anon', null, 'select * from public.product_photos', 'rows',
    p_setup => $q$insert into public.product_photos (shop_id, product_id, storage_path)
      select shop_id, id, shop_id || '/' || id || '/photo-1.webp' from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$)),
('anon', 'see photos of a HIDDEN product',
  -- only THAT item's photos (other shops' visible items have photos too)
  pg_temp.sec_check('anon', null, $q$select * from public.product_photos
      where product_id in (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$, 'empty',
    p_setup => $q$insert into public.product_photos (shop_id, product_id, storage_path)
      select shop_id, id, shop_id || '/' || id || '/photo-1.webp' from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo');
      update public.products set is_active = false where name = 'Building Blocks Set'$q$)),
('anon', 'see option types of a HIDDEN product',
  pg_temp.sec_check('anon', null, format('select * from public.product_option_types where product_id = %L',
      (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo'))), 'empty',
    p_setup => $q$insert into public.product_option_types (shop_id, product_id, position, name)
      select shop_id, id, 1, 'Flavor' from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')
      on conflict (product_id, position) do nothing;
      update public.products set is_active = false where name = 'Whey Protein 1kg'$q$)),
('anon', 'change shop delivery settings',
  pg_temp.sec_check('anon', null, 'update public.shops set delivery_on = false', 'denied')),
-- logged-in non-member
('non-member', 'read product costs',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.product_costs', 'empty',
    p_setup => $q$insert into public.product_costs (shop_id, product_id, wholesale_price)
      select shop_id, id, 10 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')
      on conflict (product_id) do update set wholesale_price = excluded.wholesale_price$q$)),
('non-member', 'read private settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.shop_private_settings', 'empty')),
('non-member', 'read money entries',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.money_entries', 'empty',
    p_setup => $q$insert into public.money_entries (shop_id, kind, name, amount)
      select id, 'expense', 'Rent', 100 from public.shops where slug = 'kefada-demo'$q$)),
('non-member', 'add a money entry to the demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$insert into public.money_entries (shop_id, kind, name, amount)
     select id, 'money_withdrawn', 'x', 1 from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('non-member', 'set a product cost in the demo shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$insert into public.product_costs (shop_id, product_id, wholesale_price)
     select shop_id, id, 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'denied')),
('non-member', 'change delivery fees',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'update public.shop_delivery_fees set fee = 0', 'empty',
    p_setup => $q$insert into public.shop_delivery_fees (shop_id, governorate, fee)
      select id, 'Beirut', 3 from public.shops where slug = 'kefada-demo'
      on conflict (shop_id, governorate) do update set fee = excluded.fee$q$)),
('non-member', 'change shop policy / delivery settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$update public.shops set policy_on = false, delivery_on = false$q$, 'empty')),
('non-member', 'change the invoice prefix',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', $q$update public.shop_private_settings set invoice_prefix = 'HACK'$q$, 'empty')),
-- staff / owner
('staff', 'staff can NOT read product costs (owners only, Step 9)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', 'select * from public.product_costs', 'empty',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000003');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000003', 'staff' from public.shops where slug = 'kefada-demo'$q$)),
('staff', 'staff cannot change the invoice prefix',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$update public.shop_private_settings set invoice_prefix = 'ST'$q$, 'empty',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000003');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000003', 'staff' from public.shops where slug = 'kefada-demo'$q$)),
('owner', 'owner CAN change the invoice prefix (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shop_private_settings set invoice_prefix = 'KF' returning id$q$, 'rows',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
('owner', 'invalid invoice prefix refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shop_private_settings set invoice_prefix = 'kf-1'$q$, 'error', 'check constraint',
    p_setup => $q$insert into auth.users (id) values ('00000000-0000-4000-8000-000000000002');
      insert into public.shop_members (shop_id, user_id, role)
      select id, '00000000-0000-4000-8000-000000000002', 'owner' from public.shops where slug = 'kefada-demo'$q$)),
-- product rules
('database', 'item code must be unique within a shop',
  pg_temp.sec_check(null, null, $q$update public.products set code = 'ABC-1' where name in ('Building Blocks Set', 'Cotton T-Shirt')$q$, 'error', 'duplicate key')),
('database', 'same item code allowed in another shop (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.products where code = 'abc-1'$q$, 'rows',
    p_setup => $q$update public.products set code = 'ABC-1' where name = 'Building Blocks Set';
      insert into public.shops (name, slug) values ('Code Test Shop', 'code-test-shop');
      insert into public.products (shop_id, name, price, code) select id, 'Other', 5, 'abc-1' from public.shops where slug = 'code-test-shop'$q$)),
('database', 'sale price must be lower than the price',
  pg_temp.sec_check(null, null, $q$update public.products set sale_price = price where name = 'Building Blocks Set'$q$, 'error', 'products_sale_price_check')),
('database', 'item code with spaces refused',
  pg_temp.sec_check(null, null, $q$update public.products set code = 'AB 12' where name = 'Building Blocks Set'$q$, 'error', 'check constraint')),
-- Lebanese mobile numbers
('phone', 'all valid mobile formats accepted (03/70/71/76/78/79/81)',
  pg_temp.sec_check(null, null, $q$select 1 where (select bool_and(private.normalize_lb_phone(i) = o) from (values
      ('03 123 456', '+9613123456'), ('3123456', '+9613123456'), ('+961 3 123 456', '+9613123456'),
      ('00961 3 123456', '+9613123456'), ('961-3-123456', '+9613123456'), ('+961 03 123 456', '+9613123456'),
      ('70 123 456', '+96170123456'), ('+96170123456', '+96170123456'), ('0096170123456', '+96170123456'),
      ('070 123 456', '+96170123456'), ('71-123-456', '+96171123456'), ('76123456', '+96176123456'),
      ('78 123 456', '+96178123456'), ('961 79 123 456', '+96179123456'), ('81 123 456', '+96181123456')
    ) as v(i, o))$q$, 'rows')),
('phone', 'landline 01 123 456 refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('01 123 456')$q$, 'error', 'valid Lebanese mobile')),
('phone', 'landline 04 123 456 refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('04 123 456')$q$, 'error', 'valid Lebanese mobile')),
('phone', 'landline +961 9 123 456 refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('+961 9 123 456')$q$, 'error', 'valid Lebanese mobile')),
('phone', 'unknown mobile prefix 72 refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('72 123 456')$q$, 'error', 'valid Lebanese mobile')),
('phone', 'too short (03 123 45) refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('03 123 45')$q$, 'error', 'valid Lebanese mobile')),
('phone', 'too long (70 123 4567) refused',
  pg_temp.sec_check(null, null, $q$select private.normalize_lb_phone('70 123 4567')$q$, 'error', 'valid Lebanese mobile'));

-- =====================================================================
-- J. INVOICES: statuses, stock, history, costs, reviews (Step 6, migration 2)
-- Users: …0001 = logged in, no shop · …0002 = OWNER · …0003 = STAFF
-- =====================================================================
insert into sec_results (who, test, result) values
-- status changes through the functions
('owner', 'owner CAN confirm an unconfirmed order (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select public.confirm_order(pg_temp.last_order_id())', 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('staff', 'staff CAN confirm an order (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    'select public.confirm_order(pg_temp.last_order_id())', 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('non-member', 'confirm another shop''s order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    'select public.confirm_order(pg_temp.last_order_id())', 'denied',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('non-member', 'cancel another shop''s order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.cancel_order(pg_temp.last_order_id(), 'x')$q$, 'denied',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('anon', 'call confirm_order',
  pg_temp.sec_check('anon', null, 'select public.confirm_order(pg_temp.last_order_id())', 'denied',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('owner', 'owner cannot change status directly (only via functions)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.orders set status = 'pending'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'owner cannot change totals directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'update public.orders set total = 0, subtotal = 0', 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'owner CAN edit order notes (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.orders set notes = 'Call before delivery' returning id$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'owner cannot edit order lines (cost/price) directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'update public.order_items set cost = 0', 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
-- only valid moves
('owner', 'confirm an order that is already pending',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select public.confirm_order(pg_temp.last_order_id()); select public.confirm_order(pg_temp.last_order_id())', 'error', 'Only unconfirmed',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'mark an unconfirmed order as paid',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select public.mark_paid(pg_temp.last_order_id())', 'error', 'Only pending',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'cancel a PAID order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.cancel_order(pg_temp.last_order_id(), 'Changed mind')$q$, 'error', 'can no longer be cancelled',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order(); select pg_temp.pay_last_order()$q$)),
('owner', 'cancel without a reason',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.cancel_order(pg_temp.last_order_id(), '  ')$q$, 'error', 'give a reason',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'confirm a CANCELLED order',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.cancel_order(pg_temp.last_order_id(), 'Out of stock'); select public.confirm_order(pg_temp.last_order_id())$q$, 'error', 'Only unconfirmed',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'refuse an UNCONFIRMED order (must be pending)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    'select public.mark_refused(pg_temp.last_order_id())', 'error', 'Only pending',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('database', 'guard: cancelled → pending refused even for admin',
  pg_temp.sec_check(null, null,
    $q$update public.orders set status = 'pending' where id = pg_temp.last_order_id()$q$, 'error', 'cannot go from cancelled to pending',
    p_setup => $q$select pg_temp.demo_order(); update public.orders set status = 'cancelled', cancel_reason = 'x' where id = pg_temp.last_order_id()$q$)),
('database', 'guard: paid → pending refused without edit_order',
  pg_temp.sec_check(null, null,
    $q$update public.orders set status = 'pending' where id = pg_temp.last_order_id()$q$, 'error', 'cannot go from paid to pending',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.pay_last_order()$q$)),
('database', 'guard: paid → pending allowed for future edit_order (control)',
  pg_temp.sec_check(null, null,
    $q$select set_config('app.reopen_paid_order', 'on', true);
       update public.orders set status = 'pending' where id = pg_temp.last_order_id() returning id$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.pay_last_order()$q$)),
('database', 'cancelled order needs a reason',
  pg_temp.sec_check(null, null,
    $q$update public.orders set status = 'cancelled' where id = pg_temp.last_order_id()$q$, 'error', 'orders_cancel_reason_required',
    p_setup => $q$select pg_temp.demo_order()$q$)),
-- manual invoices
('database', 'an order the shop enters (WhatsApp) CAN start as pending (control)',
  pg_temp.sec_check(null, null,
    $q$insert into public.orders (shop_id, customer_id, source, status)
       select shop_id, id, 'whatsapp', 'pending' from public.customers limit 1 returning id$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('database', 'an order the shop enters cannot start as unconfirmed',
  pg_temp.sec_check(null, null,
    $q$insert into public.orders (shop_id, customer_id, source, status)
       select shop_id, id, 'phone', 'unconfirmed' from public.customers limit 1$q$, 'error', 'must start as pending',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('database', 'website order cannot start as pending',
  pg_temp.sec_check(null, null,
    $q$insert into public.orders (shop_id, customer_id, source, status)
       select shop_id, id, 'website', 'pending' from public.customers limit 1$q$, 'error', 'must start as unconfirmed',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('database', 'order total must add up',
  pg_temp.sec_check(null, null,
    $q$update public.orders set discount = 5 where id = pg_temp.last_order_id(); set constraints all immediate$q$, 'error', 'does not add up',
    p_setup => $q$select pg_temp.demo_order()$q$)),
-- stock back on cancel / refuse
('owner', 'cancel gives stock back (product WITH options)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.cancel_order(pg_temp.last_order_id(), 'Customer changed mind');
       select 1 from public.product_variants v join public.products p on p.id = v.product_id
       where p.name = 'Cotton T-Shirt' and v.label = '4Y' and v.stock = 8$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order('Cotton T-Shirt', 2, '70123456', '4Y')$q$)),
('owner', 'cancel gives stock back (product WITHOUT options)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.cancel_order(pg_temp.last_order_id(), 'Duplicate order');
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 4$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order('Building Blocks Set', 3)$q$)),
('owner', 'refused gives stock back (product WITH options)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.mark_refused(pg_temp.last_order_id());
       select 1 from public.product_variants v join public.products p on p.id = v.product_id
       where p.name = 'Whey Protein 1kg' and v.label = 'Vanilla' and v.stock = 3$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order('Whey Protein 1kg', 2, '70123456', 'Vanilla')$q$)),
('owner', 'refused gives stock back (product WITHOUT options)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.mark_refused(pg_temp.last_order_id());
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 4$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order('Building Blocks Set', 2)$q$)),
('owner', 'paid order does NOT give stock back',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.mark_paid(pg_temp.last_order_id());
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order('Building Blocks Set', 2)$q$)),
-- history, outcomes, numbers, email status
('owner', 'history: placed + confirmed + cancelled (with reason)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.cancel_order(pg_temp.last_order_id(), 'Customer unreachable');
       select 1 from (select string_agg(text, ' | ' order by at, text) h from public.order_history
                      where order_id = pg_temp.last_order_id()) x
       where h like '%Order placed%' and h like '%Order confirmed%' and h like '%Cancelled: Customer unreachable%'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('non-member', 'read order history',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001', 'select * from public.order_history', 'empty',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('anon', 'read order history',
  pg_temp.sec_check('anon', null, 'select * from public.order_history', 'denied')),
('owner', 'paid → delivered outcome counted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.mark_paid(pg_temp.last_order_id());
       select 1 from public.get_phone_risk('70123456') where delivered = 1 and refused = 0$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'refused → refused outcome counted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.confirm_order(pg_temp.last_order_id());
       select public.mark_refused(pg_temp.last_order_id());
       select 1 from public.get_phone_risk('70123456') where delivered = 0 and refused = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('database', 'order gets a display number like ABC-0001',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and display_number ~ '^[A-Z0-9]{1,6}-[0-9]{4,}$'$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('database', 'new order email status = pending',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.orders where id = pg_temp.last_order_id() and email_status = 'pending'$q$, 'rows',
    p_setup => $q$update public.shop_notification_settings set order_emails = array['shop@example.com'], email_enabled = true
        where shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order()$q$)),
-- costs on order lines
('database', 'line copies the product cost when created',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.order_items where order_id = pg_temp.last_order_id() and cost = 10$q$, 'rows',
    p_setup => $q$insert into public.product_costs (shop_id, product_id, wholesale_price)
        select shop_id, id, 10 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')
        on conflict (product_id) do update set wholesale_price = excluded.wholesale_price;
      select pg_temp.demo_order()$q$)),
('database', 'missing cost is filled the first time a cost is added',
  pg_temp.sec_check(null, null,
    $q$insert into public.product_costs (shop_id, product_id, wholesale_price)
         select shop_id, id, 12 from public.products where name = 'Kids Hoodie' and shop_id = (select id from public.shops where slug = 'kefada-demo');
       select 1 from public.order_items where order_id = pg_temp.last_order_id() and cost = 12$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order('Kids Hoodie', 1, p_variant => 'Navy / S');
      select 1 where exists (select 1 from public.order_items where order_id = pg_temp.last_order_id() and cost is null)$q$)),
('database', 'line cost stays locked when the cost changes later',
  pg_temp.sec_check(null, null,
    $q$update public.product_costs set wholesale_price = 15
        where product_id = (select id from public.products where name = 'Kids Hoodie' and shop_id = (select id from public.shops where slug = 'kefada-demo'));
       select 1 from public.order_items where order_id = pg_temp.last_order_id() and cost = 12$q$, 'rows',
    p_setup => $q$insert into public.product_costs (shop_id, product_id, wholesale_price)
        select shop_id, id, 12 from public.products where name = 'Kids Hoodie' and shop_id = (select id from public.shops where slug = 'kefada-demo');
      select pg_temp.demo_order('Kids Hoodie', 1, p_variant => 'Navy / S')$q$)),
-- review tokens (server-only)
('anon', 'read review tokens',
  pg_temp.sec_check('anon', null, 'select * from public.order_review_tokens', 'denied')),
('owner', 'even the owner cannot read review tokens',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', 'select * from public.order_review_tokens', 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('database', 'paid order gets a review token',
  pg_temp.sec_check(null, null, 'select 1 where pg_temp.review_token() is not null', 'rows',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.pay_last_order()$q$));

-- =====================================================================
-- K. BACK-OFFICE HOME NUMBERS (Step 7): shop_dashboard_summary
-- =====================================================================
insert into sec_results (who, test, result) values
('owner', 'owner CAN get their shop''s numbers (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format('select 1 from public.shop_dashboard_summary(%L) where unconfirmed_count = 1',
           (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order()$q$)),
('owner', 'numbers are right (unconfirmed, pending + total, month orders + sales without delivery)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select 1 from public.shop_dashboard_summary(%L)
       where unconfirmed_count = 1 and pending_count = 1 and pending_total = 28
         and month_orders = 1 and month_sales = 25$q$,
           (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order();
      update public.orders set status = 'pending' where id = pg_temp.last_order_id();
      select pg_temp.demo_order('Whey Protein 1kg', 1, p_variant => 'Chocolate')$q$)),
('staff', 'staff CAN get their shop''s numbers (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format('select * from public.shop_dashboard_summary(%L)', (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('non-member', 'get ANOTHER shop''s numbers',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    format('select * from public.shop_dashboard_summary(%L)', (select id from public.shops where slug = 'kefada-demo')), 'denied',
    p_setup => $q$select pg_temp.demo_order()$q$)),
('anon', 'get a shop''s numbers',
  pg_temp.sec_check('anon', null,
    format('select * from public.shop_dashboard_summary(%L)', (select id from public.shops where slug = 'kefada-demo')), 'denied')),
('database', 'shop address "forgot-password" is reserved',
  pg_temp.sec_check(null, null,
    $q$insert into public.shops (name, slug) values ('X', 'forgot-password')$q$, 'error', 'shops_slug_not_reserved_step7')),
('database', 'every system address is reserved for shops',
  pg_temp.sec_check(null, null,
    $q$select w from unnest(pg_temp.unblocked_slugs(array[
       'dashboard', 'login', 'logout', 'forgot-password', 'reset-password', 'auth', 'api', 'health',
       'admin', 'settings', 'signup', 'www', 'app', 'help', 'terms', 'privacy'])) as w$q$, 'empty')),
('owner', 'month sales = subtotal − discount (no delivery, no extra fees)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select 1 from public.shop_dashboard_summary(%L) where month_orders = 1 and month_sales = 20$q$,
           (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order();
      update public.orders
         set status = 'pending', discount = 5,
             extra_fees = '[{"label": "Exchange fee", "amount": 2}]'::jsonb,
             total = subtotal - 5 + delivery_fee + 2
       where id = pg_temp.last_order_id()$q$)),
('owner', '"this month" starts at midnight BEIRUT time (order 30 min after counts)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select 1 from public.shop_dashboard_summary(%L) where month_orders = 1$q$,
           (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order();
      update public.orders set status = 'pending', created_at = pg_temp.beirut_month_start() + interval '30 minutes'
       where id = pg_temp.last_order_id()$q$)),
('owner', '"this month": order 30 min before Beirut midnight is last month',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format($q$select 1 from public.shop_dashboard_summary(%L) where month_orders = 0 and pending_count = 1$q$,
           (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order();
      update public.orders set status = 'pending', created_at = pg_temp.beirut_month_start() - interval '30 minutes'
       where id = pg_temp.last_order_id()$q$));

-- =====================================================================
-- L. SETTINGS PAGE (Step 8): who can change what, validation, lists,
--    storage, and place_order's closed / minimum / max-pieces rules
--   ...0002 = owner of the demo shop      ...0003 = staff of the demo shop
--   ...0004 = owner of ANOTHER shop        ...0001 = member of no shop
-- =====================================================================
insert into sec_results (who, test, result) values
-- ---- shops: direct changes ----
('owner', 'owner CAN change the shop name (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set name = 'New name' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the shop name',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set name = 'Hacked' where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff close the shop (accepting_orders)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set accepting_orders = false where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'owner of another shop changes this shop''s settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$update public.shops set name = 'Hacked', max_pieces = 50 where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('anon', 'change shop settings',
  pg_temp.sec_check('anon', null, $q$update public.shops set accepting_orders = false$q$, 'denied')),
('owner', 'owner changes the shop address (slug)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set slug = 'my-new-address' where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner un-suspends / suspends the shop (is_active)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set is_active = true where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner lists the shop in the mall (is_listed)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set is_listed = true where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner changes the mall category / old logo_url',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set category_id = null, logo_url = 'https://evil.example/x.png' where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),

-- ---- shops: validation (as the owner) ----
('validation', 'WhatsApp: landline refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whatsapp_number = '+9611123456' where slug = 'kefada-demo'$q$, 'error', 'shops_whatsapp_mobile',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'WhatsApp: too short refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whatsapp_number = '+96170123' where slug = 'kefada-demo'$q$, 'error', 'shops_whatsapp_mobile',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'WhatsApp: mobile accepted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set whatsapp_number = '+9613123456' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'Instagram with @ or a link refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set instagram = 'https://instagram.com/x' where slug = 'kefada-demo'$q$, 'error', 'shops_instagram_username',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'Facebook must be a full facebook.com link',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set facebook = 'kefada.page' where slug = 'kefada-demo'$q$, 'error', 'shops_facebook_link',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'tagline over 80 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set tagline = repeat('a', 81) where slug = 'kefada-demo'$q$, 'error', 'shops_tagline_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'hero text over 300 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set hero_text = repeat('a', 301) where slug = 'kefada-demo'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'link-preview description over 160 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set description = repeat('a', 161) where slug = 'kefada-demo'$q$, 'error', 'shops_description_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'delivery note over 160 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set delivery_note = repeat('a', 161) where slug = 'kefada-demo'$q$, 'error', 'shops_delivery_note_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'pickup note over 160 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set pickup_note = repeat('a', 161) where slug = 'kefada-demo'$q$, 'error', 'shops_pickup_note_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'policy over 1000 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set policy_text = repeat('a', 1001) where slug = 'kefada-demo'$q$, 'error', 'shops_policy_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'policy ON with no text refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set policy_on = true, policy_text = null where slug = 'kefada-demo'$q$, 'error', 'shops_policy_needs_text',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'closed message over 200 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set closed_message = repeat('a', 201) where slug = 'kefada-demo'$q$, 'error', 'shops_closed_message_len',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'minimum order of $0 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set min_order_amount = 0 where slug = 'kefada-demo'$q$, 'error', 'shops_min_order_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'max pieces 51 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set max_pieces = 51 where slug = 'kefada-demo'$q$, 'error', 'shops_max_pieces_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'max pieces 0 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set max_pieces = 0 where slug = 'kefada-demo'$q$, 'error', 'shops_max_pieces_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', '"Only N left" over 99 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set low_stock_at = 100 where slug = 'kefada-demo'$q$, 'error', 'shops_low_stock_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'delivery AND pickup both off refused (direct update)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set delivery_on = false, pickup_on = false where slug = 'kefada-demo'$q$, 'error', 'shops_delivery_or_pickup',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'logo pointing into ANOTHER shop''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set logo_path = '11111111-1111-4111-8111-111111111111/logo-abc.webp' where slug = 'kefada-demo'$q$,
    'error', 'shops_logo_path_own_folder',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'logo in the shop''s own folder accepted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set logo_path = id::text || '/logo-abc123.webp' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),

-- ---- save_delivery_settings ----
('validation', 'save delivery: both delivery and pickup off refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.delivery_call('false', 'fixed', '3', '{}', 'false', 'null', 'false'), 'error', 'needs delivery or pickup',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'save delivery: per governorate with no fee at all refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.delivery_call('true', 'governorate', '0', '{}', 'false', 'null', 'false'), 'error', 'at least one governorate',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'save delivery: fee over 1000 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.delivery_call('true', 'governorate', '0', '{"Beirut": 1001}', 'false', 'null', 'false'), 'error', 'between 0 and 1000',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'save delivery: free delivery with no amount refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.delivery_call('true', 'fixed', '3', '{}', 'true', 'null', 'false'), 'error', 'amount for free delivery',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'save delivery: owner saves pickup + fees (all saved together)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.delivery_call('true', 'governorate', '0', '{"Beirut": 2, "North": 6}', 'false', 'null', 'true')
    || $q$; select 1 from public.shops s
         where s.slug = 'kefada-demo' and s.pickup_on and s.pickup_note = 'Hamra, 10am-6pm'
           and (select count(*) from public.delivery_price_fees f join public.delivery_price_lists l on l.id = f.list_id where l.shop_id = s.id and l.company_id is null) = 2
           and (select f.fee from public.delivery_price_fees f join public.delivery_price_lists l on l.id = f.list_id where l.shop_id = s.id and l.company_id is null and f.governorate = 'Beirut') = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'save delivery settings as staff',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.delivery_call('true', 'fixed', '0', '{}', 'false', 'null', 'true'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'save ANOTHER shop''s delivery settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.delivery_call('true', 'fixed', '0', '{}', 'false', 'null', 'true'), 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', 'staff change a delivery fee directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_delivery_fees set fee = 0$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),

-- ---- private settings: prefix, deposits, templates ----
('validation', 'invoice prefix "k" (lowercase, 1 char) refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set invoice_prefix = 'k'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'invoice prefix "ABCDEF" (6 chars) refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set invoice_prefix = 'ABCDEF'$q$, 'error', 'shop_private_settings_prefix_2_5',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'invoice prefix "K-F" refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set invoice_prefix = 'K-F'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'invoice prefix "AB1" accepted (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set invoice_prefix = 'AB1'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the invoice prefix',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_private_settings set invoice_prefix = 'XX'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff turn deposits on / edit WhatsApp templates',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_private_settings set deposit_on = true, deposit_type = 'delivery_fee', wa_confirm_template = 'x'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff CAN read private settings (read-only page)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select deposit_on, wa_confirm_template from public.shop_private_settings$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'read ANOTHER shop''s private settings (deposits, templates)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select * from public.shop_private_settings
       where shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('other owner', 'change ANOTHER shop''s deposit settings',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$update public.shop_private_settings set deposit_on = true, deposit_type = 'delivery_fee'
       where shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('validation', 'deposit ON (fixed) with no amount refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set deposit_on = true, deposit_type = 'fixed', deposit_amount = null$q$,
    'error', 'shop_private_settings_deposit_amount',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'deposit ON "same as delivery fee" (no amount needed) accepted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set deposit_on = true, deposit_type = 'delivery_fee', deposit_amount = null,
       deposit_instructions = 'Send via Whish to 70 123 456'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'deposit instructions over 300 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set deposit_instructions = repeat('a', 301)$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'WhatsApp template over 1000 characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_private_settings set wa_review_template = repeat('a', 1001)$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),

-- ---- notification emails ----
('validation', 'order emails: 4 addresses refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_notification_settings set order_emails = array['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']$q$,
    'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'order emails: same address twice refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_notification_settings set order_emails = array['a@x.com', 'A@X.com']$q$,
    'error', 'shop_notification_settings_max_3_unique',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'order emails: invalid address refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_notification_settings set order_emails = array['not-an-email']$q$,
    'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the order emails',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_notification_settings set order_emails = array['staff@x.com']$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'read ANOTHER shop''s order emails',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select * from public.shop_notification_settings
       where shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),

-- ---- catalog lists (collections + categories) ----
('anon', 'CAN read collections/categories of an active shop (shop filters)',
  pg_temp.sec_check('anon', null,
    $q$select * from public.shop_catalog_labels where name = 'Boys'$q$, 'rows')),
('anon', 'add a collection',
  pg_temp.sec_check('anon', null,
    $q$insert into public.shop_catalog_labels (shop_id, kind, name)
       select id, 'collection', 'x' from public.shops where slug = 'kefada-demo'$q$, 'denied')),
('staff', 'staff add a category',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.shop_catalog_labels (shop_id, kind, name)
       select id, 'category', 'Babies' from public.shops where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN add a category (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.shop_catalog_labels (shop_id, kind, name)
       select id, 'category', 'Babies' from public.shops where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'list name twice ("boys" vs "Boys") refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.shop_catalog_labels (shop_id, kind, name)
       select id, 'category', 'boys' from public.shops where slug = 'kefada-demo'$q$, 'error', 'shop_catalog_labels_name_key',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'rename directly (skipping the products) refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_catalog_labels set name = 'Big Boys' where name = 'Boys'$q$, 'error', 'rename_catalog_label',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delete directly (skipping the products) refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$delete from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'error', 'delete_catalog_label',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'rename a category also renames it on its 2 products',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select id from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'Big Boys');
       select 1 from public.products where 'Big Boys' = any(categories) and not ('Boys' = any(categories))
       having count(*) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'rename a collection also renames it on its product',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select id from public.shop_catalog_labels where name = 'Toys' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'Games');
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and collection = 'Games'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'rename to a name already in the list refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select id from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'girls')$q$,
    'error', 'already in the list',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'rename a category also renames the links to it in Page sections',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id
                                            where s.slug = 'kefada-demo' and l.name = 'Boys'), 'Big Boys');
       select 1 from public.shops where slug = 'kefada-demo'
          and sections::text like '%"category": "Big Boys"%' and sections::text not like '%"category": "Boys"%'$q$, 'rows',
    p_setup => $q$update public.shops set sections = '[{"id": "t-1", "type": "category_tiles", "visible": true, "content": {"tiles": [{"label": {"en": "B"}, "target": {"to": "category", "category": "Boys"}}, {"label": {"en": "G"}, "target": {"to": "category", "category": "Gifts"}}]}}, {"id": "r-1", "type": "product_row", "visible": true, "content": {"source": "collection", "collection": "Summer 2026"}}, {"id": "h-1", "type": "hero", "visible": true, "content": {"target": {"to": "collection", "collection": "Summer 2026"}}}]'::jsonb where slug = 'kefada-demo';
      select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'rename a collection also renames item-row and link collections',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id
                                            where s.slug = 'kefada-demo' and l.name = 'Summer 2026'), 'Summer 26');
       select 1 from public.shops where slug = 'kefada-demo'
          and sections::text like '%"collection": "Summer 26"%' and sections::text not like '%"collection": "Summer 2026"%'$q$, 'rows',
    p_setup => $q$update public.shops set sections = '[{"id": "t-1", "type": "category_tiles", "visible": true, "content": {"tiles": [{"label": {"en": "B"}, "target": {"to": "category", "category": "Boys"}}, {"label": {"en": "G"}, "target": {"to": "category", "category": "Gifts"}}]}}, {"id": "r-1", "type": "product_row", "visible": true, "content": {"source": "collection", "collection": "Summer 2026"}}, {"id": "h-1", "type": "hero", "visible": true, "content": {"target": {"to": "collection", "collection": "Summer 2026"}}}]'::jsonb where slug = 'kefada-demo';
      select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'delete a category turns links to it into "no link"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.delete_catalog_label((select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id
                                            where s.slug = 'kefada-demo' and l.name = 'Gifts'));
       select 1 from public.shops where slug = 'kefada-demo' and sections::text not like '%"Gifts"%'$q$, 'rows',
    p_setup => $q$update public.shops set sections = '[{"id": "t-1", "type": "category_tiles", "visible": true, "content": {"tiles": [{"label": {"en": "B"}, "target": {"to": "category", "category": "Boys"}}, {"label": {"en": "G"}, "target": {"to": "category", "category": "Gifts"}}]}}, {"id": "r-1", "type": "product_row", "visible": true, "content": {"source": "collection", "collection": "Summer 2026"}}, {"id": "h-1", "type": "hero", "visible": true, "content": {"target": {"to": "collection", "collection": "Summer 2026"}}}]'::jsonb where slug = 'kefada-demo';
      select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff rewrite section links directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select private.relabel_shop_links((select id from public.shops where slug = 'kefada-demo'), 'category', 'Boys', 'Hacked')$q$, 'error', 'Not allowed',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'rewrite ANOTHER shop''s section links',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select private.relabel_shop_links((select id from public.shops where slug = 'kefada-demo'), 'category', 'Boys', 'Hacked')$q$, 'error', 'Not allowed')),
('anon', 'rewrite section links',
  pg_temp.sec_check('anon', null,
    $q$select private.relabel_shop_links((select id from public.shops where slug = 'kefada-demo'), 'category', 'Boys', 'Hacked')$q$, 'error', 'permission denied')),
('owner', 'delete a category removes it from its products (products stay)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.delete_catalog_label((select id from public.shop_catalog_labels where name = 'Girls' and shop_id = (select id from public.shops where slug = 'kefada-demo')));
       select 1 from public.products p
        where p.name in ('Cotton T-Shirt', 'Kids Hoodie') and p.categories = array['Boys']
       having count(*) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'usage count: "Boys" is used by 2 products',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from public.catalog_label_usage((select id from public.shops where slug = 'kefada-demo')) u
       join public.shop_catalog_labels l on l.id = u.label_id where l.name = 'Boys' and u.products = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff rename a category',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.rename_catalog_label((select id from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'X')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff delete a category',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.delete_catalog_label((select id from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')))$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'rename ANOTHER shop''s category',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.rename_catalog_label((select id from public.shop_catalog_labels where name = 'Boys' and shop_id = (select id from public.shops where slug = 'kefada-demo')), 'X')$q$, 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('non-member', 'usage counts of a shop I''m not in',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select * from public.catalog_label_usage((select id from public.shops where slug = 'kefada-demo'))$q$, 'denied')),

-- ---- favourite option types (presets) ----
('anon', 'read option presets',
  pg_temp.sec_check('anon', null, $q$select * from public.shop_option_presets$q$, 'denied')),
('non-member', 'read option presets of a shop I''m not in',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select * from public.shop_option_presets$q$, 'empty')),
('staff', 'staff CAN read option presets (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from public.shop_option_presets where name = 'Size'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff add an option preset',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.shop_option_presets (shop_id, name, "values")
       select id, 'Weight', array['250 g', '1 kg'] from public.shops where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN add an option preset (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.shop_option_presets (shop_id, name, "values")
       select id, 'Weight', array['250 g', '1 kg'] from public.shops where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'option preset with the same value twice refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_option_presets set "values" = array['S', 's'] where name = 'Size'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'option preset with no values refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_option_presets set "values" = '{}' where name = 'Size'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'save the whole option-type list (new order, renamed)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_option_presets((select id from public.shops where slug = 'kefada-demo'),
         '[{"name": "Flavour", "values": ["Vanilla", "Chocolate"]}, {"name": "Size", "values": ["S", "M"]}]');
       select 1 from public.shop_option_presets
        where (name = 'Flavour' and position = 1 and "values" = array['Vanilla', 'Chocolate'])
           or (name = 'Size' and position = 2)
       having count(*) = 2 and (select count(*) from public.shop_option_presets) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff save the option-type list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_option_presets((select id from public.shops where slug = 'kefada-demo'), '[]')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'option-type list with a duplicate value refused (nothing saved)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.save_option_presets((select id from public.shops where slug = 'kefada-demo'),
         '[{"name": "Size", "values": ["S", "S"]}]')$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('other owner', 'change ANOTHER shop''s option presets',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$update public.shop_option_presets set "values" = array['X']$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),

-- ---- storage bucket "shop-assets" ----
('config', 'bucket shop-assets: public read, 300 KB, JPG/PNG/WebP only',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'shop-assets' and public and file_size_limit = 307200
       and allowed_mime_types @> array['image/jpeg', 'image/png', 'image/webp']
       and cardinality(allowed_mime_types) = 3$q$, 'rows')),
('owner', 'owner CAN upload a logo to their shop''s folder (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.asset_insert('logo-abc123.webp'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff upload a logo',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.asset_insert('logo-abc123.webp'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'upload into ANOTHER shop''s folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.asset_insert('logo-abc123.webp'), 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('anon', 'upload a shop asset',
  pg_temp.sec_check('anon', null, pg_temp.asset_insert('logo-abc123.webp'), 'denied')),
('owner', 'owner uploads a file with a bad name (.exe)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.asset_insert('logo-abc.exe'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner uploads into a sub-folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.asset_insert('x/logo-abc.webp'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner uploads outside any shop folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into storage.objects (bucket_id, name) values ('shop-assets', 'logo-abc.webp')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff replace (update) the shop''s logo file',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update storage.objects set metadata = '{"hacked": true}' where bucket_id = 'shop-assets'$q$, 'empty',
    p_setup => pg_temp.asset_insert('logo-abc123.webp') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff delete the shop''s logo file',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$delete from storage.objects where bucket_id = 'shop-assets'$q$, 'empty',
    p_setup => pg_temp.asset_insert('logo-abc123.webp') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
         select set_config('storage.allow_delete_query', 'true', true)$q$)),
('other owner', 'delete ANOTHER shop''s logo file',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$delete from storage.objects where bucket_id = 'shop-assets'$q$, 'empty',
    p_setup => pg_temp.asset_insert('logo-abc123.webp') ||
      $q$; select pg_temp.add_other_shop_owner();
         select set_config('storage.allow_delete_query', 'true', true)$q$)),
('owner', 'owner CAN delete their own logo file (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$delete from storage.objects where bucket_id = 'shop-assets'$q$, 'rows',
    p_setup => pg_temp.asset_insert('logo-abc123.webp') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
         select set_config('storage.allow_delete_query', 'true', true)$q$)),
('anon', 'list shop asset files',
  pg_temp.sec_check('anon', null, $q$select * from storage.objects where bucket_id = 'shop-assets'$q$, 'empty',
    p_setup => pg_temp.asset_insert('logo-abc123.webp'))),

-- ---- place_order: closed shop, minimum order, max pieces ----
('place_order', 'closed shop refused with the owner''s message',
  pg_temp.sec_check(null, null, 'select pg_temp.demo_order()', 'error', 'On holiday until Monday',
    p_setup => $q$update public.shops set accepting_orders = false, closed_message = 'On holiday until Monday'
                  where slug = 'kefada-demo'$q$)),
('place_order', 'closed shop with no message: a default message',
  pg_temp.sec_check(null, null, 'select pg_temp.demo_order()', 'error', 'is not taking orders right now',
    p_setup => $q$update public.shops set accepting_orders = false where slug = 'kefada-demo'$q$)),
('place_order', 'below the minimum order refused ("Minimum order is $30")',
  pg_temp.sec_check(null, null, 'select pg_temp.demo_order()', 'error', 'Minimum order is $30.',
    p_setup => $q$update public.shops set min_order_amount = 30 where slug = 'kefada-demo'$q$)),
('place_order', 'minimum with cents shown as $25.50',
  pg_temp.sec_check(null, null, 'select pg_temp.demo_order()', 'error', 'Minimum order is $25.50.',
    p_setup => $q$update public.shops set min_order_amount = 25.50 where slug = 'kefada-demo'$q$)),
('place_order', 'exactly the minimum accepted (subtotal, delivery not counted)',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.demo_order() ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.shops set min_order_amount = 25 where slug = 'kefada-demo'$q$)),
('place_order', 'over the shop''s own max pieces (3) refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.demo_order('Whey Protein 1kg', 4, p_variant => 'Chocolate')$q$,
    'error', 'at most 3 pieces',
    p_setup => $q$update public.shops set max_pieces = 3 where slug = 'kefada-demo'$q$)),
('place_order', 'default max 20: 22 pieces refused',
  pg_temp.sec_check(null, null, 'select pg_temp.order_22_pieces()', 'error', 'at most 20 pieces')),
('place_order', 'shop''s own max (30) used: 22 pieces accepted',
  pg_temp.sec_check(null, null, $q$select 1 where (pg_temp.order_22_pieces() ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.shops set max_pieces = 30 where slug = 'kefada-demo'$q$));

-- =====================================================================
-- M. INVENTORY (Step 9): products, costs, options, photos, stock
--   ...0002 = owner   ...0003 = staff   ...0004 = owner of ANOTHER shop
-- =====================================================================
insert into sec_results (who, test, result) values
-- ---- who can do what ----
('staff', 'staff CAN add an item (save_product)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "stock": 3}')
    || $q$; select 1 from public.products where name = 'Test item' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 3$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff CAN edit an item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set name = 'Blocks 2' where name = 'Building Blocks Set'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff delete an item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$delete from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN delete an item; its order lines keep their copy',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$delete from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo');
       select 1 from public.order_items
        where name = 'Building Blocks Set' and product_id is null and unit_price = 25 and quantity = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      select pg_temp.demo_order()$q$)),
('staff', 'staff read the cost column of order lines',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select cost from public.order_items$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'staff CAN read order lines without the cost (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select id, name, quantity, unit_price from public.order_items$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('owner', 'owner CAN read product costs (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select * from public.product_costs$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change a cost directly',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_costs set wholesale_price = 0$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff save an item WITH a wholesale price',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "cost": 4}'), 'error', 'Only the shop owner',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN save an item with a wholesale price',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "cost": 4}')
    || $q$; select 1 from public.product_costs c join public.products p on p.id = c.product_id
          where p.name = 'Test item' and c.wholesale_price = 4$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('other owner', 'add an item to ANOTHER shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.save_call('null', '{"name": "Hacked", "price": 1}'), 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('other owner', 'edit ANOTHER shop''s item through my own shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format($q$select public.save_product((select id from public.shops where slug = 'other-test-shop'), %L,
             '{"name": "Hacked", "price": 1}')$q$, (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'error', 'Item not found',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('other owner', 'change ANOTHER shop''s stock (quick stock)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format('select public.change_stock(%L, null, 5, null)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'denied', p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('anon', 'save an item',
  pg_temp.sec_check('anon', null, pg_temp.save_call('null', '{"name": "x", "price": 1}'), 'denied')),
('anon', 'change stock',
  pg_temp.sec_check('anon', null,
    format('select public.change_stock(%L, null, 5, null)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'denied')),

-- ---- item rules ----
('validation', 'sale price must be lower than the price',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "sale_price": 10}'), 'error', 'products_sale_price_check',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'same item code twice in one shop refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "code": "ts-1001"}'), 'error', 'products_shop_code_key',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'the same code in ANOTHER shop is fine (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.save_product((select id from public.shops where slug = 'other-test-shop'), null,
         '{"name": "Their tee", "price": 10, "code": "TS-1001"}');
       select 1 from public.products where name = 'Their tee' and shop_id = (select id from public.shops where slug = 'other-test-shop')$q$, 'rows',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('validation', 'a 3rd option type refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "types": [
       {"name": "A", "values": [{"key": "a", "value": "1"}]}, {"name": "B", "values": [{"key": "b", "value": "1"}]},
       {"name": "C", "values": [{"key": "c", "value": "1"}]}], "variants": []}'), 'error', 'at most 2 option types',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'negative stock refused (save)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "stock": -1}'), 'error', 'negative',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'negative stock refused (quick stock below 0)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format('select public.change_stock(%L, %L, -1, null)',
      (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
      (select v.id from public.product_variants v join public.products p on p.id = v.product_id
       where p.name = 'Cotton T-Shirt' and v.label = '6Y')), 'error', 'below 0',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'negative stock refused (direct update)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set stock = -1 where name = 'Building Blocks Set'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'save an item with 2 option types (2 × 2 grid, own price)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', pg_temp.socks_json())
    || $q$; select 1 from public.product_variants v join public.products p on p.id = v.product_id
          where p.name = 'Socks'
          having count(*) = 4 and count(*) filter (where v.stock is null) = 1
             and count(*) filter (where v.price_override = 7) = 1
             and count(*) filter (where v.label = 'Red / S' and v.stock = 1) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'a missing combination refused (nothing saved)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', replace(pg_temp.socks_json(), ', {"v1": "b", "v2": "m", "stock": 0, "price": 7}', '')),
    'error', 'Every option combination',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'edit keeps option ids: renaming a flavor keeps its stock',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call(pg_temp.quoted_product('Whey Protein 1kg'), pg_temp.whey_json('Dark Chocolate'))
    || $q$; select 1 from public.product_variants v join public.products p on p.id = v.product_id
          where p.name = 'Whey Protein 1kg' and v.label = 'Dark Chocolate' and v.stock = 10$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'untouched stock box keeps an order placed meanwhile (base 4, now 3)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call(pg_temp.quoted_product('Building Blocks Set'),
      '{"name": "Building Blocks Set", "price": 25, "stock": 4, "stock_base": 4}')
    || $q$; select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 3$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'changed stock box that also changed meanwhile is refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call(pg_temp.quoted_product('Building Blocks Set'),
      '{"name": "Building Blocks Set", "price": 25, "stock": 10, "stock_base": 4}'), 'error', 'Stock changed while you were editing',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('staff', 'new category typed on the item page is added to the list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Test item", "price": 10, "categories": ["Babies"], "collection": "Spring"}')
    || $q$; select 1 from public.shop_catalog_labels where name in ('Babies', 'Spring') having count(*) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),

-- ---- photos ----
('validation', 'an 11th photo refused (plan limit 10)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.photo_row('photo-11'), 'error', 'at most 10 photos',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      insert into public.product_photos (shop_id, product_id, storage_path, position)
      select p.shop_id, p.id, p.shop_id || '/' || p.id || '/photo-' || g || '.webp', g
      from public.products p, generate_series(1, 10) g where p.name = 'Building Blocks Set'$q$)),
('staff', 'staff CAN add a photo row (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.photo_row('photo-1'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'a photo path outside the item''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.product_photos (shop_id, product_id, storage_path)
       select shop_id, id, '11111111-1111-4111-8111-111111111111/' || id || '/photo-1.webp'
       from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'error', 'product_photos_own_folder',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('config', 'bucket product-photos: public read, 300 KB, JPG/PNG/WebP only',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'product-photos' and public and file_size_limit = 307200
       and allowed_mime_types @> array['image/jpeg', 'image/png', 'image/webp'] and cardinality(allowed_mime_types) = 3$q$, 'rows')),
('staff', 'staff CAN upload a photo file into the item''s folder (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.photo_file('Building Blocks Set', 'abc123.webp'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'upload into ANOTHER shop''s item folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.photo_file('Building Blocks Set', 'abc123.webp'), 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('staff', 'upload into a folder of an item that doesn''t exist',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$insert into storage.objects (bucket_id, name) values ('product-photos', %L)$q$,
      (select id from public.shops where slug = 'kefada-demo') || '/11111111-1111-4111-8111-111111111111/abc.webp'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'upload a product photo',
  pg_temp.sec_check('anon', null, pg_temp.photo_file('Building Blocks Set', 'abc123.webp'), 'denied')),
('other owner', 'delete ANOTHER shop''s product photo file',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$delete from storage.objects where bucket_id = 'product-photos'$q$, 'empty',
    p_setup => pg_temp.photo_file('Building Blocks Set', 'abc123.webp') ||
      $q$; select pg_temp.add_other_shop_owner(); select set_config('storage.allow_delete_query', 'true', true)$q$)),
('staff', 'staff CAN delete their shop''s photo file (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$delete from storage.objects where bucket_id = 'product-photos'$q$, 'rows',
    p_setup => pg_temp.photo_file('Building Blocks Set', 'abc123.webp') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
         select set_config('storage.allow_delete_query', 'true', true)$q$)),
('other owner', 'link ANOTHER shop''s option values to photos',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format($q$select public.set_value_photos(%L, '{}')$q$, (select id from public.products where name = 'Kids Hoodie' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'denied', p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),

-- ---- plan limits (platform only) ----
('owner', 'CAN read the plan limits (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select * from public.plan_limits where plan = 'free'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner raises the photo limit',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.plan_limits set max_product_photos = 50$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner adds a plan',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.plan_limits (plan, max_product_photos) values ('pro', 50)$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner changes their own shop''s plan',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set plan = 'pro' where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('anon', 'read the plan limits',
  pg_temp.sec_check('anon', null, $q$select * from public.plan_limits$q$, 'denied')),

-- ---- stock history ----
('staff', 'quick stock is written to the history (who, +2, quick_stock)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format('select public.change_stock(%L, null, 2, null)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')))
    || $q$; select 1 from public.stock_changes
          where reason = 'quick_stock' and stock_from = 4 and stock_to = 6 and change = 2
            and user_id = '00000000-0000-4000-8000-000000000003'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'quick stock on a not-tracked value needs "start counting"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format('select public.change_stock(%L, null, 1, null)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'error', 'not tracked',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      update public.products set stock = null where name = 'Building Blocks Set'$q$)),
('staff', '"start counting" sets a not-tracked value to 0',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format('select public.change_stock(%L, null, null, 0)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')))
    || $q$; select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and stock = 0$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      update public.products set stock = null where name = 'Building Blocks Set'$q$)),
('owner', 'an order writes "order placed" with its order number',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from public.stock_changes
        where reason = 'order_placed' and order_id = pg_temp.last_order_id() and change = -1 and user_id is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('owner', 'a cancelled order writes "order cancelled" (+1)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select 1 from public.stock_changes where reason = 'order_cancelled' and change = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order();
      update public.orders set status = 'cancelled', cancel_reason = 'Test' where id = pg_temp.last_order_id()$q$)),
('owner', 'an edit writes "edit"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.save_call(pg_temp.quoted_product('Building Blocks Set'), '{"name": "Building Blocks Set", "price": 25, "stock": 9}')
    || $q$; select 1 from public.stock_changes where reason = 'edit' and stock_from = 4 and stock_to = 9$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'write to the stock history',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$insert into public.stock_changes (shop_id, product_id, reason)
       select shop_id, id, 'edit' from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'edit or delete the stock history',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$delete from public.stock_changes$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order()$q$)),
('other owner', 'read ANOTHER shop''s stock history',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select * from public.stock_changes$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('anon', 'read the stock history',
  pg_temp.sec_check('anon', null, $q$select * from public.stock_changes$q$, 'denied')),

-- ---- who bought it ----
('staff', 'who bought it: shows the order (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    format($q$select 1 from public.product_buyers(%L) where order_id = pg_temp.last_order_id() and quantity = 1$q$,
      (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order()$q$)),
('owner', 'who bought it: cancelled orders are left out',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    format('select * from public.product_buyers(%L)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner'); select pg_temp.demo_order();
      update public.orders set status = 'cancelled', cancel_reason = 'Test' where id = pg_temp.last_order_id()$q$)),
('other owner', 'who bought ANOTHER shop''s item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    format('select * from public.product_buyers(%L)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'denied', p_setup => $q$select pg_temp.add_other_shop_owner(); select pg_temp.demo_order()$q$)),
('anon', 'who bought an item',
  pg_temp.sec_check('anon', null,
    format('select * from public.product_buyers(%L)', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
    'denied'));

-- =====================================================================
-- N. CHECKOUT PRICE CHECK: never charge a price the customer didn't see
-- =====================================================================
insert into sec_results (who, test, result) values
('place_order', 'price changed since the cart: refused, nothing saved',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', null, 'quantity', 1, 'expected_price', 20))) ->> 'error') = 'prices'
       and not exists (select 1 from public.orders o join public.shops s on s.id = o.shop_id where s.slug = 'kefada-demo')$q$, 'rows')),
('place_order', 'price change lists old and new price',
  pg_temp.sec_check(null, null,
    $q$select 1 from jsonb_array_elements(pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', null, 'quantity', 1, 'expected_price', 20))) -> 'price_changes') c
       where (c ->> 'old_price')::numeric = 20 and (c ->> 'new_price')::numeric = 25$q$, 'rows')),
('place_order', 'same price as the cart: order placed (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', null, 'quantity', 1, 'expected_price', 25))) ->> 'ok')::boolean$q$, 'rows')),
('place_order', 'a sale that started counts as a price change (cart $12, now $10)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                        where p.name = 'Cotton T-Shirt' and v.label = '4Y'),
         'quantity', 1, 'expected_price', 12))) ->> 'error') = 'prices'$q$, 'rows')),
('place_order', 'an option''s own price is checked (cart $35, now $38)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Whey Protein 1kg' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                        where p.name = 'Whey Protein 1kg' and v.label = 'Cookies & Cream'),
         'quantity', 1, 'expected_price', 35))) ->> 'error') = 'prices'$q$, 'rows')),
('place_order', 'expected_price that is not a number is refused',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', null, 'quantity', 1, 'expected_price', 'cheap')))$q$, 'error', 'Invalid item in cart'));

-- =====================================================================
-- O. PHOTO POSITION ON CARDS (Step 9b): focus 0–100, zoom 1–3, members only
-- =====================================================================
insert into sec_results (who, test, result) values
('database', 'a new photo is centered at 100% (50 / 50 / 1)',
  pg_temp.sec_check(null, null,
    pg_temp.photo_row('photo-1') || $q$; select 1 from public.product_photos
       where storage_path like '%/photo-1.webp' and focus_x = 50 and focus_y = 50 and zoom = 1$q$, 'rows')),
('staff', 'staff CAN set a photo''s position and zoom (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_photos set focus_x = 20, focus_y = 80, zoom = 2.5$q$, 'rows',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'focus over 100% refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_photos set focus_x = 101$q$, 'error', 'product_photos_focus_x_range',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'focus below 0% refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_photos set focus_y = -1$q$, 'error', 'product_photos_focus_y_range',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'zoom over 300% refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_photos set zoom = 3.5$q$, 'error', 'product_photos_zoom_range',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'zoom below 100% refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_photos set zoom = 0.5$q$, 'error', 'product_photos_zoom_range',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'change the photo position of ANOTHER shop''s item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$update public.product_photos set focus_x = 0, zoom = 3$q$, 'empty',
    p_setup => pg_temp.photo_row('photo-1') || $q$; select pg_temp.add_other_shop_owner()$q$)),
('anon', 'change a photo position',
  pg_temp.sec_check('anon', null, $q$update public.product_photos set focus_x = 0$q$, 'denied',
    p_setup => pg_temp.photo_row('photo-1'))),
('anon', 'CAN read a visible item''s photo position (shop cards, control)',
  pg_temp.sec_check('anon', null, $q$select focus_x, focus_y, zoom from public.product_photos$q$, 'rows',
    p_setup => pg_temp.photo_row('photo-1')));

-- =====================================================================
-- P. STOREFRONT DATA (Step 10.1): plain text, safe links, sections,
--    theme, item extras, swatches, videos, best sellers, gift options
--   ...0002 = owner   ...0003 = staff   ...0004 = owner of ANOTHER shop
-- =====================================================================
insert into sec_results (who, test, result) values
-- ---- plain text: "<3" is fine, HTML tags are not ----
('validation', 'normal "<" texts are fine ("I <3 you", "Orders < $10")',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set about_text = '{"en": "We <3 our customers. Orders < $10 ship tomorrow."}' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'HTML tag in an owner text refused (<script>)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set about_text = '{"en": "Hi <script>alert(1)</script>"}' where slug = 'kefada-demo'$q$, 'error', 'shops_about_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'HTML tag in a translation refused (</div>, <img>)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set translations = '{"ar": {"name": "<img src=x onerror=1>"}}' where slug = 'kefada-demo'$q$, 'error', 'shops_translations_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'translations: unknown language refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set translations = '{"de": {"name": "Laden"}}' where slug = 'kefada-demo'$q$, 'error', 'shops_translations_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'translations in Arabic + French saved (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set translations = '{"ar": {"name": "كفادا"}, "fr": {"name": "Kefada"}, "_auto": {"fr": ["name"]}}',
         languages = '{en,ar,fr}', default_language = 'en' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'languages: only en / ar / fr',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set languages = '{en,de}' where slug = 'kefada-demo'$q$, 'error', 'shops_languages_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'default language must be one of the offered languages',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set default_language = 'ar' where slug = 'kefada-demo'$q$, 'error', 'shops_default_language_offered',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),

-- ---- theme + shop toggles (owners only) ----
('owner', 'owner CAN pick a theme (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme = 'pulse' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'unknown theme refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme = 'neon' where slug = 'kefada-demo'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the theme / floating WhatsApp / gift options',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set theme = 'glow', whatsapp_float_on = false, gift_wrap_on = true where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'LBP display needs a rate',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set lbp_on = true, lbp_rate = null where slug = 'kefada-demo'$q$, 'error', 'shops_lbp_needs_rate',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'gift wrap price over $1000 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set gift_wrap_price = 1001 where slug = 'kefada-demo'$q$, 'error', 'shops_gift_wrap_price_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'delivery-day range over 60 days refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set day_max_ahead = 61 where slug = 'kefada-demo'$q$, 'error', 'shops_day_max_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('anon', 'CAN read the public shop settings (theme, gift options…) (control)',
  pg_temp.sec_check('anon', null,
    $q$select theme, sections, gift_wrap_on, gift_wrap_price, languages, about_text from public.shops where slug = 'kefada-demo'$q$, 'rows')),

-- ---- page sections: owners only, safe content only ----
('owner', 'save page sections (safe links, own photo) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(pg_temp.sections_json('/toys', 'https://instagram.com/kefada', 'section-abc.webp', 'Big sale <3'))
    || $q$; select 1 from public.shops where slug = 'kefada-demo' and jsonb_array_length(sections) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'Welcome text + All items sections saved (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call($j$[{"id": "w-1", "type": "welcome", "visible": true, "content": {"text": {"en": "Hello and welcome"}}},
      {"id": "all-1", "type": "all_items", "visible": true, "content": {"title": {"en": "Shop"}, "per_load": 24}}]$j$)
    || $q$; select 1 from public.shops where slug = 'kefada-demo' and sections -> 1 ->> 'type' = 'all_items'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'two All items sections refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call($j$[{"id": "all-1", "type": "all_items", "visible": true, "content": {}},
      {"id": "all-2", "type": "all_items", "visible": true, "content": {}}]$j$), 'error', 'Only one Welcome text and one All items',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'HTML in the Welcome text refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call($j$[{"id": "w-1", "type": "welcome", "visible": true, "content": {"text": {"en": "<script>x</script>"}}}]$j$), 'error', 'HTML',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'hero slideshow with 5 photos + their positions saved (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(replace($j$[{"id":"h-1","type":"hero","visible":true,"content":{"slides":[{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}}]}}]$j$, 'PHOTO', (select id::text from public.shops where slug = 'kefada-demo') || '/section-abc.webp'))
    || $q$; select 1 from public.shops where slug = 'kefada-demo' and jsonb_array_length(sections -> 0 -> 'content' -> 'slides') = 5$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'hero with 6 photos refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(replace($j$[{"id":"h-1","type":"hero","visible":true,"content":{"slides":[{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}},{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}}]}}]$j$, 'PHOTO', (select id::text from public.shops where slug = 'kefada-demo') || '/section-abc.webp')), 'error', 'at most 5 photos',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'hero slide photo from ANOTHER shop refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(replace($j$[{"id":"h-1","type":"hero","visible":true,"content":{"slides":[{"photo":"PHOTO","photo_focus":{"x":20,"y":30,"zoom":1.5}}]}}]$j$, 'PHOTO', '99999999-9999-4999-8999-999999999999/section-abc.webp')), 'error', 'Photos must be uploaded to your own shop',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner CAN save the logo and About photo positions (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set logo_focus = '{"x": 40, "y": 60, "zoom": 1.4}', about_photo_focus = '{"x": 0, "y": 100, "zoom": 3}' where slug = 'kefada-demo' returning 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'photo position outside 0–100 % / zoom over 300 % refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set logo_focus = '{"x": 140, "y": 60, "zoom": 5}' where slug = 'kefada-demo'$q$, 'error', 'shops_logo_focus_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'photo position with extra keys / text refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set about_photo_focus = '{"x": "50", "y": 50, "zoom": 1, "css": "url(x)"}' where slug = 'kefada-demo'$q$, 'error', 'shops_about_photo_focus_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the logo position',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set logo_focus = '{"x": 10, "y": 10, "zoom": 1}' where slug = 'kefada-demo' returning 1$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'change the logo position',
  pg_temp.sec_check('anon', null, $q$update public.shops set logo_focus = '{"x": 10, "y": 10, "zoom": 1}' where slug = 'kefada-demo'$q$, 'error', 'permission denied')),
('validation', 'section link javascript: refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(pg_temp.sections_json('javascript:alert(1)', 'https://x.com', 'section-abc.webp', 'Hi')),
    'error', 'Links must be',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'section link http:// refused (https only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(pg_temp.sections_json('/toys', 'http://example.com', 'section-abc.webp', 'Hi')),
    'error', 'Links must be',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'section link data: / //other-site refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(pg_temp.sections_json('//evil.com', 'data:text/html,hi', 'section-abc.webp', 'Hi')),
    'error', 'Links must be',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'section photo from ANOTHER shop''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(replace(pg_temp.sections_json('/toys', 'https://x.com', 'section-abc.webp', 'Hi'),
      (select id::text from public.shops where slug = 'kefada-demo'), '11111111-1111-4111-8111-111111111111')),
    'error', 'Photos must be uploaded',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'HTML in a section text refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call(pg_temp.sections_json('/toys', 'https://x.com', 'section-abc.webp', '<a href=x>click</a>')),
    'error', 'HTML',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'unknown section type refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call('[{"id": "x1", "type": "iframe", "visible": true, "content": {}}]'),
    'error', 'Unknown or broken section',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'more than 30 sections refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call((select jsonb_agg(jsonb_build_object('id', 's' || g, 'type', 'steps', 'visible', true, 'content', '{}'::jsonb))::text
                           from generate_series(1, 31) g)),
    'error', 'at most 30 sections',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'two sections with the same id refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call('[{"id": "a", "type": "steps", "visible": true, "content": {}}, {"id": "a", "type": "about", "visible": true, "content": {}}]'),
    'error', 'same id',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'review highlight: a review that isn''t approved is refused (no fake reviews)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.sections_call('[{"id": "r1", "type": "review_highlight", "visible": true, "content": {"review_id": "11111111-1111-4111-8111-111111111111"}}]'),
    'error', 'approved reviews',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff save page sections',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.sections_call('[]'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'save ANOTHER shop''s page sections',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.sections_call('[]'), 'denied', p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('owner', 'change sections directly (skipping the checks)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set sections = '[]' where slug = 'kefada-demo'$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('anon', 'save page sections',
  pg_temp.sec_check('anon', null, pg_temp.sections_call('[]'), 'denied')),

-- ---- item extras ----
('staff', 'staff CAN save details rows, In the box and a badge (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "Perfume", "price": 40, "badge_type": "custom", "badge_text": {"en": "Limited"},
       "details": [{"label": {"en": "Top notes"}, "value": {"en": "Bergamot, pink pepper"}}],
       "in_the_box": [{"en": "50 ml bottle"}, {"en": "Gift box"}]}')
    || $q$; select 1 from public.products where name = 'Perfume' and shop_id = (select id from public.shops where slug = 'kefada-demo') and jsonb_array_length(details) = 1
          and jsonb_array_length(in_the_box) = 2 and badge_text ->> 'en' = 'Limited'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'more than 20 details rows refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', (select jsonb_build_object('name', 'X', 'price', 1, 'details',
       jsonb_agg(jsonb_build_object('label', jsonb_build_object('en', 'L' || g), 'value', jsonb_build_object('en', 'V'))))::text
       from generate_series(1, 21) g)), 'error', 'products_details_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'HTML in a details row refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "X", "price": 1, "details": [{"label": {"en": "Size"}, "value": {"en": "<iframe src=x>"}}]}'),
    'error', 'products_details_ok',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'custom badge without text refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', '{"name": "X", "price": 1, "badge_type": "custom"}'), 'error', 'products_custom_badge_needs_text',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'related items: other shops'' items and the item itself are dropped',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.save_product((select id from public.shops where slug = 'kefada-demo'),
         (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         jsonb_build_object('name', 'Cotton T-Shirt', 'price', 12, 'sale_price', 10, 'related_mode', 'picked',
           'related_ids', jsonb_build_array((select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
                                            (select id from public.products where name = 'Other shop item' and shop_id = (select id from public.shops where slug = 'other-test-shop')),
                                            (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))),
           'types', pg_temp.whey_like_types('Cotton T-Shirt')::jsonb,
           'variants', pg_temp.whey_like_variants('Cotton T-Shirt')::jsonb));
       select 1 from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')
          and related_ids = array[(select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))]$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.add_other_shop_owner();
      insert into public.products (shop_id, name, price) select id, 'Other shop item', 5 from public.shops where slug = 'other-test-shop'$q$)),
('validation', 'more than 8 related items refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.save_call('null', format('{"name": "X", "price": 1, "related_ids": %s}',
      (select jsonb_agg(gen_random_uuid())::text from generate_series(1, 9)))), 'error', 'at most 8 related',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'swatch colour saved on an option value',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_option_values set swatch = '#B03A6E' where value = 'Red'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'swatch that is not #RRGGBB refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.product_option_values set swatch = 'red' where value = 'Red'$q$, 'error', 'violates check constraint',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'CAN read swatches of a visible item (control)',
  pg_temp.sec_check('anon', null, $q$select swatch from public.product_option_values where value = 'Red' and swatch is not null$q$, 'rows',
    p_setup => $q$update public.product_option_values set swatch = '#B03A6E' where value = 'Red'$q$)),

-- ---- item video ----
('staff', 'video link (YouTube) accepted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ' where name = 'Building Blocks Set'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'video links: Instagram Reel + TikTok accepted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'https://www.instagram.com/reel/C9abcdEFgh1/' where name = 'Building Blocks Set';
       update public.products set video_kind = 'link', video_url = 'https://www.tiktok.com/@kefada.lb/video/7301234567890123456' where name = 'Kids Hoodie'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'video link from another site refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'https://vimeo.com/123456' where name = 'Building Blocks Set'$q$,
    'error', 'products_video_link', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'video link javascript: / http:// refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'http://youtu.be/dQw4w9WgXcQ' where name = 'Building Blocks Set'$q$,
    'error', 'products_video_link', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'video link javascript: refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'javascript:alert(1)' where name = 'Building Blocks Set'$q$,
    'error', 'products_video_link', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'uploaded video in the item''s own folder (20 s) accepted',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 20
       where name = 'Building Blocks Set'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'uploaded video over 30 seconds refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 31
       where name = 'Building Blocks Set'$q$, 'error', 'products_video_upload',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'uploaded video in ANOTHER shop''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'upload', video_path = '11111111-1111-4111-8111-111111111111/items/' || id || '/vid-1.mp4', video_duration = 10
       where name = 'Building Blocks Set'$q$, 'error', 'products_video_upload',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'plan video limit (1): a second video refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ' where name = 'Kids Hoodie'$q$,
    'error', 'allows 1 videos',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      update public.plan_limits set max_videos = 1;
      update public.products set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ' where name = 'Building Blocks Set'$q$)),
('owner', 'owner changes the video limit',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.plan_limits set max_videos = 100$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),

-- ---- item video: the whole flow, as owner AND staff (Step 10.1 fix) ----
('staff', 'staff CAN save an uploaded video + cover frame + gallery place',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4',
              video_poster = shop_id || '/items/' || id || '/cover-1.webp', video_duration = 12.5, video_position = 3
        where name = 'Building Blocks Set';
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and video_position = 3 and video_duration = 12.5$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN save an uploaded video + cover (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.products
          set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.webm',
              video_poster = shop_id || '/items/' || id || '/cover-1.jpg', video_duration = 30
        where name = 'Building Blocks Set'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'video cover from ANOTHER item''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 5,
              video_poster = shop_id || '/items/' || (select id from public.products where name = 'Kids Hoodie' and shop_id = (select id from public.shops where slug = 'kefada-demo')) || '/cover-1.webp'
        where name = 'Building Blocks Set'$q$, 'error', 'products_video_poster_own',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'video cover from ANOTHER shop''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 5,
              video_poster = '11111111-1111-4111-8111-111111111111/items/' || id || '/cover-1.webp'
        where name = 'Building Blocks Set'$q$, 'error', 'products_video_poster_own',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'gallery place over 10 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_position = 11 where name = 'Building Blocks Set'$q$, 'error', 'products_video_position_range',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'an upload with a link at the same time refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 5,
              video_url = 'https://youtu.be/dQw4w9WgXcQ'
        where name = 'Building Blocks Set'$q$, 'error', 'products_video_upload',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'a link with an uploaded file at the same time refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ', video_path = shop_id || '/items/' || id || '/vid-1.mp4'
        where name = 'Building Blocks Set'$q$, 'error', 'products_video_link',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'a video file left without a video type refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = null, video_url = 'https://youtu.be/dQw4w9WgXcQ' where name = 'Building Blocks Set'$q$,
    'error', 'products_video_none',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff CAN replace an upload with a link (old fields cleared)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products
          set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ', video_path = null, video_poster = null, video_duration = null
        where name = 'Building Blocks Set';
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and video_kind = 'link' and video_path is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      update public.products set video_kind = 'upload', video_path = shop_id || '/items/' || id || '/vid-1.mp4', video_duration = 9
       where name = 'Building Blocks Set'$q$)),
('staff', 'staff CAN remove the video',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set video_kind = null, video_path = null, video_url = null, video_poster = null, video_duration = null
        where name = 'Building Blocks Set';
       select 1 from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo') and video_kind is null$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      update public.products set video_kind = 'link', video_url = 'https://youtu.be/dQw4w9WgXcQ' where name = 'Building Blocks Set'$q$)),
('staff', 'staff CAN upload a cover frame into the item''s folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.media_file('items', 'Building Blocks Set', 'cover-1.webp'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN upload an item video too (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mov'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff CAN read their item''s video files (size check before saving)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from storage.objects where bucket_id = 'shop-media'$q$, 'rows',
    p_setup => pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff CAN delete their item''s old video file (replace / remove)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$delete from storage.objects where bucket_id = 'shop-media'$q$, 'rows',
    p_setup => pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4') ||
      $q$; select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
         select set_config('storage.allow_delete_query', 'true', true)$q$)),
('other owner', 'delete ANOTHER shop''s item video file',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$delete from storage.objects where bucket_id = 'shop-media'$q$, 'empty',
    p_setup => pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4') ||
      $q$; select pg_temp.add_other_shop_owner(); select set_config('storage.allow_delete_query', 'true', true)$q$)),
('other owner', 'read ANOTHER shop''s video file list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select * from storage.objects where bucket_id = 'shop-media'$q$, 'empty',
    p_setup => pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4') || $q$; select pg_temp.add_other_shop_owner()$q$)),

-- ---- storage: shop-media + section photos ----
('config', 'bucket shop-media: public read, 15 MB, videos + poster images only',
  pg_temp.sec_check(null, null,
    $q$select 1 from storage.buckets where id = 'shop-media' and public and file_size_limit = 15728640
       and allowed_mime_types @> array['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/webp', 'image/png']
       and cardinality(allowed_mime_types) = 6$q$, 'rows')),
('staff', 'staff CAN upload an item video into the item''s folder (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'upload a video into ANOTHER shop''s item folder',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4'), 'denied',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('anon', 'upload a video',
  pg_temp.sec_check('anon', null, pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.mp4'), 'denied')),
('staff', 'staff upload a HERO video (owners only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.media_file('hero', null, 'hero-1.mp4'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN upload a hero video (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.media_file('hero', null, 'hero-1.mp4'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'upload a file with a bad name into shop-media (.exe)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.media_file('items', 'Building Blocks Set', 'vid-1.exe'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN upload a section photo (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    pg_temp.asset_insert('section-abc.webp'), 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff upload a section photo',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    pg_temp.asset_insert('section-abc.webp'), 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),

-- ---- best sellers (public: which items, never how many) ----
('anon', 'best sellers: a pending order counts',
  pg_temp.sec_check('anon', null,
    format($q$select 1 from public.shop_best_sellers(%L) b where b.product_id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$,
      (select id from public.shops where slug = 'kefada-demo')), 'rows',
    p_setup => $q$select pg_temp.demo_order(); update public.orders set status = 'pending' where id = pg_temp.last_order_id()$q$)),
('anon', 'best sellers: unconfirmed / cancelled orders don''t count',
  pg_temp.sec_check('anon', null,
    format($q$select * from public.shop_best_sellers(%L)$q$, (select id from public.shops where slug = 'kefada-demo')), 'empty',
    p_setup => $q$select pg_temp.demo_order(); select pg_temp.demo_order('Whey Protein 1kg', 1, p_variant => 'Chocolate');
      update public.orders set status = 'cancelled', cancel_reason = 'x' where id = pg_temp.last_order_id()$q$)),
('database', 'best sellers return only the item, never a number',
  pg_temp.sec_check(null, null,
    $q$select 1 from pg_proc p where p.proname = 'shop_best_sellers' and p.proargnames @> array['product_id']
       and cardinality(p.proallargtypes) = 3$q$, 'rows')),

-- ---- place_order: gift options, day, landmark, language, sale end ----
('place_order', 'gift wrap when the shop doesn''t offer it: refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_extras('{"gift_wrap": true}')$q$, 'error', 'doesn''t offer gift wrap')),
('place_order', 'gift wrap $2: added as an extra fee line, in the total',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"gift_wrap": true}');
       select 1 from public.orders where id = pg_temp.last_order_id()
         and gift_wrap and total = subtotal + delivery_fee + 2
         and extra_fees = '[{"label": "Gift wrap", "amount": 2}]'::jsonb$q$, 'rows',
    p_setup => $q$update public.shops set gift_wrap_on = true, gift_wrap_price = 2 where slug = 'kefada-demo'$q$)),
('place_order', 'free gift wrap: no fee line',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"gift_wrap": true}');
       select 1 from public.orders where id = pg_temp.last_order_id() and gift_wrap and extra_fees = '[]'::jsonb
         and total = subtotal + delivery_fee$q$, 'rows',
    p_setup => $q$update public.shops set gift_wrap_on = true, gift_wrap_price = 0 where slug = 'kefada-demo'$q$)),
('place_order', 'gift message when not offered: refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_extras('{"gift_message": "Happy birthday!"}')$q$, 'error', 'doesn''t offer gift messages')),
('place_order', 'gift message over 140 characters refused',
  pg_temp.sec_check(null, null, format($q$select pg_temp.order_extras(%L)$q$, jsonb_build_object('gift_message', repeat('a', 141))),
    'error', 'gift message is too long',
    p_setup => $q$update public.shops set gift_message_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'gift message saved exactly as typed (Arabic too)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"gift_message": "عيد ميلاد سعيد يا Rana!"}');
       select 1 from public.orders where id = pg_temp.last_order_id() and gift_message = 'عيد ميلاد سعيد يا Rana!'$q$, 'rows',
    p_setup => $q$update public.shops set gift_message_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'delivery day on: no day chosen refused',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_extras('{}')$q$, 'error', 'Please choose a delivery day',
    p_setup => $q$update public.shops set day_choice_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'pickup: the message says "pickup day"',
  pg_temp.sec_check(null, null, $q$select pg_temp.order_extras('{}', 'pickup')$q$, 'error', 'Please choose a pickup day',
    p_setup => $q$update public.shops set day_choice_on = true, pickup_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'a day in the past refused',
  pg_temp.sec_check(null, null, format($q$select pg_temp.order_extras(%L)$q$, jsonb_build_object('day', pg_temp.beirut_day(-1))),
    'error', 'between today and the next',
    p_setup => $q$update public.shops set day_choice_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'a day further than allowed (7) refused',
  pg_temp.sec_check(null, null, format($q$select pg_temp.order_extras(%L)$q$, jsonb_build_object('day', pg_temp.beirut_day(8))),
    'error', 'between today and the next',
    p_setup => $q$update public.shops set day_choice_on = true where slug = 'kefada-demo'$q$)),
('place_order', '"today" when the shop never does same-day: refused',
  pg_temp.sec_check(null, null, format($q$select pg_temp.order_extras(%L)$q$, jsonb_build_object('day', pg_temp.beirut_day(0))),
    'error', 'Same-day delivery is not available',
    p_setup => $q$update public.shops set day_choice_on = true, day_today_until = null where slug = 'kefada-demo'$q$)),
('place_order', '"today" allowed until midnight (24): accepted',
  pg_temp.sec_check(null, null,
    format($q$select pg_temp.order_extras(%L); select 1 from public.orders where id = pg_temp.last_order_id() and fulfil_date = %L::date$q$,
      jsonb_build_object('day', pg_temp.beirut_day(0)), pg_temp.beirut_day(0)), 'rows',
    p_setup => $q$update public.shops set day_choice_on = true, day_today_until = 24 where slug = 'kefada-demo'$q$)),
('place_order', 'tomorrow saved as the delivery day',
  pg_temp.sec_check(null, null,
    format($q$select pg_temp.order_extras(%L); select 1 from public.orders where id = pg_temp.last_order_id() and fulfil_date = %L::date$q$,
      jsonb_build_object('day', pg_temp.beirut_day(1)), pg_temp.beirut_day(1)), 'rows',
    p_setup => $q$update public.shops set day_choice_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'landmark saved when the shop asks for it',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"landmark": "Near the blue pharmacy"}');
       select 1 from public.orders where id = pg_temp.last_order_id() and landmark = 'Near the blue pharmacy'$q$, 'rows',
    p_setup => $q$update public.shops set landmark_on = true where slug = 'kefada-demo'$q$)),
('place_order', 'landmark ignored when the shop doesn''t ask for it',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"landmark": "Near the blue pharmacy"}');
       select 1 from public.orders where id = pg_temp.last_order_id() and landmark is null$q$, 'rows')),
('place_order', 'the customer''s language is saved (offered language)',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"language": "ar"}');
       select 1 from public.orders where id = pg_temp.last_order_id() and customer_language = 'ar'$q$, 'rows',
    p_setup => $q$update public.shops set languages = '{en,ar}' where slug = 'kefada-demo'$q$)),
('place_order', 'a language the shop doesn''t offer falls back to the default',
  pg_temp.sec_check(null, null,
    $q$select pg_temp.order_extras('{"language": "fr"}');
       select 1 from public.orders where id = pg_temp.last_order_id() and customer_language = 'en'$q$, 'rows')),
('place_order', 'sale ended: the normal price is charged (and checked)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                        where p.name = 'Cotton T-Shirt' and v.label = '4Y'),
         'quantity', 1, 'expected_price', 10))) ->> 'error') = 'prices'$q$, 'rows',
    p_setup => $q$update public.products set sale_ends_at = now() - interval '1 minute' where name = 'Cotton T-Shirt'$q$)),
('place_order', 'sale still running: the sale price is charged (control)',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.order_with(jsonb_build_array(jsonb_build_object(
         'product_id', (select id from public.products where name = 'Cotton T-Shirt' and shop_id = (select id from public.shops where slug = 'kefada-demo')),
         'variant_id', (select v.id from public.product_variants v join public.products p on p.id = v.product_id
                        where p.name = 'Cotton T-Shirt' and v.label = '4Y'),
         'quantity', 1, 'expected_price', 10))) ->> 'ok')::boolean$q$, 'rows',
    p_setup => $q$update public.products set sale_ends_at = now() + interval '1 day' where name = 'Cotton T-Shirt'$q$));

-- =====================================================================
-- H. STEP 10.2: themes, palettes, "Try on my shop" previews
-- =====================================================================
insert into sec_results (who, test, result) values
-- ---- theme_settings: owners only, exact shape ----
('owner', 'owner CAN choose a preset palette (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme = 'pulse', theme_settings = '{"palette": "arctic"}' where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner CAN save their own colours (custom palette) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "custom", "custom": {"mode": "dark", "main": "#C6FF3D", "accent": "#3de0ff"}}'
        where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the colours',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set theme_settings = '{"palette": "noir"}' where slug = 'kefada-demo'$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'staff CAN read the theme and colours (view only) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select theme, theme_settings, sections from public.shops where slug = 'kefada-demo'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'unknown key in theme settings refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "rose", "css": "body{display:none}"}' where slug = 'kefada-demo'$q$,
    'error', 'shops_theme_settings_shape', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'a colour that isn''t #RRGGBB refused (no CSS tricks)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "custom", "custom": {"main": "red;background:url(x)"}}' where slug = 'kefada-demo'$q$,
    'error', 'shops_theme_settings_shape', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'custom mode other than light/dark refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "custom", "custom": {"mode": "neon"}}' where slug = 'kefada-demo'$q$,
    'error', 'shops_theme_settings_shape', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'palette id with strange characters refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "<script>"}' where slug = 'kefada-demo'$q$,
    'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'a colour as a number refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set theme_settings = '{"palette": "custom", "custom": {"main": 123456}}' where slug = 'kefada-demo'$q$,
    'error', 'shops_theme_settings_shape', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('config', 'Step 8 colour columns are gone (colours live only in the theme settings)',
  pg_temp.sec_check(null, null,
    $q$select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'shops' and column_name in ('primary_color', 'accent_color')$q$, 'empty')),
('anon', 'CAN read the shop''s palette (the public page needs it) (control)',
  pg_temp.sec_check('anon', null,
    $q$select theme_settings from public.shops where slug = 'kefada-demo'$q$, 'rows')),

-- ---- "Try on my shop": private 30-minute previews ----
('owner', 'owner CAN make a preview link and open it (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'bloom', '{"palette": "candy"}');
       select 1 from public.shop_theme_previews where theme = 'bloom' and expires_at > now() + interval '29 minutes'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff make a preview link',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'bloom', '{}')$q$, 'error', 'Not allowed',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'make a preview link for ANOTHER shop',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'bloom', '{}')$q$, 'error', 'Not allowed',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
('anon', 'make a preview link',
  pg_temp.sec_check('anon', null,
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'bloom', '{}')$q$, 'error', 'permission denied')),
('validation', 'preview with broken colour settings refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'glow', '{"palette": "custom", "custom": {"main": "red"}}')$q$,
    'error', 'Broken colour settings', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'preview with an unknown theme refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.create_theme_preview((select id from public.shops where slug = 'kefada-demo'), 'neon', '{}')$q$, 'error', 'Unknown theme', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner CAN read their own live preview (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select * from public.shop_theme_previews$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes')$q$)),
('owner', 'an EXPIRED preview can''t be opened, even by its owner',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select * from public.shop_theme_previews$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() - interval '1 minute')$q$)),
('staff', 'open the owner''s preview',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select * from public.shop_theme_previews$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes'); select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'a SECOND owner opens the first owner''s preview link',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000005',
    $q$select * from public.shop_theme_previews$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes'); select pg_temp.add_member('00000000-0000-4000-8000-000000000005', 'owner')$q$)),
('other owner', 'open another shop''s preview',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$select * from public.shop_theme_previews$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes'); select pg_temp.add_other_shop_owner()$q$)),
('anon', 'open a preview',
  pg_temp.sec_check('anon', null,
    $q$select * from public.shop_theme_previews$q$, 'error', 'permission denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes')$q$)),
('owner', 'owner writes a preview row directly (only through the function)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$insert into public.shop_theme_previews (shop_id, created_by, theme) values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow')$q$,
    'error', 'permission denied', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner makes a preview last longer than 30 minutes',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_theme_previews set expires_at = now() + interval '30 days'$q$, 'error', 'permission denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes')$q$)),
('owner', 'a former owner can''t open their old preview',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select * from public.shop_theme_previews$q$, 'empty',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      insert into public.shop_theme_previews (shop_id, created_by, theme, theme_settings, expires_at)
      values ((select id from public.shops where slug = 'kefada-demo'), '00000000-0000-4000-8000-000000000002', 'glow', '{"palette": "noir"}', now() + interval '30 minutes'); update public.shop_members set role = 'staff'
      where user_id = '00000000-0000-4000-8000-000000000002'$q$)),
-- ---- Step 10.3: "Directions" map link ----
('owner', 'owner CAN save a https map link (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set maps_url = 'https://maps.app.goo.gl/abc123' where slug = 'kefada-demo'$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'map link with javascript: refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set maps_url = 'javascript:alert(1)' where slug = 'kefada-demo'$q$, 'error', 'shops_maps_url_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'map link that is http (not https) refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set maps_url = 'http://maps.google.com/x' where slug = 'kefada-demo'$q$, 'error', 'shops_maps_url_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'map link that is a shop path refused (must be https)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set maps_url = '/kefada-demo' where slug = 'kefada-demo'$q$, 'error', 'shops_maps_url_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the map link',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set maps_url = 'https://maps.app.goo.gl/abc123' where slug = 'kefada-demo'$q$, 'empty', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'CAN read the map link (Directions button) (control)',
  pg_temp.sec_check('anon', null, $q$select maps_url from public.shops where slug = 'kefada-demo'$q$, 'rows')),
-- ---- Step 10.3 fix round: shop type, filters, hours, contact, New badge ----
('owner', 'owner CAN set the shop type, filters, hours, address, TikTok, X, call number (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set shop_type = 'beauty', filters = '[{"kind": "option", "name": "Shade"}, {"kind": "price"}, {"kind": "on_sale"}]',
        hours = '{"mon": {"open": true, "from": "09:00", "to": "18:00"}, "fri": {"open": true, "from": "18:00", "to": "02:00"}, "sun": {"open": false}}',
        address_text = '{"en": "Hamra street, Beirut"}', tiktok = 'kefada.lb', x_handle = 'kefada_lb', call_number = '+9611123456' where slug = 'kefada-demo'$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the filters / hours / shop type',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set filters = '[]', hours = '{"mon": {"open": false}}', shop_type = 'toys' where slug = 'kefada-demo'$q$, 'empty', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'unknown shop type refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set shop_type = 'casino' where slug = 'kefada-demo'$q$, 'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'unknown filter kind refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set filters = '[{"kind": "script"}]' where slug = 'kefada-demo'$q$, 'error', 'shops_filters_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'option filter without a name refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set filters = '[{"kind": "option"}]' where slug = 'kefada-demo'$q$, 'error', 'shops_filters_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'the same filter twice refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set filters = '[{"kind": "option", "name": "Size"}, {"kind": "option", "name": "size"}]' where slug = 'kefada-demo'$q$, 'error', 'shops_filters_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'filter name with HTML refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set filters = '[{"kind": "option", "name": "<img src=x>"}]' where slug = 'kefada-demo'$q$, 'error', 'shops_filters_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'opening hour 25:00 refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set hours = '{"mon": {"open": true, "from": "25:00", "to": "18:00"}}' where slug = 'kefada-demo'$q$, 'error', 'shops_hours_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'an open day without times refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set hours = '{"tue": {"open": true}}' where slug = 'kefada-demo'$q$, 'error', 'shops_hours_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'unknown day in hours refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set hours = '{"funday": {"open": false}}' where slug = 'kefada-demo'$q$, 'error', 'shops_hours_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'TikTok username with spaces / symbols refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set tiktok = 'bad name!' where slug = 'kefada-demo'$q$, 'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'X username too long refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set x_handle = 'abcdefghijklmnopq' where slug = 'kefada-demo'$q$, 'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'call number not stored as +961… refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set call_number = '01123456' where slug = 'kefada-demo'$q$, 'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'address with HTML refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$update public.shops set address_text = '{"en": "<script>x</script>"}' where slug = 'kefada-demo'$q$, 'error', 'shops_address_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner CAN set an About photo from their own folder (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set about_photo_path = id::text || '/about-abc123.webp' where slug = 'kefada-demo'$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'About photo from ANOTHER shop''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set about_photo_path = '11111111-1111-4111-8111-111111111111/about-abc123.webp' where slug = 'kefada-demo'$q$,
    'error', 'shops_about_photo_own', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('owner', 'owner CAN upload an About photo (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', pg_temp.asset_insert('about-abc123.webp'), 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff upload an About photo',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', pg_temp.asset_insert('about-abc123.webp'), 'denied', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'upload an About photo',
  pg_temp.sec_check('anon', null, pg_temp.asset_insert('about-abc123.webp'), 'denied')),
('anon', 'CAN read the shop''s hours, address, filters, socials (control)',
  pg_temp.sec_check('anon', null,
    $q$select shop_type, filters, hours, address_text, tiktok, x_handle, call_number, about_photo_path from public.shops where slug = 'kefada-demo'$q$, 'rows')),
('config', 'existing shops got Category + Collection filters',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.shops where slug = 'kefada-demo' and filters @> '[{"kind": "category"}, {"kind": "collection"}]'$q$, 'rows')),
('staff', 'staff CAN switch an item''s New badge (members edit items) (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set new_mode = 'off' where name = 'Kids Hoodie'$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'unknown New badge mode refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set new_mode = 'maybe' where name = 'Kids Hoodie'$q$, 'error', 'violates check constraint', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('other owner', 'switch ANOTHER shop''s item New badge',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000004',
    $q$update public.products set new_mode = 'on' where shop_id = (select id from public.shops where slug = 'kefada-demo')$q$, 'empty',
    p_setup => $q$select pg_temp.add_other_shop_owner()$q$)),
-- ---- Step 10.4: subdomains + review page ----
('database', 'every subdomain word is reserved for shops',
  pg_temp.sec_check(null, null,
    $q$select w from unnest(pg_temp.unblocked_slugs(array[
       'www', 'app', 'api', 'admin', 'mail', 'cdn', 'static', 'assets', 'img', 'media', 'files', 'status', 'docs',
       'dev', 'staging', 'test', 'beta', 'mobile', 'email', 'smtp', 'ftp', 'ns1', 'ns2', 'review', 'try'])) as w$q$, 'empty')),
('database', 'a normal shop address is still allowed (control)',
  pg_temp.sec_check(null, null,
    $q$insert into public.shops (name, slug) values ('Ok', 'rania-sweets') returning 1$q$, 'rows')),
('server', 'the server key can update a shop (its checks use private helpers)',
  pg_temp.sec_check('service_role', null,
    $q$update public.shops set sections = sections, about_photo_path = null where slug = 'kefada-demo' returning 1$q$, 'rows',
    -- forget cached plans, like a fresh connection (each server request is one)
    p_setup => $q$discard plans$q$)),
('staff', 'item size guide table saved by a member (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set size_guide = '{"kind": "table", "option": "Size", "rows": [["Size", "Chest"], ["S", "60"]], "note": "cm"}' where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')) returning 1$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'size guide with HTML in a cell refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set size_guide = '{"kind": "table", "rows": [["<script>x</script>"]]}' where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$, 'error', 'products_size_guide_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'size guide with 13 rows refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set size_guide = jsonb_build_object('kind', 'table', 'rows', (select jsonb_agg(jsonb_build_array('x')) from generate_series(1, 13))) where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$, 'error', 'products_size_guide_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'size guide photo from another item''s folder refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products p set size_guide = jsonb_build_object('kind', 'photo', 'photo', p.shop_id::text || '/99999999-9999-4999-8999-999999999999/sizeguide-abc.webp') where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$, 'error', 'products_size_guide_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('validation', 'size guide with unknown keys refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.products set size_guide = '{"kind": "table", "rows": [["S"]], "html": "<b>x</b>"}' where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo'))$q$, 'error', 'products_size_guide_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('non-member', 'set the size guide of another shop''s item',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$update public.products set size_guide = '{"kind": "table", "option": "Size", "rows": [["Size", "Chest"], ["S", "60"]], "note": "cm"}' where id = (select id from public.products where name = 'Building Blocks Set' and shop_id = (select id from public.shops where slug = 'kefada-demo')) returning 1$q$, 'empty')),
('owner', 'collection size guide saved (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_catalog_labels set size_guide = '{"kind": "table", "option": "Size", "rows": [["Size", "Chest"], ["S", "60"]], "note": "cm"}' where id = (select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id where s.slug = 'kefada-demo' and l.name = 'Summer 2026') returning 1$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'a CATEGORY can''t have a size guide',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shop_catalog_labels set size_guide = '{"kind": "table", "option": "Size", "rows": [["Size", "Chest"], ["S", "60"]], "note": "cm"}' where id = (select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id where s.slug = 'kefada-demo' and l.name = 'Boys')$q$, 'error', 'shop_catalog_labels_size_guide_collection', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff set a collection size guide',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shop_catalog_labels set size_guide = '{"kind": "table", "option": "Size", "rows": [["Size", "Chest"], ["S", "60"]], "note": "cm"}' where id = (select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id where s.slug = 'kefada-demo' and l.name = 'Summer 2026') returning 1$q$, 'empty', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'owner CAN upload a collection size guide photo (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', pg_temp.asset_insert('sizeguide-abc.webp'), 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff upload a collection size guide photo',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', pg_temp.asset_insert('sizeguide-abc.webp'), 'denied', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('owner', 'Link in bio saved (control)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set link_bio = '{"on": true, "buttons": [{"kind": "shop", "label": null}, {"kind": "custom", "label": {"en": "Summer"}, "target": {"to": "collection", "collection": "Summer 2026"}}]}' where slug = 'kefada-demo' returning 1$q$, 'rows', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'Link in bio custom link javascript: refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set link_bio = '{"on": true, "buttons": [{"kind": "custom", "label": {"en": "x"}, "target": {"to": "link", "link": "javascript:alert(1)"}}]}' where slug = 'kefada-demo'$q$, 'error', 'shops_link_bio_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'Link in bio with HTML in a label refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set link_bio = '{"on": true, "buttons": [{"kind": "shop", "label": {"en": "<img src=x>"}}]}' where slug = 'kefada-demo'$q$, 'error', 'shops_link_bio_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('validation', 'Link in bio with 13 buttons refused',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$update public.shops set link_bio = jsonb_build_object('on', true, 'buttons', (select jsonb_agg(jsonb_build_object('kind', 'shop')) from generate_series(1, 13))) where slug = 'kefada-demo'$q$, 'error', 'shops_link_bio_ok', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('staff', 'staff change the Link in bio',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$update public.shops set link_bio = '{"on": true, "buttons": []}' where slug = 'kefada-demo' returning 1$q$, 'empty', p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('anon', 'change the Link in bio',
  pg_temp.sec_check('anon', null, $q$update public.shops set link_bio = '{"on": true, "buttons": []}' where slug = 'kefada-demo'$q$, 'error', 'permission denied')),
('owner', 'renaming a collection also renames Link-in-bio buttons',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.rename_catalog_label((select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id where s.slug = 'kefada-demo' and l.name = 'Summer 2026'), 'Summer 26'); select 1 from public.shops where slug = 'kefada-demo' and link_bio::text like '%"collection": "Summer 26"%'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      update public.shops set link_bio = '{"on": true, "buttons": [{"kind": "custom", "label": {"en": "Summer"}, "target": {"to": "collection", "collection": "Summer 2026"}}]}' where slug = 'kefada-demo'$q$)),
('owner', 'deleting a collection keeps Link in bio valid (button → no link)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002',
    $q$select public.delete_catalog_label((select l.id from public.shop_catalog_labels l join public.shops s on s.id = l.shop_id where s.slug = 'kefada-demo' and l.name = 'Summer 2026')); select 1 from public.shops where slug = 'kefada-demo' and link_bio -> 'buttons' -> 0 -> 'target' ->> 'to' = 'none'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner');
      update public.shops set link_bio = '{"on": true, "buttons": [{"kind": "custom", "label": {"en": "Summer"}, "target": {"to": "collection", "collection": "Summer 2026"}}]}' where slug = 'kefada-demo'$q$)),
('anon', 'read an order through the review function',
  pg_temp.sec_check('anon', null, $q$select public.review_order('x')$q$, 'error', 'permission denied')),
('authenticated', 'logged-in user reads an order through the review function',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000002', $q$select public.review_order('x')$q$, 'error', 'permission denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000002', 'owner')$q$)),
('config', 'previews are never granted to anon',
  pg_temp.sec_check(null, null,
    $q$select 1 where has_table_privilege('anon', 'public.shop_theme_previews', 'SELECT, INSERT, UPDATE, DELETE')$q$, 'empty'));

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
('staff', 'S14-1 customers search: the order number finds its customer ("KEF-0012" in any case, "0012", "#12")',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (select count(*) from jsonb_array_elements(pg_temp.cust(lower((select display_number from public.orders where id = pg_temp.last_order_id()))) -> 'rows') r) = 1
         and pg_temp.cust(lower((select display_number from public.orders where id = pg_temp.last_order_id()))) -> 'rows' -> 0 ->> 'phone' = '+96170555222'
         and pg_temp.cust((select lpad(order_number::text, 4, '0') from public.orders where id = pg_temp.last_order_id())) -> 'rows' @> '[{"phone": "+96170555222"}]'
         and pg_temp.cust((select '#' || order_number from public.orders where id = pg_temp.last_order_id())) -> 'rows' @> '[{"phone": "+96170555222"}]'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff');
      select pg_temp.demo_order(p_phone => '70555111'); select pg_temp.demo_order(p_phone => '70555222')$q$)),
('staff', 'S14-1 customers search: an order number of ANOTHER shop finds nobody here',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where jsonb_array_length(pg_temp.cust((select display_number from public.orders o join public.shops s on s.id = o.shop_id
                                                          where s.slug = 'glow-demo' order by o.order_number limit 1)) -> 'rows') = 0$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('database', 'S14-1 history lines show the FULL phone ("Unlinked 70 555 111"), never "70 ••• 111"',
  pg_temp.sec_check(null, null,
    $q$select 1 where exists (select 1 from public.customer_history h where h.person_id = pg_temp.pa() and h.text = 'Unlinked 70 555 111')
         and not exists (select 1 from public.customer_history h where h.shop_id = pg_temp.demo_id() and h.text like '%•••%')
         and private.local_phone('+9613123456') = '03 123 456'$q$, 'rows',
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
insert into sec_results (who, test, result) values
('server', 'back in stock: refused while the shop''s setting is OFF',
  pg_temp.sec_check(null, null, $q$select pg_temp.wadd()$q$, 'error', 'stock_wait_off',
    p_setup => $q$update public.products set stock = 0 where id = pg_temp.demo_item('Building Blocks Set')$q$)),
('server', 'back in stock: a sold-out item + a Lebanese mobile = saved (+961, language kept)',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.stock_waits w where w.phone = '+96170555111' and w.language = 'ar' and w.expires_at > now() + interval '59 days'$q$, 'rows',
    p_setup => $q$select pg_temp.bis_on(); select pg_temp.wadd('70 555 111')$q$)),
('server', 'back in stock: asking twice = "already on the list", still ONE request',
  pg_temp.sec_check(null, null,
    $q$select 1 where (pg_temp.wadd() ->> 'already')::boolean and (select count(*) from public.stock_waits where phone = '+96170555111') = 1$q$, 'rows',
    p_setup => $q$select pg_temp.bis_on(); select pg_temp.wadd()$q$)),
('server', 'back in stock: refused when the item is IN stock',
  pg_temp.sec_check(null, null, $q$select pg_temp.wadd()$q$, 'error', 'stock_wait_in_stock',
    p_setup => $q$select pg_temp.bis_on(); select pg_temp.restock()$q$)),
('server', 'back in stock: +961 mobiles only (a landline is refused)',
  pg_temp.sec_check(null, null, $q$select pg_temp.wadd('01 345 678')$q$, 'error', 'stock_wait_phone',
    p_setup => $q$select pg_temp.bis_on()$q$)),
('server', 'back in stock: never for Restaurant mode',
  pg_temp.sec_check(null, null,
    $q$select public.stock_wait_add(s.id, (select id from public.products where shop_id = s.id limit 1), null, '70555111', null, 'en', '1.1.1.1')
       from public.shops s where s.slug = 'menu-demo'$q$, 'error', 'stock_wait_off',
    p_setup => $q$update public.shops set back_in_stock_on = true where slug = 'menu-demo'$q$)),
('server', 'back in stock: max 10 new requests per phone per day',
  pg_temp.sec_check(null, null, $q$select pg_temp.wadd()$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.bis_on(); do $d$ begin for i in 1..10 loop perform pg_temp.wadd(); delete from public.stock_waits where shop_id = pg_temp.demo_id(); end loop; end $d$$q$)),
('server', 'back in stock: max 60 per hour per connection (IP), other phones too',
  pg_temp.sec_check(null, null, $q$select pg_temp.wadd('70555999')$q$, 'error', 'rate_limited',
    p_setup => $q$select pg_temp.bis_on(); do $d$ begin for i in 1..60 loop perform pg_temp.wadd('70' || (555000 + i)::text); end loop; end $d$$q$)),
('anon', 'back in stock: the public can''t call it directly (server only)',
  pg_temp.sec_check('anon', null, $q$select public.stock_wait_add(gen_random_uuid(), gen_random_uuid(), null, '70555111', null, 'en', '1.1.1.1')$q$, 'denied')),
('staff', 'back in stock: members can''t call the server function either',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.stock_wait_add(pg_temp.demo_id(), gen_random_uuid(), null, '70555111', null, 'en', '1.1.1.1')$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'back in stock: the requests table is closed (functions only)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003', $q$select * from public.stock_waits$q$, 'denied',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff')$q$)),
('staff', 'back in stock: staff see the item with its waiting customer (not back yet)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (pg_temp.waits() ->> 'on')::boolean and (pg_temp.waits() -> 'groups' -> 0 ->> 'back')::boolean = false
         and pg_temp.waits() -> 'groups' -> 0 -> 'waiting' -> 0 ->> 'phone' = '+96170555111'
         and public.stock_waits_back(pg_temp.demo_id()) = 0$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.bis_on(); select pg_temp.wadd()$q$)),
('staff', 'back in stock: once restocked it shows as BACK (+ the Home / Live count)',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where (pg_temp.waits() -> 'groups' -> 0 ->> 'back')::boolean and public.stock_waits_back(pg_temp.demo_id()) = 2$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.bis_on(); select pg_temp.wadd(); select pg_temp.wadd('70555222'); select pg_temp.restock()$q$)),
('staff', 'back in stock: "Notified" ticks take them off the list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.stock_wait_notified(pg_temp.demo_id(), pg_temp.wait_ids('+96170555111')) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.bis_on(); select pg_temp.wadd(); select pg_temp.restock()$q$)),
('database', 'back in stock: a notified request is kept (who + how), the list is empty',
  pg_temp.sec_check(null, null,
    $q$select 1 from public.stock_waits w where w.notified_how = 'whatsapp' and w.notified_by is not null
        and jsonb_array_length(public.stock_waits_list(pg_temp.demo_id()) -> 'groups') = 0$q$, 'rows',
    p_setup => $q$select pg_temp.bis_on(); select pg_temp.wadd(); select pg_temp.restock(); select pg_temp.as_staff();
      select public.stock_wait_notified(pg_temp.demo_id(), array(select id from public.stock_waits where shop_id = pg_temp.demo_id()))$q$)),
('staff', '"Email them": refused while the item is still sold out',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select public.stock_wait_email(pg_temp.demo_id(), pg_temp.demo_item('Building Blocks Set'), null)$q$, 'error', 'stock_wait_not_back',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.bis_on(); select pg_temp.wadd()$q$)),
('database', '"Email them": ONE outbox email per waiting customer WITH an email account (stock.back), others stay for WhatsApp',
  pg_temp.sec_check(null, null,
    $q$select 1 where (select count(*) from public.notification_outbox n where n.event_type = 'stock.back' and n.recipient = 'test@example.test'
                         and n.order_id is null and n.wait_id is not null) = 1
         and (select count(*) from public.stock_waits where shop_id = pg_temp.demo_id() and notified_at is null) = 1$q$, 'rows',
    p_setup => $q$select pg_temp.demo_order(p_phone => '70555111'); select private.set_order_email(pg_temp.last_order_id(), 'test@example.test');
      select pg_temp.bis_on(); select pg_temp.wadd(); select pg_temp.wadd('70555222');
      update public.stock_waits set account_id = (select id from public.customer_accounts where shop_id = pg_temp.demo_id() and email = 'test@example.test')
       where phone = '+96170555111';
      select pg_temp.restock(); select pg_temp.as_staff();
      select public.stock_wait_email(pg_temp.demo_id(), pg_temp.demo_item('Building Blocks Set'), null)$q$)),
('database', 'back in stock: turning the setting OFF hides the list but KEEPS the requests',
  pg_temp.sec_check(null, null,
    $q$select 1 where (select count(*) from public.stock_waits where shop_id = pg_temp.demo_id()) = 1 and (public.stock_waits_list(pg_temp.demo_id()) ->> 'on')::boolean = false$q$, 'rows',
    p_setup => $q$select pg_temp.bis_on(); select pg_temp.wadd(); select pg_temp.as_staff();
      update public.shops set back_in_stock_on = false where id = pg_temp.demo_id()$q$)),
('staff', 'back in stock: the customer page shows "Waiting for"',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000003',
    $q$select 1 where public.customer_waits(pg_temp.pa()) -> 0 ->> 'name' = 'Building Blocks Set'$q$, 'rows',
    p_setup => $q$select pg_temp.add_member('00000000-0000-4000-8000-000000000003', 'staff'); select pg_temp.demo_order(p_phone => '70555111'); select pg_temp.bis_on(); select pg_temp.wadd()$q$)),
('non-member', 'back in stock: another shop''s member can''t see or tick the list',
  pg_temp.sec_check('authenticated', '00000000-0000-4000-8000-000000000001',
    $q$select public.stock_waits_list(pg_temp.demo_id())$q$, 'error', 'right_missing')),
('owner', 'back in stock: owners turn the setting on (control)',
  pg_temp.sec_check(null, null, $q$select 1 from public.shops where id = pg_temp.demo_id() and back_in_stock_on$q$, 'rows',
    p_setup => $q$select pg_temp.as_owner(); update public.shops set back_in_stock_on = true where id = pg_temp.demo_id()$q$));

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
