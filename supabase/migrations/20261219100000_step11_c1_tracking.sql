-- =====================================================================
-- Step 11 Part C1: order tracking + My orders — the server side
-- =====================================================================
-- 1. Reserved shop addresses: my, orders, track (review / reviews already).
-- 2. orders.track_token: long random secret per order. The tracking page
--    <shop>/track/<token> and the My orders entry <shop>/my/<token> use it.
--    Members can read it (they put the link in the WhatsApp messages).
-- 3. Public rate limits (private.public_hits): per sha256(IP), kept 1 day.
--    track 60 / 10 min · my 60 / 10 min · my_open 20 / hour ·
--    review 30 / 10 min · review_send 10 / hour.
-- 4. Remembered phones (customer_devices): opening a private link saves
--    sha256(device id) for that customer, 90 days. "Forget this phone"
--    deletes it. Never readable by anon / members.
-- 5. Saved addresses (customer_addresses): kept from delivery orders (max 5
--    per customer, the oldest unused goes), edited / removed in My orders.
-- 6. SERVER-ONLY functions (service_role; the app checks the IP first):
--    order_track(token, ip) · my_open(token, device, ip) ·
--    my_orders(shop, device, ip) · my_save_address · my_delete_address ·
--    my_forget(shop, device) · public_hit(kind, ip).
--    They return a FIXED list of fields: never the delivery company's name,
--    the tracking number, costs, phone hashes or other customers' data.
-- =====================================================================

-- 1. Reserved names ------------------------------------------------------
alter table public.shops
  add constraint shops_slug_not_reserved_step11c
  check (slug not in ('my', 'orders', 'track', 'review', 'reviews')) not valid;

-- 2. Tracking token --------------------------------------------------------
alter table public.orders
  add column track_token text not null default encode(extensions.gen_random_bytes(24), 'hex')
    check (track_token ~ '^[0-9a-f]{48}$');
alter table public.orders add constraint orders_track_token_key unique (track_token);

-- 3. Public rate limits ------------------------------------------------------
create table private.public_hits (
  id       bigint generated always as identity primary key,
  kind     text not null check (kind in ('track', 'my', 'my_open', 'review', 'review_send')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  at       timestamptz not null default now()
);
create index public_hits_key_idx on private.public_hits (kind, key_hash, at);
alter table private.public_hits enable row level security;
revoke all on private.public_hits from public, anon, authenticated;

-- Counts one visit; raises 'rate_limited' when the IP went over its limit.
create function private.hit(p_kind text, p_ip text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text := private.upload_hash('ip:' || coalesce(nullif(btrim(p_ip), ''), 'unknown'));
  v_max int;
  v_win interval;
begin
  select m, w into v_max, v_win from (values
    ('track', 60, interval '10 minutes'),
    ('my', 60, interval '10 minutes'),
    ('my_open', 20, interval '1 hour'),
    ('review', 30, interval '10 minutes'),
    ('review_send', 10, interval '1 hour')
  ) as x(k, m, w) where k = p_kind;
  if v_max is null then
    raise exception 'Unknown limit' using errcode = '22023';
  end if;
  if random() < 0.02 then
    delete from private.public_hits where at < now() - interval '1 day';
  end if;
  if (select count(*) from private.public_hits where kind = p_kind and key_hash = v_key and at > now() - v_win) >= v_max then
    raise exception 'rate_limited: Too many tries, please wait a little' using errcode = 'P0001';
  end if;
  insert into private.public_hits (kind, key_hash) values (p_kind, v_key);
end;
$$;

-- For the review page + the review send (SERVER-ONLY).
create function public.public_hit(p_kind text, p_ip text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_kind not in ('review', 'review_send') then
    raise exception 'Unknown limit' using errcode = '22023';
  end if;
  perform private.hit(p_kind, p_ip);
end;
$$;

-- 4. Remembered phones -----------------------------------------------------------
create table public.customer_devices (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  customer_id  uuid not null,
  device_hash  text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '90 days',
  unique (shop_id, device_hash),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
alter table public.customer_devices enable row level security;
revoke all on public.customer_devices from public, anon, authenticated;

-- A device id from the signed cookie: 32–64 hex characters.
create function private.device_key(p_device text)
returns text
language sql immutable set search_path = ''
as $$
  select case when p_device ~ '^[0-9a-f]{32,64}$' then private.upload_hash('device:' || p_device) end
$$;

-- The customer behind a remembered phone (null = unknown / expired / other shop).
create function private.device_customer(p_shop_id uuid, p_device text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.customer_devices
     set last_seen_at = now()
   where shop_id = p_shop_id and device_hash = private.device_key(p_device) and expires_at > now()
  returning customer_id into v_id;
  return v_id;
end;
$$;

-- 5. Saved addresses ----------------------------------------------------------------
create table public.customer_addresses (
  id            uuid primary key default gen_random_uuid(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  customer_id   uuid not null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz not null default now(),
  label         text check (char_length(label) between 1 and 40 and not private.has_html_tag(label)),
  governorate   text check (char_length(governorate) <= 100),
  district      text check (char_length(district) <= 100),
  city          text check (char_length(city) <= 100),
  neighbourhood text check (char_length(neighbourhood) <= 100),
  area_id       uuid references public.shop_delivery_areas (id) on delete set null,
  area_name     text check (char_length(area_name) <= 80),
  street        text check (char_length(street) <= 200),
  building      text check (char_length(building) <= 60),
  floor         text check (char_length(floor) <= 30),
  apartment     text check (char_length(apartment) <= 30),
  details       text check (char_length(details) <= 500),
  landmark      text check (char_length(landmark) <= 120),
  lat           numeric(8, 5),
  lng           numeric(8, 5),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
create index customer_addresses_customer_idx on public.customer_addresses (customer_id, last_used_at desc);
alter table public.customer_addresses enable row level security;
revoke all on public.customer_addresses from public, anon, authenticated;

-- Same address = same city / area / street / building / floor / apartment (case and spaces ignored).
create function private.address_key(p_city text, p_area text, p_street text, p_building text, p_floor text, p_apartment text)
returns text
language sql immutable set search_path = ''
as $$
  select lower(regexp_replace(concat_ws('|', p_city, p_area, p_street, p_building, p_floor, p_apartment), '\s+', ' ', 'g'))
$$;

-- Every delivery order (not table rounds) keeps its address for the customer (max 5).
create function private.remember_address()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if new.method <> 'delivery' or new.customer_id is null or new.table_bill_id is not null then
    return null;
  end if;
  select a.id into v_id from public.customer_addresses a
   where a.customer_id = new.customer_id and a.shop_id = new.shop_id
     and private.address_key(a.city, a.area_name, a.street, a.building, a.floor, a.apartment)
       = private.address_key(new.city, new.area_name, new.street, new.building, new.floor, new.apartment)
   limit 1;
  if v_id is not null then
    update public.customer_addresses
       set last_used_at = now(), details = coalesce(new.details, details), landmark = coalesce(new.landmark, landmark),
           lat = coalesce(new.lat, lat), lng = coalesce(new.lng, lng)
     where id = v_id;
  else
    insert into public.customer_addresses
      (shop_id, customer_id, governorate, district, city, neighbourhood, area_id, area_name, street, building, floor,
       apartment, details, landmark, lat, lng)
    values (new.shop_id, new.customer_id, new.governorate, new.district, new.city, new.neighbourhood, new.area_id,
            new.area_name, new.street, new.building, new.floor, new.apartment, new.details, new.landmark, new.lat, new.lng);
    delete from public.customer_addresses
     where id in (select id from public.customer_addresses
                   where customer_id = new.customer_id and shop_id = new.shop_id
                   order by last_used_at desc offset 5);
  end if;
  return null;
exception when others then
  -- Never block an order because of its address copy.
  return null;
end;
$$;
create trigger orders_remember_address
  after insert on public.orders
  for each row execute function private.remember_address();

-- ---------------------------------------------------------------------
-- 6. What the customer may see of one order (the FIXED list of fields)
-- ---------------------------------------------------------------------
create function private.track_view(o public.orders)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s        public.shops%rowtype;
  v_dep    numeric := case when o.deposit_status = 'paid' then o.deposit_amount else 0 end;
  v_driver_name  text;
  v_driver_phone text;
  v_courier text;
  v_review text;
begin
  select * into s from public.shops where id = o.shop_id;
  -- Who brings it: a company (never named) or the shop's own driver.
  v_courier := case
    when o.method <> 'delivery' then null
    when o.driver_id is not null then 'own'
    when o.company_id is not null or exists (select 1 from public.order_handovers h where h.id = o.handover_id and h.kind = 'company') then 'company'
    when s.delivery_by in ('company', 'own') then s.delivery_by
  end;
  if o.driver_id is not null and o.stage = 'out_for_delivery' then
    select split_part(btrim(d.name), ' ', 1), d.phone into v_driver_name, v_driver_phone from public.delivery_drivers d where d.id = o.driver_id;
  end if;
  if o.status = 'paid' and s.reviews_on and coalesce(o.stage, '') <> 'returned' then
    select token into v_review from public.order_review_tokens where order_id = o.id;
    if v_review is null then
      insert into public.order_review_tokens (shop_id, order_id) values (o.shop_id, o.id)
      on conflict (order_id) do nothing
      returning token into v_review;
    end if;
  end if;
  return jsonb_build_object(
    'id', o.id,
    'shop_id', o.shop_id,
    'number', o.display_number,
    'created_at', o.created_at,
    'status', o.status,
    'stage', o.stage,
    'stage_at', o.stage_at,
    'method', o.method,
    'language', o.customer_language,
    'first_name', (select split_part(btrim(c.name), ' ', 1) from public.customers c where c.id = o.customer_id),
    'courier', v_courier,
    'driver', case when v_driver_name is not null then jsonb_build_object('name', v_driver_name, 'phone', v_driver_phone) end,
    'payment', o.payment_method,
    'whish', case when o.payment_method = 'whish' then jsonb_build_object(
        'status', o.whish_status, 'due_at', o.whish_due_at, 'proofs', cardinality(o.whish_proofs),
        'name', s.whish_name, 'number', s.whish_number) end,
    'deposit', jsonb_build_object('status', o.deposit_status, 'amount', o.deposit_amount),
    'to_pay', case when o.status = 'paid' then 0 else greatest(0, o.total - v_dep) end,
    'fulfil_date', o.fulfil_date,
    'fulfil_time', o.fulfil_time,
    'subtotal', o.subtotal,
    'discount', o.discount,
    'delivery_fee', o.delivery_fee,
    'extra_fees', o.extra_fees,
    'tva', case when o.tva_amount > 0 then jsonb_build_object(
        'rate', o.tva_rate, 'included', o.tva_included, 'amount', o.tva_amount, 'added', o.tva_added) end,
    'total', o.total,
    'address', case when o.method = 'delivery' then jsonb_build_object(
        'governorate', o.governorate, 'district', o.district, 'city', o.city, 'neighbourhood', o.neighbourhood,
        'area_name', o.area_name, 'street', o.street, 'building', o.building, 'floor', o.floor,
        'apartment', o.apartment, 'details', o.details, 'landmark', o.landmark) end,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                'total', round(i.unit_price * i.quantity, 2), 'photo', i.photo,
                'product_id', i.product_id, 'variant_id', i.variant_id)
              order by i.created_at), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id),
    'review_token', v_review,
    'returned', o.stage = 'returned',
    'cancelled', o.status in ('cancelled', 'refused')
  );
end;
$$;

-- The tracking page (SERVER-ONLY): null = no such order (or a table round).
create function public.order_track(p_token text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype;
begin
  perform private.hit('track', p_ip);
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then
    return null;
  end if;
  select * into o from public.orders where track_token = p_token and table_bill_id is null;
  if not found or not exists (select 1 from public.shops where id = o.shop_id and is_active) then
    return null;
  end if;
  return private.track_view(o);
end;
$$;

-- Open My orders from a private link (SERVER-ONLY): remembers this phone 90 days.
create function public.my_open(p_token text, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o     public.orders%rowtype;
  v_key text := private.device_key(p_device);
begin
  perform private.hit('my_open', p_ip);
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' or v_key is null then
    return null;
  end if;
  select * into o from public.orders where track_token = p_token;
  if not found or o.customer_id is null or not exists (select 1 from public.shops where id = o.shop_id and is_active) then
    return null;
  end if;
  insert into public.customer_devices (shop_id, customer_id, device_hash)
  values (o.shop_id, o.customer_id, v_key)
  on conflict (shop_id, device_hash) do update
     set customer_id = excluded.customer_id, last_seen_at = now(), expires_at = now() + interval '90 days';
  return jsonb_build_object('shop_id', o.shop_id);
end;
$$;

-- My orders (SERVER-ONLY): null = this phone isn't remembered for this shop.
create function public.my_orders(p_shop_id uuid, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid;
  c          public.customers%rowtype;
begin
  perform private.hit('my', p_ip);
  v_customer := private.device_customer(p_shop_id, p_device);
  if v_customer is null then
    return null;
  end if;
  select * into c from public.customers where id = v_customer;
  return jsonb_build_object(
    'first_name', split_part(btrim(c.name), ' ', 1),
    'phone_end', right(c.phone, 3),
    'orders', (select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select o.created_at as at, jsonb_build_object(
          'number', o.display_number,
          'created_at', o.created_at,
          'method', o.method,
          'table', (select t.name from public.table_bills b join public.shop_tables t on t.id = b.table_id where b.id = o.table_bill_id),
          'status', o.status,
          'stage', o.stage,
          'total', o.total,
          'track_token', case when o.table_bill_id is null then o.track_token end,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.product_reviews r where r.order_id = o.id)
        ) as v
        from public.orders o
        where o.customer_id = v_customer and o.shop_id = p_shop_id
          and not (o.status = 'cancelled' and o.kitchen_state = 'held')
        order by o.created_at desc
        limit 50) x),
    'addresses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'label', a.label, 'governorate', a.governorate, 'district', a.district, 'city', a.city,
        'neighbourhood', a.neighbourhood, 'area_name', a.area_name, 'street', a.street, 'building', a.building,
        'floor', a.floor, 'apartment', a.apartment, 'details', a.details, 'landmark', a.landmark)
        order by a.last_used_at desc), '[]'::jsonb)
      from public.customer_addresses a where a.customer_id = v_customer and a.shop_id = p_shop_id)
  );
end;
$$;

-- Edit one saved address (SERVER-ONLY; only the remembered customer's own).
create function public.my_save_address(p_shop_id uuid, p_device text, p_address_id uuid, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid := private.device_customer(p_shop_id, p_device);
  v_text     text;
  k          text;
begin
  if v_customer is null then
    raise exception 'my_gone: Open your private link again' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Bad address' using errcode = '22023';
  end if;
  foreach k in array array['label', 'city', 'street', 'building', 'floor', 'apartment', 'details', 'landmark'] loop
    v_text := p_data ->> k;
    if v_text is not null and private.has_html_tag(v_text) then
      raise exception 'Bad address' using errcode = '22023';
    end if;
  end loop;
  update public.customer_addresses
     set label     = nullif(btrim(p_data ->> 'label'), ''),
         city      = coalesce(nullif(btrim(p_data ->> 'city'), ''), city),
         street    = nullif(btrim(p_data ->> 'street'), ''),
         building  = nullif(btrim(p_data ->> 'building'), ''),
         floor     = nullif(btrim(p_data ->> 'floor'), ''),
         apartment = nullif(btrim(p_data ->> 'apartment'), ''),
         details   = nullif(btrim(p_data ->> 'details'), ''),
         landmark  = nullif(btrim(p_data ->> 'landmark'), '')
   where id = p_address_id and customer_id = v_customer and shop_id = p_shop_id;
  if not found then
    raise exception 'Address not found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', p_address_id);
end;
$$;

create function public.my_delete_address(p_shop_id uuid, p_device text, p_address_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid := private.device_customer(p_shop_id, p_device);
begin
  if v_customer is null then
    raise exception 'my_gone: Open your private link again' using errcode = 'P0001';
  end if;
  delete from public.customer_addresses where id = p_address_id and customer_id = v_customer and shop_id = p_shop_id;
end;
$$;

-- "Forget this phone" (SERVER-ONLY).
create function public.my_forget(p_shop_id uuid, p_device text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.customer_devices where shop_id = p_shop_id and device_hash = private.device_key(p_device);
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Permissions: the new functions are SERVER-ONLY
-- ---------------------------------------------------------------------
revoke all on function private.hit(text, text), private.device_key(text), private.device_customer(uuid, text),
  private.address_key(text, text, text, text, text, text), private.remember_address(), private.track_view(public.orders)
  from public, anon, authenticated;
revoke all on function public.public_hit(text, text), public.order_track(text, text), public.my_open(text, text, text),
  public.my_orders(uuid, text, text), public.my_save_address(uuid, text, uuid, jsonb),
  public.my_delete_address(uuid, text, uuid), public.my_forget(uuid, text)
  from public, anon, authenticated;
grant execute on function public.public_hit(text, text), public.order_track(text, text), public.my_open(text, text, text),
  public.my_orders(uuid, text, text), public.my_save_address(uuid, text, uuid, jsonb),
  public.my_delete_address(uuid, text, uuid), public.my_forget(uuid, text)
  to service_role;

-- ---------------------------------------------------------------------
-- 8. Saved addresses from past delivery orders (LAST: no ALTER on orders after this)
-- ---------------------------------------------------------------------
insert into public.customer_addresses
  (shop_id, customer_id, governorate, district, city, neighbourhood, area_id, area_name, street, building, floor,
   apartment, details, landmark, lat, lng, created_at, last_used_at)
select distinct on (o.customer_id, private.address_key(o.city, o.area_name, o.street, o.building, o.floor, o.apartment))
       o.shop_id, o.customer_id, o.governorate, o.district, o.city, o.neighbourhood, o.area_id, o.area_name, o.street,
       o.building, o.floor, o.apartment, o.details, o.landmark, o.lat, o.lng, o.created_at, o.created_at
  from public.orders o
 where o.method = 'delivery' and o.customer_id is not null and o.table_bill_id is null
 order by o.customer_id, private.address_key(o.city, o.area_name, o.street, o.building, o.floor, o.apartment), o.created_at desc;
delete from public.customer_addresses
 where id in (select id from (select id, row_number() over (partition by customer_id order by last_used_at desc) as n
                                from public.customer_addresses) r where r.n > 5);
