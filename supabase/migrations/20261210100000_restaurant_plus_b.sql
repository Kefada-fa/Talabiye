-- =====================================================================
-- STEP 10b+ — RESTAURANT PLUS, PART B: tables + open table bill
--   1. Tables (shop_tables): name, seats, zone, shown/hidden, order and a
--      QR code (plain text, MEMBERS only — needed to reprint; "New code"
--      replaces it and the old sticker stops working).
--   2. Open table bill (table_bills): the first round from a table opens
--      it, later rounds join it, staff close it (cash / card / Whish) →
--      every round paid. Service % + its TVA are kept on the bill.
--   3. One bill + one DEVICE per table session: the browser's random
--      device id is only ever stored HASHED (table_bill_devices); the first
--      round from each device waits for a staff OK ("held") when
--      table_ok_first is on. Held rounds expire (table_hold_minutes).
--      Limits: 1 waiting round per device, 2 per table, N rounds per table
--      per 10 minutes. Blocked devices (blocked_devices) and a shop-wide
--      "Pause table ordering" switch.
--   4. Staff edit everything on dine-in orders (lines, add-ons, leave-out,
--      notes, quantities, add items, cancel lines, move a round / a whole
--      bill / merge bills, the table of typed-table orders); owners only:
--      line prices and reopening a closed bill (same day). Every edit fixes
--      stock, totals, TVA and service, and writes table_bill_history.
--   5. place_order v6 (same signature): table rounds (p_extras.table_code
--      + device), name / phone optional at the table.
-- The device hash never reaches customers (only members can read it).
-- Run it in the Supabase SQL Editor, then supabase/tests/security_test.sql.
-- =====================================================================


-- =====================================================================
-- 1. SETTINGS (shop_restaurant_settings)
-- =====================================================================
alter table public.shop_restaurant_settings
  add column table_ok_first        boolean not null default true,     -- first round per device needs a staff OK
  add column table_rounds_max      smallint not null default 3 check (table_rounds_max between 1 and 20),     -- per table per 10 min
  add column table_idle_hours      smallint not null default 3 check (table_idle_hours between 1 and 12),
  add column table_hold_minutes    smallint not null default 15 check (table_hold_minutes between 5 and 60),
  add column service_pct           numeric(4,2) not null default 0 check (service_pct between 0 and 25),
  add column table_ordering_paused boolean not null default false;   -- members switch it (function)
-- Owners change the rules directly (RLS = owners); the pause is a member function.
grant update (table_ok_first, table_rounds_max, table_idle_hours, table_hold_minutes, service_pct)
  on public.shop_restaurant_settings to authenticated;


-- =====================================================================
-- 2. TABLES, BILLS, DEVICES, BLOCKS, HISTORY
-- =====================================================================
create table public.shop_tables (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  shop_id    uuid not null references public.shops (id) on delete cascade,
  name       text not null check (name ~ '^[A-Z0-9]{1,20}$'),      -- what orders keep as table_number
  seats      smallint check (seats between 1 and 50),
  zone       text check (char_length(zone) between 1 and 30 and not private.has_html_tag(zone)),
  visible    boolean not null default true,
  position   integer not null default 0,
  code       text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  waiter_called_at timestamptz,                                      -- "Call waiter" (also before the first round)
  unique (id, shop_id)
);
create unique index shop_tables_name_key on public.shop_tables (shop_id, name);

create table public.table_bills (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references public.shops (id) on delete cascade,
  table_id         uuid not null,
  status           text not null default 'open' check (status in ('open', 'closed', 'cancelled')),
  check_number     integer not null check (check_number > 0),
  opened_at        timestamptz not null default now(),
  closed_at        timestamptz,
  closed_by        uuid,
  paid_with        text check (paid_with in ('cash', 'card', 'whish')),
  service_pct      numeric(4,2) not null default 0 check (service_pct between 0 and 25),
  service_amount   numeric(10,2) not null default 0 check (service_amount >= 0),
  service_tva      numeric(10,2) not null default 0 check (service_tva >= 0),
  tva_rate         numeric(5,2) check (tva_rate between 0 and 30),      -- TVA when the bill opened (null = off)
  tva_included     boolean,
  bill_asked_at    timestamptz,
  receipt_phone    text,                                                 -- "get your bill on WhatsApp" (optional)
  last_activity_at timestamptz not null default now(),
  reopened_at      timestamptz,
  reopen_reason    text check (char_length(reopen_reason) <= 300),
  merged_into      uuid,
  unique (id, shop_id),
  unique (shop_id, check_number),
  foreign key (table_id, shop_id) references public.shop_tables (id, shop_id),
  constraint table_bills_closed check (status <> 'closed' or (closed_at is not null and paid_with is not null))
);
create unique index table_bills_one_open on public.table_bills (table_id) where status = 'open';
create index table_bills_shop_idx on public.table_bills (shop_id, status, opened_at);

create table public.table_bill_devices (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  bill_id      uuid not null,
  device_hash  text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  status       text not null default 'waiting' check (status in ('waiting', 'approved')),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  approved_at  timestamptz,
  approved_by  uuid,
  unique (bill_id, device_hash),
  foreign key (bill_id, shop_id) references public.table_bills (id, shop_id) on delete cascade
);
create index table_bill_devices_hash_idx on public.table_bill_devices (shop_id, device_hash);

create table public.blocked_devices (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  device_hash  text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  reason       text not null check (char_length(trim(reason)) between 1 and 300),
  order_id     uuid,
  blocked_at   timestamptz not null default now(),
  blocked_by   uuid,
  unblocked_at timestamptz,
  unblocked_by uuid
);
create unique index blocked_devices_active on public.blocked_devices (shop_id, device_hash) where unblocked_at is null;

create table public.table_bill_history (
  id            uuid primary key default gen_random_uuid(),
  at            timestamptz not null default now(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  bill_id       uuid not null,
  order_id      uuid,
  actor_user_id uuid,
  actor_label   text not null check (char_length(actor_label) between 1 and 40),
  action        text not null check (char_length(action) between 1 and 60),
  before_text   text check (char_length(before_text) <= 500),
  after_text    text check (char_length(after_text) <= 500),
  reason        text check (char_length(reason) <= 500),
  foreign key (bill_id, shop_id) references public.table_bills (id, shop_id) on delete cascade
);
create index table_bill_history_bill_idx on public.table_bill_history (bill_id, at);


-- =====================================================================
-- 3. ORDERS: table rounds
-- =====================================================================
-- At a table, name and phone are optional: a round may have no customer.
alter table public.orders alter column customer_id drop not null;
alter table public.orders
  add column table_bill_id       uuid,
  add column round_no            smallint check (round_no between 1 and 500),
  add column device_hash         text check (device_hash ~ '^[0-9a-f]{64}$'),   -- members only, never customers
  add column guest_name          text check (char_length(guest_name) between 1 and 40 and not private.has_html_tag(guest_name)),
  add column kitchen_changed_at  timestamptz,
  add column kitchen_change_note text check (char_length(kitchen_change_note) <= 300),
  add constraint orders_customer_or_table check (customer_id is not null or table_bill_id is not null),
  add constraint orders_bill_fk foreign key (table_bill_id, shop_id) references public.table_bills (id, shop_id),
  add constraint orders_bill_dine_in check (table_bill_id is null or (method = 'dine_in' and round_no is not null));
create index orders_table_bill_idx on public.orders (table_bill_id) where table_bill_id is not null;
-- 'held' = a table round waiting for a staff OK (not on the kitchen screen yet).
alter table public.orders drop constraint orders_kitchen_state_check;
alter table public.orders add constraint orders_kitchen_state_check
  check (kitchen_state in ('held', 'new', 'preparing', 'ready', 'done'));

-- Stock history: edits of table orders.
alter table public.stock_changes drop constraint stock_changes_reason_check;
alter table public.stock_changes add constraint stock_changes_reason_check
  check (reason in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit'));
-- (the stock log keeps the new reason)
create or replace function private.log_stock_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason   text := coalesce(nullif(current_setting('app.stock_reason', true), ''), 'edit');
  v_order    uuid := nullif(current_setting('app.stock_order_id', true), '')::uuid;
  v_old      integer := case when tg_op = 'UPDATE' then old.stock end;
  v_product  uuid;
  v_variant  uuid;
  v_label    text;
begin
  if tg_op = 'UPDATE' and old.stock is not distinct from new.stock then
    return null;
  end if;
  if tg_op = 'INSERT' and new.stock is null then
    return null;
  end if;
  if v_reason not in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit') then
    v_reason := 'edit';
  end if;

  if tg_table_name = 'product_variants' then
    v_product := new.product_id;
    v_variant := new.id;
    select string_agg(t.name || ': ' || ov.value, ' / ' order by t.position) into v_label
    from public.product_option_values ov
    join public.product_option_types t on t.id = ov.option_type_id
    where ov.id in (new.value1_id, new.value2_id);
    v_label := coalesce(v_label, new.label);
  else
    v_product := new.id;
  end if;

  insert into public.stock_changes
    (shop_id, product_id, variant_id, option_label, stock_from, stock_to, change, reason, user_id, order_id)
  values
    (new.shop_id, v_product, v_variant, v_label, v_old, new.stock, new.stock - v_old, v_reason,
     (select auth.uid()), case when v_reason like 'order_%' then v_order end);
  return null;
end;
$$;


-- Delivery outcomes are about deliveries: never for dine-in / no customer.
create or replace function private.record_delivery_outcome()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_phone text;
begin
  if new.method = 'dine_in' or new.customer_id is null then
    delete from public.delivery_outcomes d where d.order_id = new.id;
    return new;
  end if;
  if new.status in ('paid', 'refused') then
    select c.phone into v_phone
    from public.customers c
    where c.id = new.customer_id;

    insert into public.delivery_outcomes (phone_hash, shop_id, order_id, outcome)
    values (private.phone_hash(v_phone), new.shop_id, new.id,
            case new.status when 'paid' then 'delivered' else 'refused' end)
    on conflict (order_id)
      do update set outcome = excluded.outcome, phone_hash = excluded.phone_hash;
  else
    delete from public.delivery_outcomes d where d.order_id = new.id;
  end if;
  return new;
end;
$$;


-- =====================================================================
-- 4. ROW LEVEL SECURITY + GRANTS (read: members; write: functions only)
-- =====================================================================
alter table public.shop_tables        enable row level security;
alter table public.table_bills        enable row level security;
alter table public.table_bill_devices enable row level security;
alter table public.blocked_devices    enable row level security;
alter table public.table_bill_history enable row level security;

create policy "Members can view their tables" on public.shop_tables
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members can view their table bills" on public.table_bills
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members can view their table devices" on public.table_bill_devices
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members can view their blocked devices" on public.blocked_devices
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members can view their table bill history" on public.table_bill_history
  for select to authenticated using (private.is_shop_member(shop_id));

revoke all on public.shop_tables, public.table_bills, public.table_bill_devices, public.blocked_devices, public.table_bill_history
  from public, anon, authenticated;
grant select on public.shop_tables, public.table_bills, public.table_bill_devices, public.blocked_devices, public.table_bill_history
  to authenticated;
grant all on public.shop_tables, public.table_bills, public.table_bill_devices, public.blocked_devices, public.table_bill_history
  to service_role;


-- =====================================================================
-- 5. HELPERS (private)
-- =====================================================================
-- The browser's random device id (32 hex) → its SHA-256 (all we store).
create function private.device_hash(p text)
returns text
language sql immutable set search_path = ''
as $$
  select case when p ~ '^[0-9a-f]{32}$' then encode(extensions.digest(p, 'sha256'), 'hex') end
$$;

-- Who did it, for history rows.
create function private.actor_label()
returns text
language sql stable set search_path = ''
as $$ select case when (select auth.uid()) is not null then 'Shop' else 'System' end $$;

create function private.bill_history(p_bill uuid, p_order uuid, p_action text, p_before text, p_after text, p_reason text, p_label text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.table_bill_history (shop_id, bill_id, order_id, actor_user_id, actor_label, action, before_text, after_text, reason)
  select b.shop_id, b.id, p_order, (select auth.uid()), coalesce(p_label, private.actor_label()),
         left(p_action, 60), left(p_before, 500), left(p_after, 500), left(nullif(trim(coalesce(p_reason, '')), ''), 500)
  from public.table_bills b where b.id = p_bill;
end;
$$;

-- A round already in the kitchen that staff change: "Changed" + what.
create function private.kitchen_changed(p_order uuid, p_note text)
returns void
language sql security definer set search_path = ''
as $$
  update public.orders
     set kitchen_changed_at = now(),
         kitchen_change_note = left(concat_ws(' · ', kitchen_change_note, p_note), 300)
   where id = p_order and kitchen_state in ('new', 'preparing', 'ready');
$$;

-- One round's totals again: each line's TVA (the round's own TVA snapshot),
-- subtotal, TVA, total (the total check runs at commit).
create function private.recalc_round(p_order uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype;
  v_sub   numeric(10,2);
  v_items numeric(10,2);
  v_tva   numeric(10,2);
begin
  select * into o from public.orders where id = p_order;
  if not found then
    return;
  end if;
  update public.order_items i
     set tva_amount = case when o.tva_rate is not null and not i.tva_exempt
                           then private.tva_part(i.unit_price * i.quantity, o.tva_rate, o.tva_included) else 0 end
   where i.order_id = o.id;
  select coalesce(sum(i.unit_price * i.quantity), 0), coalesce(sum(i.tva_amount), 0)
    into v_sub, v_items
  from public.order_items i where i.order_id = o.id;
  v_tva := case when o.tva_rate is null then 0
                else v_items
                     + case when o.tva_on_delivery then private.tva_part(o.delivery_fee, o.tva_rate, o.tva_included) else 0 end
                     + private.tva_part(private.extra_fees_total(o.extra_fees), o.tva_rate, o.tva_included) end;
  update public.orders
     set subtotal   = v_sub,
         tva_items  = case when o.tva_rate is null then 0 else v_items end,
         tva_amount = v_tva,
         tva_added  = case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end,
         total      = v_sub - o.discount + o.delivery_fee + private.extra_fees_total(o.extra_fees)
                      + case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end
   where id = o.id;
end;
$$;

-- The bill's service charge (+ its TVA) again; an empty bill is cancelled
-- (frees the table).
create function private.recalc_bill(p_bill uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b     public.table_bills%rowtype;
  v_sub numeric(10,2);
  v_svc numeric(10,2);
begin
  select * into b from public.table_bills where id = p_bill;
  if not found then
    return;
  end if;
  select coalesce(sum(o.subtotal - o.discount), 0) into v_sub
  from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
  v_svc := round(v_sub * b.service_pct / 100, 2);
  update public.table_bills
     set service_amount   = v_svc,
         service_tva      = case when b.tva_rate is not null then private.tva_part(v_svc, b.tva_rate, b.tva_included) else 0 end,
         last_activity_at = now(),
         status           = case when b.status = 'open'
                                  and not exists (select 1 from public.orders o
                                                  where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused'))
                                 then 'cancelled' else b.status end
   where id = b.id;
end;
$$;

-- A new open bill on a table (check numbers per shop, one at a time).
create function private.open_bill(p_shop uuid, p_table uuid, p_tva_rate numeric, p_tva_included boolean)
returns public.table_bills
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('table_bill:' || p_shop::text, 0));
  insert into public.table_bills (shop_id, table_id, check_number, service_pct, tva_rate, tva_included)
  values (p_shop, p_table,
          coalesce((select max(check_number) from public.table_bills where shop_id = p_shop), 0) + 1,
          coalesce((select r.service_pct from public.shop_restaurant_settings r where r.shop_id = p_shop), 0),
          p_tva_rate, p_tva_included)
  returning * into b;
  return b;
end;
$$;

-- Rounds still "Needs OK" after the shop's hold minutes are cancelled
-- (stock back by the status trigger); an emptied bill frees the table.
create function private.expire_held_rounds(p_shop uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r   record;
  v_n integer := 0;
  v_m integer := coalesce((select table_hold_minutes from public.shop_restaurant_settings where shop_id = p_shop), 15);
begin
  for r in
    select o.id, o.table_bill_id from public.orders o
    where o.shop_id = p_shop and o.kitchen_state = 'held' and o.status = 'unconfirmed'
      and o.created_at < now() - make_interval(mins => v_m)
    for update
  loop
    update public.orders set status = 'cancelled', cancel_reason = 'Not confirmed in time', kitchen_state = null where id = r.id;
    perform private.bill_history(r.table_bill_id, r.id, 'Round expired', null, null, 'Not confirmed in time', 'System');
    perform private.recalc_bill(r.table_bill_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- Loads a bill, locked, for a MEMBER of its shop.
create function private.member_bill_for_update(p_bill uuid)
returns public.table_bills
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype;
begin
  select * into b from public.table_bills where id = p_bill for update;
  if not found or not private.is_shop_member(b.shop_id) then
    raise exception 'Bill not found' using errcode = '42501';
  end if;
  return b;
end;
$$;

-- "2 × Fries (Large) + Cheese, NO onions" — for history rows.
create function private.line_text(i public.order_items)
returns text
language sql immutable set search_path = ''
as $$
  select i.quantity || ' × ' || i.name || coalesce(' (' || i.option_label || ')', '')
         || coalesce(' + ' || (select string_agg(a ->> 'name', ', ') from jsonb_array_elements(coalesce(i.addons, '[]'::jsonb)) a), '')
         || coalesce(', NO ' || (select string_agg(r #>> '{}', ', ') from jsonb_array_elements(coalesce(i.removals, '[]'::jsonb)) r), '')
         || coalesce(' — ' || i.kitchen_note, '')
         || ' @ $' || to_char(i.unit_price, 'FM999999990.00')
$$;

-- Stock for one line (+ = take, − = give back), with the stock history reason.
create function private.line_stock(p_item public.order_items, p_delta integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_delta = 0 or p_item.product_id is null then
    return;
  end if;
  perform set_config('app.stock_reason', 'order_edit', true);
  perform set_config('app.stock_order_id', p_item.order_id::text, true);
  if p_item.variant_id is not null then
    if exists (select 1 from public.product_variants where id = p_item.variant_id and stock < p_delta) then
      raise exception 'Not enough stock for %', p_item.name using errcode = 'P0001';
    end if;
    update public.product_variants set stock = stock - p_delta where id = p_item.variant_id and stock is not null;
  else
    if exists (select 1 from public.products where id = p_item.product_id and stock < p_delta) then
      raise exception 'Not enough stock for %', p_item.name using errcode = 'P0001';
    end if;
    update public.products set stock = stock - p_delta where id = p_item.product_id and stock is not null;
  end if;
  perform set_config('app.stock_reason', '', true);
  perform set_config('app.stock_order_id', '', true);
end;
$$;

revoke all on function private.device_hash(text), private.actor_label(),
  private.bill_history(uuid, uuid, text, text, text, text, text), private.kitchen_changed(uuid, text),
  private.recalc_round(uuid), private.recalc_bill(uuid), private.open_bill(uuid, uuid, numeric, boolean),
  private.expire_held_rounds(uuid), private.member_bill_for_update(uuid), private.line_text(public.order_items),
  private.line_stock(public.order_items, integer)
  from public, anon, authenticated;
grant execute on function private.device_hash(text) to service_role;


-- =====================================================================
-- 6. place_order v6 (same signature)
-- =====================================================================
create or replace function public.place_order(
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,      -- 'pickup' | 'delivery' | 'dine_in'
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,     -- [{"product_id", "variant_id", "quantity", "expected_price",
                                --   "choices": {"addons": [{"group_id", "option_id"}], "removals": ["Onions"],
                                --               "note": "…", "deal": [{"step_id", "product_id"}]}}]
  p_policy_accepted  boolean,
  p_extras           jsonb default '{}'::jsonb   -- {gift_wrap, gift_message, day, landmark, language,
                                                  --  slot: {day, time} | null, table, table_token,
                                                  --  area_id, building, floor, apartment, lat, lng,
                                                  --  table_code, device, bill_id  (a round from a table)}
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c_max_qty_per_item     constant integer := 99;
  c_max_entries          constant integer := 30;
  c_max_shop_per_hour    constant integer := 25;
  c_max_unconfirmed      constant integer := 3;
  c_max_phone_per_24h    constant integer := 4;
  c_uuid                 constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  v_shop        public.shops%rowtype;
  v_rs          public.shop_restaurant_settings%rowtype;
  v_rest        boolean := false;   -- Restaurant mode on
  v_hours_rule  boolean := false;   -- orders only while open
  v_timing      boolean := false;   -- ASAP / time slots instead of "delivery day"
  v_can_later   boolean := false;
  v_open        boolean := true;
  v_slot        jsonb;
  v_time        time;
  v_at          timestamptz := now();   -- when the food is wanted (checks item hours / sold out)
  v_lead        integer;
  v_table       text;
  v_area_on     boolean := false;   -- delivery to one of the shop's own areas
  v_area_id     uuid;
  v_area_name   text;
  v_area_fee    numeric(10,2);
  v_area_min    numeric(10,2);
  v_area_free   numeric(10,2);
  v_area_extra  smallint;
  v_building    text;
  v_floor       text;
  v_apartment   text;
  v_lat         numeric;
  v_lng         numeric;
  v_min         numeric(10,2);
  v_extras      jsonb := coalesce(p_extras, '{}'::jsonb);
  v_gift_wrap   boolean := false;
  v_gift_msg    text;
  v_gift_fee    numeric(10,2) := 0;
  v_fees        jsonb := '[]'::jsonb;
  v_day         date;
  v_today       date := (now() at time zone 'Asia/Beirut')::date;
  v_hour        integer := extract(hour from now() at time zone 'Asia/Beirut')::integer;
  v_landmark    text;
  v_lang        text;
  v_day_word    text;
  v_name        text;
  v_phone       text;
  v_method      text := lower(trim(coalesce(p_method, '')));
  v_gov         text;
  v_district    text;
  v_city        text;
  v_neigh       text;
  v_street      text;
  v_details     text;
  v_notes       text;
  v_gov_fee     numeric(10,2);
  v_item        record;
  v_product     public.products%rowtype;
  v_variant     public.product_variants%rowtype;
  v_option      text;
  v_available   integer;
  v_list        numeric(10,2);
  v_unit        numeric(10,2);
  v_photo       text;
  v_base        jsonb := '{}'::jsonb;   -- "product:variant" → name, prices, photo… (checked once)
  v_b           jsonb;
  v_e           record;                 -- one cart line (with its index)
  v_c           jsonb;                  -- its choices
  v_iname       text;
  v_extra       numeric(10,2);
  v_extra_cost  numeric(10,2);
  v_has_cost    boolean;
  v_addons      jsonb;
  v_removals    jsonb;
  v_note        text;
  v_dealsnap    jsonb;
  v_g           record;
  v_pick        record;
  v_step        record;
  v_di          record;
  v_p2          public.products%rowtype;
  v_cnt         integer;
  v_lines       jsonb := '[]'::jsonb;
  v_problems    jsonb := '[]'::jsonb;
  v_messages    text[] := '{}';
  v_changes     jsonb := '[]'::jsonb;
  v_change_msgs text[] := '{}';
  v_subtotal    numeric(10,2) := 0;
  v_pieces      integer := 0;
  v_fee         numeric(10,2) := 0;
  v_free        boolean := false;
  v_customer_id uuid;
  v_order       public.orders%rowtype;
  v_line        jsonb;
  v_receipt     jsonb := '[]'::jsonb;
  v_tva_on      boolean := false;   -- TVA (shops.tva_*), worked out per line
  v_line_tva    numeric(10,2);
  v_tva_items   numeric(10,2) := 0; -- TVA on the item lines only
  v_tva         numeric(10,2) := 0; -- all TVA (lines + delivery + extra fees)
  v_tva_added   numeric(10,2) := 0; -- added on top of the prices (0 when included)
  v_tmode       boolean := false;   -- a round from a table (QR link) or added by staff
  v_staff       boolean := false;   -- staff adding items (table_add_items)
  v_tbl         public.shop_tables%rowtype;
  v_bill        public.table_bills%rowtype;
  v_dev         text;               -- the device's HASH (never returned)
  v_dev_row     public.table_bill_devices%rowtype;
  v_held        boolean := false;   -- waits for a staff OK
  v_round       integer;
  v_guest       text;
begin
  -- ---- 1. Shop ---------------------------------------------------------
  select * into v_shop
  from public.shops s
  where s.slug = lower(trim(p_shop_slug)) and s.is_active;
  if not found then
    raise exception 'Shop not found';
  end if;

  select * into v_rs from public.shop_restaurant_settings r where r.shop_id = v_shop.id;
  v_rest := found and v_rs.restaurant_on;

  -- ---- 1a. A round from a table (QR link), or staff adding items ----------
  if jsonb_typeof(p_extras) = 'object' and nullif(trim(coalesce(p_extras ->> 'table_code', '')), '') is not null then
    v_tmode  := true;
    v_method := 'dine_in';
    -- Staff path: only from table_add_items (it sets app.staff_round).
    v_staff := coalesce(v_extras ->> 'staff_table', '') <> ''
               and coalesce(current_setting('app.staff_round', true), '') = v_extras ->> 'staff_table';
    select * into v_tbl from public.shop_tables t
    where t.shop_id = v_shop.id and t.code = trim(v_extras ->> 'table_code') and (t.visible or v_staff);
    if not found or not (v_rest and v_rs.dine_in_on) then
      perform private.refuse_order('table_code_invalid');
    end if;
    -- Not at a table: gifts, delivery day, time slots, a typed table.
    v_extras := v_extras - 'slot' - 'day' - 'gift_wrap' - 'gift_message' - 'landmark' - 'table';

    if not v_staff then
      perform private.expire_held_rounds(v_shop.id);
      if v_rs.table_ordering_paused then
        perform private.refuse_order('table_paused');
      end if;
      v_dev := private.device_hash(v_extras ->> 'device');
      if v_dev is null then
        perform private.refuse_order('table_session_ended');
      end if;
      if exists (select 1 from public.blocked_devices bd
                 where bd.shop_id = v_shop.id and bd.device_hash = v_dev and bd.unblocked_at is null) then
        perform private.refuse_order('device_blocked');
      end if;
      if coalesce(v_extras ->> 'bill_id', '') <> '' then
        -- This session already sent a round: ONLY that bill, while it is
        -- open, for this device, not idle. (The bill may have moved table.)
        if (v_extras ->> 'bill_id') !~* c_uuid then
          perform private.refuse_order('table_session_ended');
        end if;
        select * into v_bill from public.table_bills b
        where b.id = private.live_bill((v_extras ->> 'bill_id')::uuid) and b.shop_id = v_shop.id and b.status = 'open';
        if v_bill.id is not null then
          select * into v_dev_row from public.table_bill_devices d where d.bill_id = v_bill.id and d.device_hash = v_dev;
        end if;
        if v_bill.id is null or v_dev_row.id is null
           or v_dev_row.last_seen_at < now() - make_interval(hours => v_rs.table_idle_hours) then
          perform private.refuse_order('table_session_ended');
        end if;
        select * into v_tbl from public.shop_tables t where t.id = v_bill.table_id;
      end if;
    end if;

    -- One table at a time (the first round opens the bill).
    perform pg_advisory_xact_lock(hashtextextended('table:' || v_tbl.id::text, 0));
    select * into v_bill from public.table_bills b where b.table_id = v_tbl.id and b.status = 'open' for update;
    if v_bill.id is not null and v_dev is not null then
      select * into v_dev_row from public.table_bill_devices d where d.bill_id = v_bill.id and d.device_hash = v_dev;
    end if;

    if not v_staff then
      -- The first round from each phone waits for a staff OK.
      v_held := v_rs.table_ok_first and v_dev_row.status is distinct from 'approved';
      if v_held then
        if exists (select 1 from public.orders o
                   where o.shop_id = v_shop.id and o.device_hash = v_dev
                     and o.kitchen_state = 'held' and o.status = 'unconfirmed') then
          perform private.refuse_order('table_waiting_limit', jsonb_build_object('max', 1));
        end if;
        if (select count(*) from public.orders o join public.table_bills b on b.id = o.table_bill_id
            where b.table_id = v_tbl.id and o.kitchen_state = 'held' and o.status = 'unconfirmed') >= 2 then
          perform private.refuse_order('table_waiting_limit', jsonb_build_object('max', 2));
        end if;
      end if;
      -- Rounds per table per 10 minutes (customer rounds).
      if (select count(*) from public.orders o join public.table_bills b on b.id = o.table_bill_id
          where b.table_id = v_tbl.id and o.device_hash is not null
            and o.created_at > now() - interval '10 minutes') >= v_rs.table_rounds_max then
        perform private.refuse_order('table_rounds_limit', jsonb_build_object('max', v_rs.table_rounds_max));
      end if;
    end if;
  end if;

  -- Paused (Restaurant quick control) or closed by the owner (holiday).
  if not v_shop.accepting_orders and not v_staff then
    if v_shop.orders_paused_at is not null then
      perform private.refuse_order('paused');
    end if;
    raise exception '%', coalesce(nullif(trim(coalesce(v_shop.closed_message, '')), ''),
                                  v_shop.name || ' is not taking orders right now. Please check back soon.');
  end if;

  -- ---- 2. Customer -----------------------------------------------------
  v_name := trim(coalesce(p_customer_name, ''));
  if v_tmode then
    -- At a table: first name and phone are optional.
    if char_length(v_name) > 40 then
      raise exception 'Name is too long (max 40 characters)';
    end if;
    if private.has_html_tag(v_name) then
      raise exception 'Please enter your name';
    end if;
    v_guest := nullif(v_name, '');
    if trim(coalesce(p_customer_phone, '')) <> '' then
      v_phone := private.normalize_lb_phone(p_customer_phone);  -- mobile only, raises if invalid
      if v_name = '' then
        v_name := 'Table ' || v_tbl.name;
      end if;
    end if;
  else
    if v_name = '' then
      raise exception 'Please enter your name';
    end if;
    if char_length(v_name) > 100 then
      raise exception 'Name is too long (max 100 characters)';
    end if;

    v_phone := private.normalize_lb_phone(p_customer_phone);  -- mobile only, raises if invalid
  end if;

  v_notes := nullif(trim(coalesce(p_notes, '')), '');
  if char_length(coalesce(v_notes, '')) > 2000 then
    raise exception 'Notes are too long (max 2000 characters)';
  end if;

  if jsonb_typeof(v_extras) <> 'object' then
    raise exception 'Invalid order options';
  end if;

  -- The customer's language (area names, item names are saved in it).
  v_lang := coalesce(v_extras ->> 'language', '');
  if not (v_lang = any (v_shop.languages)) then
    v_lang := v_shop.default_language;
  end if;
  v_tva_on := v_shop.tva_on;

  -- ---- 3. Pickup, delivery or dine-in + address ----------------------------
  if v_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'Please choose pickup or delivery';
  end if;

  if v_method = 'dine_in' and v_tmode then
    v_table := v_tbl.name;   -- from the table link (locked)
  elsif v_method = 'dine_in' then
    if not (v_rest and v_rs.dine_in_on) then
      perform private.refuse_order('dine_in_off');
    end if;
    -- Dine-in comes from a table link (QR, step 10b+: table_token). Until
    -- then only with "Allow dine-in without a table QR".
    if not v_rs.dine_in_no_qr then
      perform private.refuse_order('dine_in_qr');
    end if;
    -- Table "A–Z, 0–9", 1–20 characters. No address, no delivery fee.
    v_table := upper(trim(coalesce(v_extras ->> 'table', '')));
    if v_table !~ '^[A-Z0-9]{1,20}$' then
      perform private.refuse_order('table_number');
    end if;
  end if;

  -- Pickup only when the shop offers it (shops.pickup_on, off by default).
  if v_method = 'pickup' and not v_shop.pickup_on then
    raise exception '% does not offer pickup. Please choose delivery.', v_shop.name;
  end if;

  if v_method = 'delivery' then
    if not v_shop.delivery_on then
      if v_shop.pickup_on then
        raise exception '% does not deliver at the moment. Please choose pickup.', v_shop.name;
      else
        raise exception '% is not taking delivery orders at the moment.', v_shop.name;
      end if;
    end if;

    if v_shop.delivery_mode = 'areas' then
      -- One of the shop's OWN shown areas; its fee / minimum / free over apply.
      if coalesce(v_extras ->> 'area_id', '') !~* c_uuid then
        perform private.refuse_order('area_choose');
      end if;
      select a.id, private.text_in(a.name, v_lang), a.fee, a.min_order, a.free_over, a.extra_minutes
        into v_area_id, v_area_name, v_area_fee, v_area_min, v_area_free, v_area_extra
      from public.shop_delivery_areas a
      where a.id = (v_extras ->> 'area_id')::uuid and a.shop_id = v_shop.id and a.visible;
      if v_area_id is null then
        perform private.refuse_order('area_invalid');
      end if;
      v_area_on := true;
    else
      select g.name into v_gov
      from public.lebanon_governorates g
      where lower(g.name) = lower(trim(coalesce(p_governorate, '')));
      if v_gov is null then
        raise exception 'Please choose your governorate';
      end if;

      select d.name into v_district
      from public.lebanon_districts d
      where d.governorate = v_gov and lower(d.name) = lower(trim(coalesce(p_district, '')));
      if v_district is null then
        raise exception 'Please choose a district in %', v_gov;
      end if;
    end if;

    v_city    := nullif(trim(coalesce(p_city, '')), '');
    v_street  := nullif(trim(coalesce(p_street, '')), '');
    v_neigh   := nullif(trim(coalesce(p_neighbourhood, '')), '');
    v_details := nullif(trim(coalesce(p_details, '')), '');
    if v_city is null and not v_area_on then
      raise exception 'Please enter your city or town';
    end if;
    v_building  := nullif(trim(coalesce(v_extras ->> 'building', '')), '');
    v_floor     := nullif(trim(coalesce(v_extras ->> 'floor', '')), '');
    v_apartment := nullif(trim(coalesce(v_extras ->> 'apartment', '')), '');
    if char_length(coalesce(v_building, '')) > 60 or char_length(coalesce(v_floor, '')) > 30
       or char_length(coalesce(v_apartment, '')) > 30 then
      raise exception 'Some of the address is too long';
    end if;
    -- Optional map pin: both numbers, inside Lebanon.
    if jsonb_typeof(v_extras -> 'lat') = 'number' or jsonb_typeof(v_extras -> 'lng') = 'number' then
      if jsonb_typeof(v_extras -> 'lat') is distinct from 'number' or jsonb_typeof(v_extras -> 'lng') is distinct from 'number' then
        perform private.refuse_order('location_invalid');
      end if;
      v_lat := round((v_extras ->> 'lat')::numeric, 5);
      v_lng := round((v_extras ->> 'lng')::numeric, 5);
      if v_lat not between 33.0 and 34.75 or v_lng not between 35.0 and 36.7 then
        perform private.refuse_order('location_invalid');
      end if;
    end if;
    if v_street is null then
      raise exception 'Please enter your street';
    end if;
    if char_length(v_city) > 100 or char_length(v_street) > 200
       or char_length(coalesce(v_neigh, '')) > 100 or char_length(coalesce(v_details, '')) > 500 then
      raise exception 'Some of the address is too long';
    end if;

    if v_shop.delivery_mode = 'governorate' then
      select f.fee into v_gov_fee
      from public.shop_delivery_fees f
      where f.shop_id = v_shop.id and f.governorate = v_gov;
      if v_gov_fee is null then
        if v_shop.pickup_on then
          raise exception 'Sorry, % does not deliver to % yet. Please choose pickup or another address.', v_shop.name, v_gov;
        else
          raise exception 'Sorry, % does not deliver to % yet. Please choose another address.', v_shop.name, v_gov;
        end if;
      end if;
    end if;
  end if;

  -- ---- 4. Policy -------------------------------------------------------
  if v_shop.policy_on and not v_tmode and not coalesce(p_policy_accepted, false) then
    raise exception 'Please accept the shop''s policy to place your order';
  end if;

  -- ---- 4a. When: open now / order for later (Restaurant mode) -------------
  v_hours_rule := v_rest and v_rs.hours_ordering_on and v_shop.hours is not null and not v_staff;
  v_timing     := v_rest and (v_rs.later_on or v_hours_rule);
  v_can_later  := not v_tmode and v_rest and v_shop.hours is not null
                  and (v_rs.later_on or (v_hours_rule and v_rs.closed_mode = 'later'));
  if v_hours_rule then
    v_open := coalesce(private.is_open_at(v_shop.hours, now()), true);
  end if;
  -- "While closed: no ordering".
  if not v_open and v_rs.closed_mode = 'none' then
    perform private.refuse_order('closed_now', jsonb_build_object('opens', private.next_opening(v_shop.hours, now()), 'later', false));
  end if;

  v_slot := v_extras -> 'slot';
  if v_slot is not null and jsonb_typeof(v_slot) <> 'null' then
    if not v_can_later then
      perform private.refuse_order('no_later');
    end if;
    if jsonb_typeof(v_slot) <> 'object'
       or coalesce(v_slot ->> 'day', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(v_slot ->> 'time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      perform private.refuse_order('slot_invalid');
    end if;
    begin
      v_day  := (v_slot ->> 'day')::date;
      v_time := (v_slot ->> 'time')::time;
    exception when others then
      perform private.refuse_order('slot_invalid');
    end;
    v_at := (v_day + v_time) at time zone 'Asia/Beirut';
    -- A real slot of the shop, far enough ahead (prep + busy), within the days allowed.
    v_lead := coalesce(v_rs.prep_min, 15) + case when v_rs.busy_until > now() then v_rs.busy_minutes else 0 end;
    if not exists (select 1 from private.order_slots(v_shop.hours, v_rs.slot_minutes,
                                                     now() + make_interval(mins => v_lead), v_shop.day_max_ahead) s
                   where s = v_at) then
      perform private.refuse_order('slot_invalid');
    end if;
  elsif not v_open then
    -- Closed and no time chosen.
    perform private.refuse_order('closed_now', jsonb_build_object('opens', private.next_opening(v_shop.hours, now()), 'later', v_can_later));
  end if;

  -- ---- 4b. Gift options, delivery / pickup day, landmark, language ------
  if jsonb_typeof(v_extras -> 'gift_wrap') = 'boolean' and (v_extras ->> 'gift_wrap')::boolean then
    if not v_shop.gift_wrap_on then
      raise exception '% doesn''t offer gift wrap.', v_shop.name;
    end if;
    v_gift_wrap := true;
    v_gift_fee  := v_shop.gift_wrap_price;
    if v_gift_fee > 0 then
      v_fees := jsonb_build_array(jsonb_build_object(
        'label',  coalesce(nullif(trim(v_shop.gift_wrap_label ->> v_shop.default_language), ''),
                           nullif(trim(v_shop.gift_wrap_label ->> 'en'), ''), 'Gift wrap'),
        'amount', v_gift_fee));
    end if;
  end if;

  v_gift_msg := nullif(trim(coalesce(v_extras ->> 'gift_message', '')), '');
  if v_gift_msg is not null then
    if not v_shop.gift_message_on then
      raise exception '% doesn''t offer gift messages.', v_shop.name;
    end if;
    if char_length(v_gift_msg) > 140 then
      raise exception 'The gift message is too long (max 140 characters)';
    end if;
  end if;

  -- Restaurant timing (ASAP / slot) replaces the "delivery day" choice.
  if v_shop.day_choice_on and not v_timing and not v_tmode then
    v_day_word := case when v_method = 'pickup' then 'pickup' else 'delivery' end;
    if coalesce(v_extras ->> 'day', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Please choose a % day', v_day_word;
    end if;
    begin
      v_day := (v_extras ->> 'day')::date;
    exception when others then
      raise exception 'Please choose a % day', v_day_word;
    end;
    if v_day < v_today or v_day > v_today + v_shop.day_max_ahead then
      raise exception 'Please choose a % day between today and the next % days', v_day_word, v_shop.day_max_ahead;
    end if;
    if v_day = v_today and (v_shop.day_today_until is null or v_hour >= v_shop.day_today_until) then
      raise exception 'Same-day % is not available anymore today. Please choose another day.', v_day_word;
    end if;
  end if;

  if v_shop.landmark_on and v_method = 'delivery' then
    v_landmark := nullif(trim(coalesce(v_extras ->> 'landmark', '')), '');
    if char_length(v_landmark) > 120 then
      raise exception 'The landmark is too long (max 120 characters)';
    end if;
  end if;

  -- ---- 5. Cart shape ---------------------------------------------------
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Your cart is empty';
  end if;
  if jsonb_array_length(p_items) > c_max_entries then
    raise exception 'Too many items in one order (max %)', c_max_entries;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'product_id') is distinct from 'string'
       or (e ->> 'product_id') !~* c_uuid
       or (e ? 'variant_id'
           and jsonb_typeof(e -> 'variant_id') <> 'null'
           and (jsonb_typeof(e -> 'variant_id') <> 'string' or (e ->> 'variant_id') !~* c_uuid))
       or (e ? 'expected_price' and jsonb_typeof(e -> 'expected_price') <> 'number')
  ) then
    raise exception 'Invalid item in cart';
  end if;

  -- Choices: a plain, small shape (what they mean is checked per line below).
  if exists (
    select 1
    from jsonb_array_elements(p_items) as e
    cross join lateral (select e -> 'choices' as c) x
    where x.c is not null and jsonb_typeof(x.c) <> 'null' and (
         jsonb_typeof(x.c) <> 'object'
      or jsonb_typeof(coalesce(x.c -> 'addons', '[]')) <> 'array'
      or jsonb_typeof(coalesce(x.c -> 'removals', '[]')) <> 'array'
      or jsonb_typeof(coalesce(x.c -> 'deal', '[]')) <> 'array'
      or jsonb_typeof(coalesce(x.c -> 'note', '""')) <> 'string'
      or jsonb_array_length(coalesce(x.c -> 'addons', '[]')) > 60
      or jsonb_array_length(coalesce(x.c -> 'removals', '[]')) > 12
      or jsonb_array_length(coalesce(x.c -> 'deal', '[]')) > 4
      or char_length(coalesce(x.c ->> 'note', '')) > 140
      or exists (select 1 from jsonb_array_elements(coalesce(x.c -> 'addons', '[]')) a
                 where jsonb_typeof(a) <> 'object' or coalesce(a ->> 'group_id', '') !~* c_uuid or coalesce(a ->> 'option_id', '') !~* c_uuid)
      or exists (select 1 from jsonb_array_elements(coalesce(x.c -> 'deal', '[]')) a
                 where jsonb_typeof(a) <> 'object' or coalesce(a ->> 'step_id', '') !~* c_uuid or coalesce(a ->> 'product_id', '') !~* c_uuid)
      or exists (select 1 from jsonb_array_elements(coalesce(x.c -> 'removals', '[]')) a
                 where jsonb_typeof(a) <> 'string' or char_length(a #>> '{}') > 40))
  ) then
    raise exception 'Invalid item in cart';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as e,
         lateral (select case when jsonb_typeof(e -> 'quantity') = 'number'
                              then (e ->> 'quantity')::numeric end as q) as x
    where x.q is null or x.q <> trunc(x.q) or x.q < 1 or x.q > c_max_qty_per_item
  ) then
    raise exception 'Each quantity must be a whole number from 1 to %', c_max_qty_per_item;
  end if;

  -- ---- 6. Spam limits (per shop; table rounds have their own above) -----
  if not v_tmode then
  perform pg_advisory_xact_lock(hashtextextended('place_order:' || v_shop.id::text || ':' || v_phone, 0));

  if (select count(*) from public.orders o
      where o.shop_id = v_shop.id and o.source = 'website' and o.table_bill_id is null
        and o.created_at > now() - interval '1 hour') >= c_max_shop_per_hour then
    raise exception 'This shop is receiving a lot of orders right now. Please try again in a little while or message the shop on WhatsApp.';
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone and o.status = 'unconfirmed') >= c_max_unconfirmed then
    raise exception 'You already have % orders waiting for confirmation from this shop. Please wait for the shop to contact you, or message them on WhatsApp.', c_max_unconfirmed;
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone
        and o.created_at > now() - interval '24 hours') >= c_max_phone_per_24h then
    raise exception 'You have reached the limit of % orders in 24 hours for this shop. Please message the shop on WhatsApp.', c_max_phone_per_24h;
  end if;
  end if;

  -- ---- 7a. Each item + option once: exists, stock, price (rows locked) ----
  -- The same item with other picks is another cart line, but stock is
  -- counted for the item + option together. Sorted, so parallel orders
  -- lock rows in the same order (no deadlocks).
  for v_item in
    select (e ->> 'product_id')::uuid                 as product_id,
           (nullif(e ->> 'variant_id', ''))::uuid      as variant_id,
           sum((e ->> 'quantity')::numeric::integer)   as quantity
    from jsonb_array_elements(p_items) as e
    group by 1, 2
    order by 1, 2
  loop
    if v_item.quantity > c_max_qty_per_item then
      raise exception 'You can order at most % of each item', c_max_qty_per_item;
    end if;
    v_pieces := v_pieces + v_item.quantity;

    select * into v_product
    from public.products p
    where p.id = v_item.product_id and p.shop_id = v_shop.id and p.is_active
    for update;
    if not found then
      raise exception 'A product in your cart is no longer available';
    end if;
    v_iname := coalesce(nullif(trim(v_product.translations -> v_lang ->> 'name'), ''), v_product.name);

    -- Restaurant rules (any shop can use them): meal deals need deals on;
    -- sold out today; the item's own hours (at the chosen time).
    -- "Available for": the item / meal deal must allow this order type.
    if not (v_method = any (v_product.order_types)) then
      perform private.refuse_order('item_not_for_type', jsonb_build_object('item', v_iname, 'type', v_method));
    end if;
    if v_product.kind = 'deal' and not (v_rest and v_rs.deals_on) then
      perform private.refuse_order('deals_off', jsonb_build_object('item', v_iname));
    end if;
    if v_product.sold_out_until is not null and v_product.sold_out_until > v_at then
      perform private.refuse_order('item_sold_out', jsonb_build_object('item', v_iname));
    end if;
    if not private.item_available_at(v_product.avail_from, v_product.avail_to, v_at) then
      perform private.refuse_order('item_not_now', jsonb_build_object('item', v_iname,
        'from', to_char(v_product.avail_from, 'HH24:MI'), 'to', to_char(v_product.avail_to, 'HH24:MI')));
    end if;

    if exists (select 1 from public.product_variants pv where pv.product_id = v_product.id) then
      if v_item.variant_id is null then
        raise exception 'Please choose % for %',
          coalesce((select string_agg(t.name, ' and ' order by t.position)
                    from public.product_option_types t where t.product_id = v_product.id),
                   'an option'),
          v_product.name;
      end if;

      select * into v_variant
      from public.product_variants pv
      where pv.id = v_item.variant_id and pv.product_id = v_product.id and pv.shop_id = v_shop.id
      for update;
      if not found then
        raise exception 'An option in your cart is no longer available';
      end if;

      select string_agg(t.name || ': ' || ov.value, ' / ' order by t.position) into v_option
      from public.product_option_values ov
      join public.product_option_types t on t.id = ov.option_type_id
      where ov.id in (v_variant.value1_id, v_variant.value2_id);
      if v_option is null then
        v_option := coalesce(v_product.option_label || ': ', '') || v_variant.label;
      end if;

      v_available := v_variant.stock;
      v_list := coalesce(v_variant.price_override, v_product.price);
      v_unit := coalesce(v_variant.price_override,
                         case when v_product.sale_ends_at is null or v_product.sale_ends_at > now() then v_product.sale_price end,
                         v_product.price);
    else
      if v_item.variant_id is not null then
        raise exception 'An option in your cart is no longer available';
      end if;
      v_option    := null;
      v_available := v_product.stock;
      v_list      := v_product.price;
      v_unit      := coalesce(case when v_product.sale_ends_at is null or v_product.sale_ends_at > now() then v_product.sale_price end,
                               v_product.price);
    end if;

    if v_available is not null and v_available < v_item.quantity then
      v_problems := v_problems || jsonb_build_array(jsonb_build_object(
        'product_id', v_product.id,
        'variant_id', v_item.variant_id,
        'product',    v_product.name,
        'option',     v_option,
        'requested',  v_item.quantity,
        'available',  greatest(v_available, 0)
      ));
      v_messages := v_messages || (
        'Not enough stock for ' || v_product.name || coalesce(' (' || v_option || ')', '')
        || case when v_available <= 0 then ': sold out' else ': only ' || v_available || ' left' end
      );
    end if;

    select pp.storage_path into v_photo
    from public.product_photos pp
    where pp.product_id = v_product.id
    order by pp.position, pp.created_at
    limit 1;

    v_base := v_base || jsonb_build_object(v_product.id::text || ':' || coalesce(v_item.variant_id::text, ''), jsonb_build_object(
      'name',            v_product.name,
      'iname',           v_iname,
      'code',            v_product.code,
      'option_label',    v_option,
      'list_price',      v_list,
      'unit_price',      v_unit,
      'photo',           coalesce(v_photo, v_product.image_url),
      'tracked',         v_available is not null,
      'kind',            v_product.kind,
      'leave_out',       v_product.leave_out,
      'kitchen_note_on', v_product.kitchen_note_on,
      'tva_exempt',      v_product.tva_exempt
    ));
  end loop;

  -- The shop's own limit (1–50, default 20).
  if v_pieces > v_shop.max_pieces then
    raise exception 'You can order at most % pieces in one order (your cart has %)', v_shop.max_pieces, v_pieces;
  end if;

  -- ---- 7b. Each cart line: its picks, price, snapshot ----------------------
  for v_e in
    select e, (o - 1)::integer as idx
    from jsonb_array_elements(p_items) with ordinality as x(e, o)
    order by o
  loop
    v_b := v_base -> ((v_e.e ->> 'product_id') || ':' || coalesce(nullif(v_e.e ->> 'variant_id', ''), ''));
    v_iname := v_b ->> 'iname';
    v_c := case when jsonb_typeof(v_e.e -> 'choices') = 'object' then v_e.e -> 'choices' else '{}'::jsonb end;
    v_extra := 0;
    v_extra_cost := 0;
    v_has_cost := false;
    v_addons := null;
    v_removals := null;
    v_dealsnap := null;
    v_note := nullif(trim(coalesce(v_c ->> 'note', '')), '');

    -- Same pick twice = a broken cart.
    if (select count(*) from jsonb_array_elements(coalesce(v_c -> 'addons', '[]')) a)
       <> (select count(distinct a ->> 'option_id') from jsonb_array_elements(coalesce(v_c -> 'addons', '[]')) a) then
      perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
    end if;

    -- Add-ons: only with add-ons on; every pick is an option of a group
    -- this item uses; each group's required / min / max; not sold out.
    if jsonb_array_length(coalesce(v_c -> 'addons', '[]')) > 0 and not (v_rest and v_rs.addons_on) then
      perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
    end if;
    if v_rest and v_rs.addons_on then
      for v_pick in
        select (a ->> 'group_id')::uuid as group_id, (a ->> 'option_id')::uuid as option_id
        from jsonb_array_elements(coalesce(v_c -> 'addons', '[]')) a
      loop
        if not exists (select 1 from public.product_addon_groups pag
                       join public.addon_options ao on ao.group_id = pag.group_id
                       where pag.product_id = (v_e.e ->> 'product_id')::uuid and pag.group_id = v_pick.group_id
                         and ao.id = v_pick.option_id) then
          perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
        end if;
      end loop;

      for v_g in
        select g.id, g.name, g.required, g.min_choices, g.max_choices, pag.position
        from public.product_addon_groups pag
        join public.addon_groups g on g.id = pag.group_id
        where pag.product_id = (v_e.e ->> 'product_id')::uuid
        order by pag.position, g.position
      loop
        select count(*) into v_cnt
        from jsonb_array_elements(coalesce(v_c -> 'addons', '[]')) a
        where (a ->> 'group_id')::uuid = v_g.id;
        if v_g.required and v_cnt < greatest(1, v_g.min_choices) then
          perform private.refuse_order('addon_required', jsonb_build_object('item', v_iname, 'group', private.text_in(v_g.name, v_lang),
            'min', greatest(1, v_g.min_choices)));
        end if;
        if v_cnt > v_g.max_choices then
          perform private.refuse_order('addon_max', jsonb_build_object('item', v_iname, 'group', private.text_in(v_g.name, v_lang), 'max', v_g.max_choices));
        end if;

        for v_pick in
          select ao.id, ao.name, ao.price, ao.sold_out_until, c.cost
          from public.addon_options ao
          left join public.addon_option_costs c on c.option_id = ao.id
          where ao.group_id = v_g.id
            and ao.id in (select (a ->> 'option_id')::uuid from jsonb_array_elements(coalesce(v_c -> 'addons', '[]')) a
                          where (a ->> 'group_id')::uuid = v_g.id)
          order by ao.position, ao.created_at
        loop
          if v_pick.sold_out_until is not null and v_pick.sold_out_until > v_at then
            perform private.refuse_order('addon_sold_out', jsonb_build_object('item', v_iname, 'option', private.text_in(v_pick.name, v_lang)));
          end if;
          v_extra := v_extra + v_pick.price;
          if v_pick.cost is not null then
            v_extra_cost := v_extra_cost + v_pick.cost;
            v_has_cost := true;
          end if;
          v_addons := coalesce(v_addons, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'group', private.text_in(v_g.name, v_lang), 'name', private.text_in(v_pick.name, v_lang), 'price', v_pick.price,
            'group_id', v_g.id, 'option_id', v_pick.id));   -- ids: staff can edit the picks later (Part B)
        end loop;
      end loop;
    end if;

    -- Leave out: only the item's own list (keyed by its English text),
    -- saved in the customer's language.
    if jsonb_array_length(coalesce(v_c -> 'removals', '[]')) > 0 then
      if (select count(distinct trim(r #>> '{}')) from jsonb_array_elements(v_c -> 'removals') r)
         <> jsonb_array_length(v_c -> 'removals')
         or exists (select 1 from jsonb_array_elements(v_c -> 'removals') r
                    where not exists (select 1 from jsonb_array_elements(v_b -> 'leave_out') lo
                                      where trim(lo ->> 'en') = trim(r #>> '{}'))) then
        perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
      end if;
      select jsonb_agg(private.text_in(lo, v_lang) order by o) into v_removals
      from jsonb_array_elements(v_b -> 'leave_out') with ordinality as l(lo, o)
      where exists (select 1 from jsonb_array_elements(v_c -> 'removals') r where trim(r #>> '{}') = trim(lo ->> 'en'));
    end if;

    -- Kitchen note: only when the item allows one.
    if v_note is not null and not coalesce((v_b ->> 'kitchen_note_on')::boolean, false) then
      perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
    end if;

    -- Meal deal: one allowed item per step, each orderable now (or at the
    -- chosen time). Upgrades add to the price.
    if v_b ->> 'kind' = 'deal' then
      if (select count(*) from public.deal_steps s where s.deal_id = (v_e.e ->> 'product_id')::uuid) not between 2 and 4 then
        perform private.refuse_order('deals_off', jsonb_build_object('item', v_iname));
      end if;
      if jsonb_array_length(coalesce(v_c -> 'deal', '[]'))
         <> (select count(*) from public.deal_steps s where s.deal_id = (v_e.e ->> 'product_id')::uuid) then
        -- A missing step is named; extra picks = a broken cart.
        for v_step in
          select s.id, s.name from public.deal_steps s
          where s.deal_id = (v_e.e ->> 'product_id')::uuid
            and not exists (select 1 from jsonb_array_elements(coalesce(v_c -> 'deal', '[]')) d where (d ->> 'step_id')::uuid = s.id)
          order by s.position
          limit 1
        loop
          perform private.refuse_order('deal_incomplete', jsonb_build_object('item', v_iname, 'step', private.text_in(v_step.name, v_lang)));
        end loop;
        perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
      end if;
      v_dealsnap := '[]'::jsonb;
      for v_step in
        select s.id, s.name from public.deal_steps s
        where s.deal_id = (v_e.e ->> 'product_id')::uuid
        order by s.position
      loop
        select di.id, di.product_id, di.upgrade_price, dc.cost into v_di
        from jsonb_array_elements(v_c -> 'deal') d
        join public.deal_step_items di on di.step_id = v_step.id and di.product_id = (d ->> 'product_id')::uuid
        left join public.deal_item_costs dc on dc.step_item_id = di.id
        where (d ->> 'step_id')::uuid = v_step.id;
        if not found then
          perform private.refuse_order('deal_incomplete', jsonb_build_object('item', v_iname, 'step', private.text_in(v_step.name, v_lang)));
        end if;
        select * into v_p2 from public.products p where p.id = v_di.product_id and p.shop_id = v_shop.id;
        if not found or not v_p2.is_active or v_p2.kind <> 'item'
           or (v_p2.sold_out_until is not null and v_p2.sold_out_until > v_at)
           or not private.item_available_at(v_p2.avail_from, v_p2.avail_to, v_at)
           or (v_p2.stock is not null and v_p2.stock <= 0
               and not exists (select 1 from public.product_variants pv where pv.product_id = v_p2.id))
           or (exists (select 1 from public.product_variants pv where pv.product_id = v_p2.id)
               and not exists (select 1 from public.product_variants pv where pv.product_id = v_p2.id and (pv.stock is null or pv.stock > 0))) then
          perform private.refuse_order('deal_item_unavailable', jsonb_build_object('item', v_iname,
            'choice', coalesce(nullif(trim(v_p2.translations -> v_lang ->> 'name'), ''), v_p2.name)));
        end if;
        v_extra := v_extra + v_di.upgrade_price;
        if v_di.cost is not null then
          v_extra_cost := v_extra_cost + v_di.cost;
          v_has_cost := true;
        end if;
        v_dealsnap := v_dealsnap || jsonb_build_array(jsonb_build_object(
          'step', private.text_in(v_step.name, v_lang),
          'item', coalesce(nullif(trim(v_p2.translations -> v_lang ->> 'name'), ''), v_p2.name),
          'upgrade_price', v_di.upgrade_price,
          'step_id', v_step.id, 'product_id', v_di.product_id));
      end loop;
    elsif jsonb_array_length(coalesce(v_c -> 'deal', '[]')) > 0 then
      perform private.refuse_order('choices_changed', jsonb_build_object('item', v_iname));
    end if;

    v_unit := (v_b ->> 'unit_price')::numeric + v_extra;
    v_list := (v_b ->> 'list_price')::numeric + v_extra;
    -- TVA of this line (rounded per line; exempt items 0).
    v_line_tva := case when v_tva_on and not coalesce((v_b ->> 'tva_exempt')::boolean, false)
                       then private.tva_part(v_unit * (v_e.e ->> 'quantity')::numeric::integer, v_shop.tva_rate, v_shop.tva_included)
                       else 0 end;
    v_tva_items := v_tva_items + v_line_tva;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'idx',          v_e.idx,
      'product_id',   v_e.e ->> 'product_id',
      'variant_id',   nullif(v_e.e ->> 'variant_id', ''),
      'name',         v_b ->> 'name',
      'code',         v_b ->> 'code',
      'option_label', v_b ->> 'option_label',
      'list_price',   v_list,
      'unit_price',   v_unit,
      'quantity',     (v_e.e ->> 'quantity')::numeric::integer,
      'photo',        v_b ->> 'photo',
      'tracked',      (v_b ->> 'tracked')::boolean,
      'addons',       v_addons,
      'removals',     v_removals,
      'note',         v_note,
      'deal',         v_dealsnap,
      'extras_cost',  case when v_has_cost then v_extra_cost end,
      'tva',          v_line_tva,
      'tva_exempt',   coalesce((v_b ->> 'tva_exempt')::boolean, false)
    ));
    v_subtotal := v_subtotal + v_unit * (v_e.e ->> 'quantity')::numeric::integer;

    -- The price changed since it was put in the cart (base or picks):
    -- don't charge a price the customer never saw. 'line' = the cart line.
    if v_e.e ? 'expected_price' and round((v_e.e ->> 'expected_price')::numeric, 2) <> v_unit then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'line',       v_e.idx,
        'product_id', v_e.e ->> 'product_id',
        'variant_id', nullif(v_e.e ->> 'variant_id', ''),
        'product',    v_b ->> 'name',
        'option',     v_b ->> 'option_label',
        'old_price',  round((v_e.e ->> 'expected_price')::numeric, 2),
        'new_price',  v_unit,
        'list_price', v_list
      ));
      v_change_msgs := v_change_msgs || (
        (v_b ->> 'name') || coalesce(' (' || (v_b ->> 'option_label') || ')', '') || ': was $' ||
        to_char(round((v_e.e ->> 'expected_price')::numeric, 2), 'FM999999990.00') || ', now $' || to_char(v_unit, 'FM999999990.00')
      );
    end if;
  end loop;

  if jsonb_array_length(v_problems) > 0 or jsonb_array_length(v_changes) > 0 then
    return jsonb_build_object(
      'ok',             false,
      'error',          case when jsonb_array_length(v_problems) > 0 then 'stock' else 'prices' end,
      'message',        array_to_string(v_messages || v_change_msgs, '. ') || '.',
      'stock_problems', v_problems,
      'price_changes',  v_changes
    );
  end if;

  -- Minimum order (subtotal, before delivery): the HIGHER of the shop's
  -- and the delivery area's.
  v_min := greatest(v_shop.min_order_amount, case when v_area_on then v_area_min end);
  if v_min is not null and v_subtotal < v_min and not v_tmode then
    raise exception 'Minimum order is $%. Please add a little more to your cart.',
      case when v_min = trunc(v_min) then to_char(v_min, 'FM999999990') else to_char(v_min, 'FM999999990.00') end;
  end if;

  -- ---- 8. Delivery fee (decided here, never by the browser) --------------
  if v_method = 'delivery' and v_area_on then
    -- The area's fee. Free delivery: the area's "free over" wins; without
    -- one, the shop's setting applies.
    v_fee := v_area_fee;
    if (v_area_free is not null and v_subtotal >= v_area_free)
       or (v_area_free is null and v_shop.free_delivery_on and v_subtotal >= v_shop.free_delivery_above) then
      v_fee  := 0;
      v_free := true;
    end if;
  elsif v_method = 'delivery' then
    v_fee := case when v_shop.delivery_mode = 'governorate' then v_gov_fee else v_shop.delivery_fixed end;
    if v_shop.free_delivery_on and v_subtotal >= v_shop.free_delivery_above then
      v_fee  := 0;
      v_free := true;
    end if;
  end if;

  -- ---- 8a. TVA: lines + delivery fee (if the shop says so) + extra fees
  --          (gift wrap). Included in the prices, or added on top.
  if v_tva_on then
    v_tva := v_tva_items
             + case when v_shop.tva_on_delivery then private.tva_part(v_fee, v_shop.tva_rate, v_shop.tva_included) else 0 end
             + private.tva_part(v_gift_fee, v_shop.tva_rate, v_shop.tva_included);
    v_tva_added := case when v_shop.tva_included then 0 else v_tva end;
  end if;

  -- ---- 8b. Time slot not full (counted under a lock, so two customers
  --          can't take the last place at the same moment) ------------------
  if v_time is not null and v_rs.slot_max_orders is not null then
    perform pg_advisory_xact_lock(hashtextextended('order_slot:' || v_shop.id::text || ':' || v_day::text || ' ' || v_time::text, 0));
    if (select count(*) from public.orders o
        where o.shop_id = v_shop.id and o.fulfil_date = v_day and o.fulfil_time = v_time
          and o.status not in ('cancelled', 'refused')) >= v_rs.slot_max_orders then
      perform private.refuse_order('slot_full');
    end if;
  end if;

  -- ---- 9. Customer (one per phone per shop; existing name kept). At a
  --         table only when a phone was given. --------------------------------
  if v_phone is not null then
  insert into public.customers (shop_id, name, phone, area, address)
  values (v_shop.id, v_name, v_phone, coalesce(v_area_name, v_city, v_district),
          nullif(left(concat_ws(', ', v_street, v_building, v_neigh, v_details), 500), ''))
  on conflict (shop_id, phone) do update
    set area    = coalesce(excluded.area, public.customers.area),
        address = coalesce(excluded.address, public.customers.address)
  returning id into v_customer_id;
  end if;

  -- ---- 9a. Table: the bill (the first round opens it), the device, the round
  if v_tmode then
    if v_bill.id is null then
      v_bill := private.open_bill(v_shop.id, v_tbl.id,
                                  case when v_tva_on then v_shop.tva_rate end, case when v_tva_on then v_shop.tva_included end);
    end if;
    if v_dev is not null then
      insert into public.table_bill_devices (shop_id, bill_id, device_hash, status, approved_at)
      values (v_shop.id, v_bill.id, v_dev, case when v_held then 'waiting' else 'approved' end, case when v_held then null else now() end)
      on conflict (bill_id, device_hash) do update set last_seen_at = now();
    end if;
    v_round := coalesce((select max(o.round_no) from public.orders o where o.table_bill_id = v_bill.id), 0) + 1;
  end if;

  -- ---- 10. Order -----------------------------------------------------------
  insert into public.orders (
    shop_id, customer_id, source, status, method,
    governorate, district, city, neighbourhood, street, details, notes,
    subtotal, discount, delivery_fee, total, payment_method, policy_accepted_at,
    extra_fees, gift_wrap, gift_message, fulfil_date, landmark, customer_language,
    table_number, fulfil_time, kitchen_state,
    area_id, area_name, area_extra_minutes, building, floor, apartment, lat, lng,
    tva_rate, tva_included, tva_on_delivery, tva_amount, tva_items, tva_added, tva_number,
    table_bill_id, round_no, device_hash, guest_name
  )
  values (
    v_shop.id, v_customer_id, 'website', 'unconfirmed', v_method,
    v_gov, v_district, v_city, v_neigh, v_street, v_details, v_notes,
    v_subtotal, 0, v_fee, v_subtotal + v_fee + v_gift_fee + v_tva_added, 'cod',
    case when v_shop.policy_on and not v_tmode then now() end,
    v_fees, v_gift_wrap, v_gift_msg, v_day, v_landmark, v_lang,
    v_table, v_time, case when v_held then 'held' when v_rest then 'new' end,
    v_area_id, v_area_name, case when v_area_on then v_area_extra end, v_building, v_floor, v_apartment, v_lat, v_lng,
    case when v_tva_on then v_shop.tva_rate end, case when v_tva_on then v_shop.tva_included end,
    case when v_tva_on then v_shop.tva_on_delivery end, v_tva, v_tva_items, v_tva_added,
    case when v_tva_on then nullif(trim(coalesce(v_shop.tva_number, '')), '') end,
    v_bill.id, v_round, v_dev, v_guest
  )
  returning * into v_order;

  -- ---- 11. Lines + hold the stock ----------------------------------------
  perform set_config('app.stock_reason', 'order_placed', true);
  perform set_config('app.stock_order_id', v_order.id::text, true);

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.order_items (
      shop_id, order_id, product_id, variant_id, name, code, option_label,
      list_price, unit_price, quantity, photo,
      addons, removals, kitchen_note, deal_choices, extras_cost, tva_amount, tva_exempt
    )
    values (
      v_shop.id, v_order.id,
      (v_line ->> 'product_id')::uuid, (v_line ->> 'variant_id')::uuid,
      v_line ->> 'name', v_line ->> 'code', v_line ->> 'option_label',
      (v_line ->> 'list_price')::numeric, (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'quantity')::integer, v_line ->> 'photo',
      nullif(v_line -> 'addons', 'null'::jsonb), nullif(v_line -> 'removals', 'null'::jsonb),
      v_line ->> 'note', nullif(v_line -> 'deal', 'null'::jsonb), (v_line ->> 'extras_cost')::numeric,
      (v_line ->> 'tva')::numeric, (v_line ->> 'tva_exempt')::boolean
    );

    if (v_line ->> 'tracked')::boolean then
      if v_line ->> 'variant_id' is not null then
        update public.product_variants pv
           set stock = pv.stock - (v_line ->> 'quantity')::integer
         where pv.id = (v_line ->> 'variant_id')::uuid;
      else
        update public.products p
           set stock = p.stock - (v_line ->> 'quantity')::integer
         where p.id = (v_line ->> 'product_id')::uuid;
      end if;
    end if;

    v_receipt := v_receipt || jsonb_build_array(jsonb_build_object(
      'name',         v_line ->> 'name',
      'option_label', v_line ->> 'option_label',
      'quantity',     (v_line ->> 'quantity')::integer,
      'list_price',   (v_line ->> 'list_price')::numeric,
      'unit_price',   (v_line ->> 'unit_price')::numeric,
      'line_total',   (v_line ->> 'unit_price')::numeric * (v_line ->> 'quantity')::integer,
      'addons',       (select jsonb_agg(a ->> 'name') from jsonb_array_elements(nullif(v_line -> 'addons', 'null'::jsonb)) a),
      'removals',     nullif(v_line -> 'removals', 'null'::jsonb),
      'note',         v_line ->> 'note',
      'deal',         nullif(v_line -> 'deal', 'null'::jsonb)
    ));
  end loop;

  perform set_config('app.stock_reason', '', true);
  perform set_config('app.stock_order_id', '', true);

  -- Receipt for the person who just ordered — never confirm_token.
  return jsonb_build_object(
    'ok',             true,
    'order_id',       v_order.id,
    'order_number',   v_order.order_number,
    'display_number', v_order.display_number,
    'items',          v_receipt,
    'subtotal',       v_subtotal,
    'delivery_fee',   v_fee,
    'free_delivery',  v_free,
    'total',          v_subtotal + v_fee + v_gift_fee + v_tva_added,
    'tva',            case when v_tva_on then jsonb_build_object(
                        'rate', v_shop.tva_rate, 'included', v_shop.tva_included,
                        'amount', v_tva, 'added', v_tva_added,
                        'number', nullif(trim(coalesce(v_shop.tva_number, '')), '')) end,
    'extra_fees',     v_fees,
    'gift_wrap',      v_gift_wrap,
    'gift_message',   v_gift_msg,
    'fulfil_date',    v_day,
    'fulfil_time',    to_char(v_time, 'HH24:MI'),
    'table_number',   v_table,
    'customer_name',  coalesce(v_guest, nullif(v_name, '')),
    'table',          case when v_tmode then jsonb_build_object(
                        'bill_id', v_bill.id, 'round_no', v_round, 'held', v_held, 'table', v_tbl.name) end,
    'method',         v_method,
    'governorate',    v_gov,
    'district',       v_district,
    'city',           v_city,
    'area',           v_area_name,
    'lat',            v_lat,
    'lng',            v_lng,
    'payment_method', 'cod'
  );
end;
$$;

-- (same signature as before: the existing grants stay — server only)



-- =====================================================================
-- 7. ROUNDS KEEP THE BILL UP TO DATE; no order e-mails for table rounds
-- =====================================================================
-- Any change of a round's status / amounts / bill → the bill's service
-- charge again (and an emptied bill frees the table).
create function private.on_round_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.table_bill_id is not null then
    perform private.recalc_bill(new.table_bill_id);
  end if;
  if tg_op = 'UPDATE' and old.table_bill_id is not null and old.table_bill_id is distinct from new.table_bill_id then
    perform private.recalc_bill(old.table_bill_id);
  end if;
  return null;
end;
$$;

create trigger orders_round_change
  after insert or update of status, subtotal, discount, total, table_bill_id on public.orders
  for each row execute function private.on_round_change();

-- Table rounds are followed on the Tables board (sound), not by e-mail.
create or replace function private.enqueue_order_created()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_settings public.shop_notification_settings%rowtype;
begin
  if new.table_bill_id is not null then
    return new;
  end if;

  select * into v_settings
  from public.shop_notification_settings s
  where s.shop_id = new.shop_id;

  if not found then
    return new;
  end if;

  if v_settings.email_enabled then
    insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
    select new.shop_id, new.id, 'order.created', 'email', x.email
    from (
      select distinct lower(trim(e)) as email
      from unnest(v_settings.order_emails) as e
    ) as x
    where x.email <> ''
    on conflict do nothing;
  end if;

  if v_settings.push_enabled then
    -- one row per device of a CURRENT member of this shop
    insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
    select new.shop_id, new.id, 'order.created', 'push', t.id::text
    from public.device_push_tokens t
    join public.shop_members m
      on m.user_id = t.user_id and m.shop_id = t.shop_id
    where t.shop_id = new.shop_id
    on conflict do nothing;
  end if;

  return new;
end;
$$;


-- =====================================================================
-- 8. MORE HELPERS
-- =====================================================================
-- A bill that was merged / emptied by a move → the bill it went into
-- (so a phone's session follows its table).
create function private.live_bill(p_bill uuid)
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_id   uuid := p_bill;
  v_next uuid;
  i      integer := 0;
begin
  loop
    select b.merged_into into v_next from public.table_bills b where b.id = v_id and b.status = 'cancelled';
    exit when v_next is null or i > 10;
    v_id := v_next;
    i := i + 1;
  end loop;
  return v_id;
end;
$$;

-- A round staff may change: a member's, of an OPEN bill, not cancelled / paid.
create function private.member_round(p_order uuid)
returns public.orders
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order);
begin
  if o.table_bill_id is null then
    raise exception 'This order is not on a table bill';
  end if;
  if o.status not in ('unconfirmed', 'pending') then
    raise exception 'This round is % and can''t be changed', o.status;
  end if;
  if not exists (select 1 from public.table_bills b where b.id = o.table_bill_id and b.status = 'open') then
    raise exception 'This bill is closed';
  end if;
  perform 1 from public.table_bills b where b.id = o.table_bill_id for update;
  return o;
end;
$$;

-- Staff add items: the SAME checks as a customer's order (place_order, staff
-- path: no device, no limits, straight to the kitchen). Returns the new round.
create function private.staff_add(p_table uuid, p_items jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t     public.shop_tables%rowtype;
  v_res jsonb;
  v_s   public.shops%rowtype;
begin
  select * into t from public.shop_tables where id = p_table;
  select * into v_s from public.shops where id = t.shop_id;
  perform set_config('app.staff_round', p_table::text, true);
  v_res := public.place_order(v_s.slug, '', '', 'dine_in', null, null, null, null, null, null, null, p_items, false,
                              jsonb_build_object('table_code', t.code, 'staff_table', p_table::text, 'language', v_s.default_language));
  perform set_config('app.staff_round', '', true);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    raise exception '%', coalesce(v_res ->> 'message', 'Could not add the items');
  end if;
  return (v_res ->> 'order_id')::uuid;
end;
$$;

-- Lines of a just-made round go into an existing round; the empty one is removed.
create function private.merge_round(p_from uuid, p_into uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.order_items set order_id = p_into where order_id = p_from;
  update public.stock_changes set order_id = p_into where order_id = p_from;
  delete from public.orders where id = p_from;
  perform private.recalc_round(p_into);
end;
$$;

-- The bill's total for people: rounds + service (+ its TVA when added on top).
create function private.bill_total(p_bill uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce((select sum(o.total) from public.orders o
                   where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')), 0)
         + b.service_amount
         + case when b.tva_rate is not null and not coalesce(b.tva_included, true) then b.service_tva else 0 end
  from public.table_bills b where b.id = p_bill
$$;

-- A phone's session (server only): the live bill, if this device is on it
-- and not idle. Null = the session has ended.
create function private.device_bill(p_shop uuid, p_bill uuid, p_device text, p_open_only boolean)
returns public.table_bills
language plpgsql security definer set search_path = ''
as $$
declare
  b     public.table_bills%rowtype;
  v_h   text := private.device_hash(p_device);
  v_idle integer := coalesce((select table_idle_hours from public.shop_restaurant_settings where shop_id = p_shop), 3);
begin
  if v_h is null or p_bill is null then
    return null;
  end if;
  select * into b from public.table_bills x where x.id = private.live_bill(p_bill) and x.shop_id = p_shop;
  if not found or (p_open_only and b.status <> 'open') then
    return null;
  end if;
  if not exists (select 1 from public.table_bill_devices d where d.bill_id = b.id and d.device_hash = v_h
                 and d.last_seen_at > now() - make_interval(hours => v_idle)) then
    return null;
  end if;
  return b;
end;
$$;

revoke all on function private.on_round_change(), private.live_bill(uuid), private.member_round(uuid),
  private.staff_add(uuid, jsonb), private.merge_round(uuid, uuid), private.bill_total(uuid),
  private.device_bill(uuid, uuid, text, boolean)
  from public, anon, authenticated;


-- =====================================================================
-- 9. STAFF: rounds (members = owners + staff)
-- =====================================================================
-- "Confirm → kitchen": the held round goes to the kitchen and this phone is
-- approved on this bill (its next rounds go straight through).
create function public.table_round_confirm(p_order uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_round(p_order);
begin
  perform private.expire_held_rounds(o.shop_id);
  select * into o from public.orders where id = o.id;
  if o.status <> 'unconfirmed' or o.kitchen_state is distinct from 'held' then
    raise exception 'This round is not waiting for an OK (it may have expired)';
  end if;
  update public.orders set kitchen_state = 'new' where id = o.id;
  if o.device_hash is not null then
    update public.table_bill_devices
       set status = 'approved', approved_at = now(), approved_by = (select auth.uid())
     where bill_id = o.table_bill_id and device_hash = o.device_hash;
  end if;
  perform private.bill_history(o.table_bill_id, o.id, 'Round ' || o.round_no || ' confirmed', null, null, null);
  return jsonb_build_object('order_id', o.id, 'kitchen_state', 'new');
end;
$$;

create function public.table_round_reject(p_order uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_round(p_order);
  v_reason text := coalesce(nullif(left(trim(coalesce(p_reason, '')), 500), ''), 'Not accepted');
begin
  if o.kitchen_state is distinct from 'held' then
    raise exception 'This round is not waiting for an OK';
  end if;
  update public.orders set status = 'cancelled', cancel_reason = v_reason, kitchen_state = null where id = o.id;
  perform private.bill_history(o.table_bill_id, o.id, 'Round ' || o.round_no || ' rejected', null, null, v_reason);
  return jsonb_build_object('order_id', o.id, 'status', 'cancelled');
end;
$$;

-- Add items: as a new round (p_order null) or into an existing round.
create function public.table_add_items(p_table uuid, p_order uuid, p_items jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  t     public.shop_tables%rowtype;
  o     public.orders%rowtype;
  v_new uuid;
  v_txt text;
  n     public.orders%rowtype;
begin
  select * into t from public.shop_tables where id = p_table;
  if not found or not private.is_shop_member(t.shop_id) then
    raise exception 'Table not found' using errcode = '42501';
  end if;
  if p_order is not null then
    o := private.member_round(p_order);
    if (select b.table_id from public.table_bills b where b.id = o.table_bill_id) <> t.id then
      raise exception 'This round is on another table';
    end if;
  end if;
  v_new := private.staff_add(t.id, p_items);
  select string_agg(private.line_text(i), '; ' order by i.created_at) into v_txt from public.order_items i where i.order_id = v_new;
  select * into n from public.orders where id = v_new;
  if p_order is not null then
    perform private.merge_round(v_new, o.id);
    perform private.kitchen_changed(o.id, 'Added: ' || v_txt);
    perform private.bill_history(o.table_bill_id, o.id, 'Items added to round ' || o.round_no, null, v_txt, null);
    return jsonb_build_object('order_id', o.id, 'bill_id', o.table_bill_id);
  end if;
  perform private.bill_history(n.table_bill_id, n.id, 'Round ' || n.round_no || ' added by staff', null, v_txt, null);
  return jsonb_build_object('order_id', n.id, 'bill_id', n.table_bill_id);
end;
$$;

-- Change a line: quantity only (p_choices null), or quantity + picks
-- (add-ons, leave-out, kitchen note, meal-deal picks — re-checked and
-- re-priced like a new order). Stock follows.
create function public.table_edit_line(p_item uuid, p_quantity integer, p_choices jsonb, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  i       public.order_items%rowtype;
  o       public.orders%rowtype;
  v_before text;
  v_after  text;
  v_new    uuid;
  v_table  uuid;
begin
  select * into i from public.order_items where id = p_item;
  if not found then
    raise exception 'Line not found' using errcode = '42501';
  end if;
  o := private.member_round(i.order_id);
  if p_quantity is null or p_quantity not between 1 and 99 then
    raise exception 'Quantity must be 1 to 99';
  end if;
  v_before := private.line_text(i);
  if p_choices is null or jsonb_typeof(p_choices) = 'null' then
    perform private.line_stock(i, p_quantity - i.quantity);
    update public.order_items set quantity = p_quantity where id = i.id;
    perform private.recalc_round(o.id);
    select private.line_text(x) into v_after from public.order_items x where x.id = i.id;
  else
    if i.product_id is null then
      raise exception 'This item no longer exists — cancel the line and add another';
    end if;
    perform private.line_stock(i, -i.quantity);
    delete from public.order_items where id = i.id;
    select b.table_id into v_table from public.table_bills b where b.id = o.table_bill_id;
    v_new := private.staff_add(v_table, jsonb_build_array(jsonb_build_object(
      'product_id', i.product_id, 'variant_id', i.variant_id, 'quantity', p_quantity, 'choices', p_choices)));
    select string_agg(private.line_text(x), '; ') into v_after from public.order_items x where x.order_id = v_new;
    perform private.merge_round(v_new, o.id);
  end if;
  perform private.kitchen_changed(o.id, 'Changed: ' || v_after);
  perform private.bill_history(o.table_bill_id, o.id, 'Line changed (round ' || o.round_no || ')', v_before, v_after, p_reason);
  return jsonb_build_object('order_id', o.id);
end;
$$;

-- Cancel one line (reason needed). The last line cancels the round.
create function public.table_cancel_line(p_item uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  i        public.order_items%rowtype;
  o        public.orders%rowtype;
  v_reason text := left(trim(coalesce(p_reason, '')), 500);
  v_before text;
begin
  select * into i from public.order_items where id = p_item;
  if not found then
    raise exception 'Line not found' using errcode = '42501';
  end if;
  o := private.member_round(i.order_id);
  if v_reason = '' then
    raise exception 'Please give a reason';
  end if;
  v_before := private.line_text(i);
  perform private.line_stock(i, -i.quantity);
  delete from public.order_items where id = i.id;
  if not exists (select 1 from public.order_items x where x.order_id = o.id) then
    update public.orders set status = 'cancelled', cancel_reason = v_reason, kitchen_state = null where id = o.id;
  else
    perform private.recalc_round(o.id);
    perform private.kitchen_changed(o.id, 'Cancelled: ' || v_before);
  end if;
  perform private.bill_history(o.table_bill_id, o.id, 'Line cancelled (round ' || o.round_no || ')', v_before, null, v_reason);
  return jsonb_build_object('order_id', o.id);
end;
$$;

-- OWNERS: change a line's price (reason needed).
create function public.table_price_line(p_item uuid, p_price numeric, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  i        public.order_items%rowtype;
  o        public.orders%rowtype;
  v_reason text := left(trim(coalesce(p_reason, '')), 500);
  v_before text;
  v_after  text;
begin
  select * into i from public.order_items where id = p_item;
  if not found then
    raise exception 'Line not found' using errcode = '42501';
  end if;
  o := private.member_round(i.order_id);
  if not private.is_shop_owner(o.shop_id) then
    raise exception 'Only owners can change prices' using errcode = '42501';
  end if;
  if p_price is null or p_price < 0 or p_price > 100000 then
    raise exception 'Please enter a price from 0 to 100000';
  end if;
  if v_reason = '' then
    raise exception 'Please give a reason';
  end if;
  v_before := private.line_text(i);
  update public.order_items set unit_price = round(p_price, 2) where id = i.id;
  perform private.recalc_round(o.id);
  select private.line_text(x) into v_after from public.order_items x where x.id = i.id;
  perform private.bill_history(o.table_bill_id, o.id, 'Price changed (round ' || o.round_no || ')', v_before, v_after, v_reason);
  return jsonb_build_object('order_id', o.id);
end;
$$;

-- Move ONE round to another table: joins its open bill as the next round,
-- or opens a bill there. The phone that sent it follows (approval kept).
create function public.table_move_round(p_order uuid, p_table uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o      public.orders%rowtype := private.member_round(p_order);
  t      public.shop_tables%rowtype;
  src    public.table_bills%rowtype;
  dst    public.table_bills%rowtype;
  v_from text;
begin
  select * into src from public.table_bills where id = o.table_bill_id;
  select * into t from public.shop_tables where id = p_table and shop_id = o.shop_id;
  if not found then
    raise exception 'Table not found';
  end if;
  if t.id = src.table_id then
    raise exception 'This round is already on table %', t.name;
  end if;
  v_from := o.table_number;
  perform pg_advisory_xact_lock(hashtextextended('table:' || t.id::text, 0));
  select * into dst from public.table_bills where table_id = t.id and status = 'open' for update;
  if dst.id is null then
    dst := private.open_bill(o.shop_id, t.id, o.tva_rate, o.tva_included);
  end if;
  update public.orders
     set table_bill_id = dst.id, table_number = t.name,
         round_no = coalesce((select max(x.round_no) from public.orders x where x.table_bill_id = dst.id), 0) + 1
   where id = o.id;
  if o.device_hash is not null then
    insert into public.table_bill_devices (shop_id, bill_id, device_hash, status, approved_at, approved_by)
    select d.shop_id, dst.id, d.device_hash, d.status, d.approved_at, d.approved_by
    from public.table_bill_devices d where d.bill_id = src.id and d.device_hash = o.device_hash
    on conflict (bill_id, device_hash) do update
      set status = case when excluded.status = 'approved' then 'approved' else public.table_bill_devices.status end,
          last_seen_at = now();
  end if;
  -- The old bill emptied? Its phones follow this bill.
  update public.table_bills set merged_into = dst.id where id = src.id and status = 'cancelled';
  perform private.kitchen_changed(o.id, 'Moved to table ' || t.name);
  perform private.bill_history(src.id, o.id, 'Round ' || o.round_no || ' moved to table ' || t.name, v_from, t.name, null);
  perform private.bill_history(dst.id, o.id, 'Round moved here from table ' || v_from, v_from, t.name, null);
  return jsonb_build_object('order_id', o.id, 'bill_id', dst.id);
end;
$$;

-- Move a WHOLE bill: to a free table, or merged into that table's open bill
-- (its service % is kept; rounds renumbered by time).
create function public.table_move_bill(p_bill uuid, p_table uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b      public.table_bills%rowtype := private.member_bill_for_update(p_bill);
  t      public.shop_tables%rowtype;
  dst    public.table_bills%rowtype;
  v_from text;
  r      record;
begin
  if b.status <> 'open' then
    raise exception 'This bill is closed';
  end if;
  select * into t from public.shop_tables where id = p_table and shop_id = b.shop_id;
  if not found then
    raise exception 'Table not found';
  end if;
  if t.id = b.table_id then
    raise exception 'This bill is already on table %', t.name;
  end if;
  select name into v_from from public.shop_tables where id = b.table_id;
  perform pg_advisory_xact_lock(hashtextextended('table:' || t.id::text, 0));
  select * into dst from public.table_bills where table_id = t.id and status = 'open' for update;

  if dst.id is null then
    update public.table_bills set table_id = t.id, last_activity_at = now() where id = b.id;
    update public.orders set table_number = t.name where table_bill_id = b.id;
    for r in select id from public.orders where table_bill_id = b.id loop
      perform private.kitchen_changed(r.id, 'Moved to table ' || t.name);
    end loop;
    perform private.bill_history(b.id, null, 'Moved from table ' || v_from || ' to table ' || t.name, v_from, t.name, null);
    return jsonb_build_object('bill_id', b.id, 'merged', false);
  end if;

  -- Merge.
  update public.orders set table_bill_id = dst.id, table_number = t.name where table_bill_id = b.id;
  with x as (select o.id, row_number() over (order by o.created_at, o.round_no) as n
             from public.orders o where o.table_bill_id = dst.id)
  update public.orders o set round_no = x.n from x where o.id = x.id;
  insert into public.table_bill_devices (shop_id, bill_id, device_hash, status, approved_at, approved_by, last_seen_at)
  select d.shop_id, dst.id, d.device_hash, d.status, d.approved_at, d.approved_by, d.last_seen_at
  from public.table_bill_devices d where d.bill_id = b.id
  on conflict (bill_id, device_hash) do update
    set status = case when excluded.status = 'approved' then 'approved' else public.table_bill_devices.status end,
        last_seen_at = greatest(public.table_bill_devices.last_seen_at, excluded.last_seen_at);
  update public.table_bills
     set bill_asked_at = greatest(dst.bill_asked_at, b.bill_asked_at),
         receipt_phone = coalesce(dst.receipt_phone, b.receipt_phone)
   where id = dst.id;
  update public.table_bills set status = 'cancelled', merged_into = dst.id where id = b.id;
  for r in select id from public.orders where table_bill_id = dst.id loop
    perform private.kitchen_changed(r.id, 'Moved to table ' || t.name);
  end loop;
  perform private.bill_history(b.id, null, 'Merged into table ' || t.name, v_from, t.name, null);
  perform private.bill_history(dst.id, null, 'Bill of table ' || v_from || ' merged in', v_from, t.name, null);
  return jsonb_build_object('bill_id', dst.id, 'merged', true);
end;
$$;

-- Old typed-table dine-in orders (no bill): change the table number.
create function public.table_set_table(p_order uuid, p_name text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o      public.orders%rowtype := private.member_order_for_update(p_order);
  v_name text := upper(trim(coalesce(p_name, '')));
begin
  if o.method <> 'dine_in' or o.table_bill_id is not null then
    raise exception 'Use Move table for orders on a table bill';
  end if;
  if o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order is % and can''t be changed', o.status;
  end if;
  if v_name !~ '^[A-Z0-9]{1,20}$' then
    raise exception 'Table: letters and numbers only (1–20)';
  end if;
  update public.orders set table_number = v_name where id = o.id;
  perform private.kitchen_changed(o.id, 'Table ' || v_name);
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id, 'Table changed from ' || o.table_number || ' to ' || v_name, (select auth.uid()), 'Shop');
  return jsonb_build_object('order_id', o.id, 'table', v_name);
end;
$$;


-- =====================================================================
-- 10. STAFF: the bill
-- =====================================================================
-- Close the bill: Cash / Card / Whish → every round paid, the table is free,
-- every phone's session ends.
create function public.table_close_bill(p_bill uuid, p_paid_with text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype := private.member_bill_for_update(p_bill);
begin
  if b.status <> 'open' then
    raise exception 'This bill is not open';
  end if;
  if p_paid_with is null or p_paid_with not in ('cash', 'card', 'whish') then
    raise exception 'Please choose Cash, Card or Whish';
  end if;
  perform private.expire_held_rounds(b.shop_id);
  if exists (select 1 from public.orders o where o.table_bill_id = b.id and o.kitchen_state = 'held' and o.status = 'unconfirmed') then
    raise exception 'A round is still waiting for your OK — confirm or reject it first';
  end if;
  if not exists (select 1 from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')) then
    raise exception 'This bill has no rounds';
  end if;
  update public.orders set status = 'pending' where table_bill_id = b.id and status = 'unconfirmed';
  update public.orders set status = 'paid' where table_bill_id = b.id and status = 'pending';
  update public.orders set kitchen_state = 'done' where table_bill_id = b.id and kitchen_state in ('new', 'preparing', 'ready');
  update public.table_bills
     set status = 'closed', closed_at = now(), closed_by = (select auth.uid()), paid_with = p_paid_with,
         bill_asked_at = null
   where id = b.id;
  update public.shop_tables set waiter_called_at = null where id = b.table_id;
  perform private.bill_history(b.id, null, 'Bill closed (' || p_paid_with || ')', null, to_char(private.bill_total(b.id), 'FM999999990.00'), null);
  return jsonb_build_object('bill_id', b.id, 'status', 'closed', 'total', private.bill_total(b.id));
end;
$$;

-- OWNERS: reopen a bill closed TODAY (Beirut), with a reason. Rounds go back
-- to unpaid; the check number stays.
create function public.table_reopen_bill(p_bill uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b        public.table_bills%rowtype := private.member_bill_for_update(p_bill);
  v_reason text := left(trim(coalesce(p_reason, '')), 300);
begin
  if not private.is_shop_owner(b.shop_id) then
    raise exception 'Only owners can reopen a bill' using errcode = '42501';
  end if;
  if b.status <> 'closed' then
    raise exception 'Only closed bills can be reopened';
  end if;
  if (b.closed_at at time zone 'Asia/Beirut')::date <> (now() at time zone 'Asia/Beirut')::date then
    raise exception 'Only bills closed today can be reopened';
  end if;
  if v_reason = '' then
    raise exception 'Please give a reason';
  end if;
  if exists (select 1 from public.table_bills x where x.table_id = b.table_id and x.status = 'open') then
    raise exception 'This table has a new bill — close or move it first';
  end if;
  perform set_config('app.reopen_paid_order', 'on', true);
  update public.orders set status = 'pending' where table_bill_id = b.id and status = 'paid';
  perform set_config('app.reopen_paid_order', '', true);
  update public.table_bills
     set status = 'open', closed_at = null, closed_by = null, paid_with = null,
         reopened_at = now(), reopen_reason = v_reason, last_activity_at = now()
   where id = b.id;
  perform private.bill_history(b.id, null, 'Bill reopened', null, null, v_reason);
  return jsonb_build_object('bill_id', b.id, 'status', 'open');
end;
$$;

-- "Waiter!" / "Bill asked" handled (by table).
create function public.table_clear_call(p_table uuid, p_what text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid;
begin
  select shop_id into v_shop from public.shop_tables where id = p_table;
  if v_shop is null or not private.is_shop_member(v_shop) then
    raise exception 'Table not found' using errcode = '42501';
  end if;
  if p_what = 'waiter' then
    update public.shop_tables set waiter_called_at = null where id = p_table;
  elsif p_what = 'bill' then
    update public.table_bills set bill_asked_at = null where table_id = p_table and status = 'open';
  else
    raise exception 'Unknown call';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Board refresh: rounds waiting too long are cancelled (stock back).
create function public.table_expire_held(p_shop uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_shop_member(p_shop) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  return private.expire_held_rounds(p_shop);
end;
$$;


-- =====================================================================
-- 11. STAFF: blocked phones, pause table ordering
-- =====================================================================
create function public.block_device(p_order uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype := private.member_order_for_update(p_order);
  v_reason text := left(trim(coalesce(p_reason, '')), 300);
begin
  if o.device_hash is null then
    raise exception 'This order was not sent from a table phone';
  end if;
  if v_reason = '' then
    raise exception 'Please give a reason';
  end if;
  insert into public.blocked_devices (shop_id, device_hash, reason, order_id, blocked_by)
  values (o.shop_id, o.device_hash, v_reason, o.id, (select auth.uid()))
  on conflict (shop_id, device_hash) where unblocked_at is null do nothing;
  -- Its rounds still waiting for an OK are cancelled.
  update public.orders
     set status = 'cancelled', cancel_reason = 'Phone blocked', kitchen_state = null
   where shop_id = o.shop_id and device_hash = o.device_hash and kitchen_state = 'held' and status = 'unconfirmed';
  if o.table_bill_id is not null then
    perform private.bill_history(o.table_bill_id, o.id, 'Phone blocked (round ' || o.round_no || ')', null, null, v_reason);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- OWNERS unblock.
create function public.unblock_device(p_block uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid;
begin
  select shop_id into v_shop from public.blocked_devices where id = p_block and unblocked_at is null for update;
  if v_shop is null or not private.is_shop_owner(v_shop) then
    raise exception 'Only owners can unblock a phone' using errcode = '42501';
  end if;
  update public.blocked_devices set unblocked_at = now(), unblocked_by = (select auth.uid()) where id = p_block;
  return jsonb_build_object('ok', true);
end;
$$;

create function public.set_table_ordering_paused(p_shop uuid, p_paused boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_shop_member(p_shop) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  update public.shop_restaurant_settings set table_ordering_paused = coalesce(p_paused, false) where shop_id = p_shop;
  return jsonb_build_object('paused', coalesce(p_paused, false));
end;
$$;


-- =====================================================================
-- 12. OWNERS: the tables list + QR codes
-- =====================================================================
-- p_tables = [{id|null, name, seats|null, zone|null, visible}] in order.
-- Tables left out are removed (only if they never had a bill → else hide).
create function public.save_tables(p_shop uuid, p_tables jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e    record;
  v_id uuid;
  v_name text;
  v_bad text;
begin
  if not private.is_shop_owner(p_shop) then
    raise exception 'Only owners can change tables' using errcode = '42501';
  end if;
  if p_tables is null or jsonb_typeof(p_tables) <> 'array' or jsonb_array_length(p_tables) > 100 then
    raise exception 'Up to 100 tables';
  end if;
  if exists (select 1 from jsonb_array_elements(p_tables) x
             where jsonb_typeof(x) <> 'object'
                or upper(trim(coalesce(x ->> 'name', ''))) !~ '^[A-Z0-9]{1,20}$'
                or (x ? 'id' and jsonb_typeof(x -> 'id') <> 'null' and coalesce(x ->> 'id', '') !~* '^[0-9a-f-]{36}$')
                or (jsonb_typeof(x -> 'seats') = 'number' and (x ->> 'seats')::numeric not between 1 and 50)
                or (jsonb_typeof(x -> 'seats') not in ('number', 'null') and x ? 'seats')
                or char_length(coalesce(x ->> 'zone', '')) > 30
                or private.has_html_tag(coalesce(x ->> 'zone', ''))) then
    raise exception 'Table names: letters and numbers only (1–20); seats 1–50; zone up to 30 characters';
  end if;
  select upper(trim(x ->> 'name')) into v_bad from jsonb_array_elements(p_tables) x
  group by 1 having count(*) > 1 limit 1;
  if v_bad is not null then
    raise exception 'Two tables are called %', v_bad;
  end if;

  -- Removed tables.
  select t.name into v_bad from public.shop_tables t
  where t.shop_id = p_shop
    and t.id not in (select (x ->> 'id')::uuid from jsonb_array_elements(p_tables) x where coalesce(x ->> 'id', '') <> '')
    and exists (select 1 from public.table_bills b where b.table_id = t.id)
  limit 1;
  if v_bad is not null then
    raise exception 'Table % has bills — hide it instead of removing it', v_bad;
  end if;
  delete from public.shop_tables t
  where t.shop_id = p_shop
    and t.id not in (select (x ->> 'id')::uuid from jsonb_array_elements(p_tables) x where coalesce(x ->> 'id', '') <> '');

  -- Free the names first (renames may swap), then save in order.
  update public.shop_tables set name = 'Z' || upper(left(md5(id::text), 19)) where shop_id = p_shop;
  for e in select x, o from jsonb_array_elements(p_tables) with ordinality as l(x, o) loop
    v_name := upper(trim(e.x ->> 'name'));
    v_id := nullif(e.x ->> 'id', '')::uuid;
    if v_id is not null then
      update public.shop_tables
         set name = v_name, seats = (e.x ->> 'seats')::numeric::smallint,
             zone = nullif(trim(coalesce(e.x ->> 'zone', '')), ''),
             visible = coalesce((e.x ->> 'visible')::boolean, true), position = e.o
       where id = v_id and shop_id = p_shop;
      if not found then
        raise exception 'Table not found';
      end if;
      update public.orders o set table_number = v_name
      from public.table_bills b
      where o.table_bill_id = b.id and b.table_id = v_id and b.status = 'open';
    else
      insert into public.shop_tables (shop_id, name, seats, zone, visible, position)
      values (p_shop, v_name, (e.x ->> 'seats')::numeric::smallint, nullif(trim(coalesce(e.x ->> 'zone', '')), ''),
              coalesce((e.x ->> 'visible')::boolean, true), e.o);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'count', jsonb_array_length(p_tables));
end;
$$;

-- "New code": the old sticker / saved link stops working at once.
create function public.new_table_code(p_table uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid;
begin
  select shop_id into v_shop from public.shop_tables where id = p_table;
  if v_shop is null or not private.is_shop_owner(v_shop) then
    raise exception 'Only owners can make a new code' using errcode = '42501';
  end if;
  update public.shop_tables set code = encode(extensions.gen_random_bytes(16), 'hex') where id = p_table;
  return jsonb_build_object('ok', true);
end;
$$;


-- =====================================================================
-- 13. CUSTOMERS AT THE TABLE (server only: the app checks its signed
--     cookie, then calls these with the admin client). Never the device
--     hash, never names or phones.
-- =====================================================================
-- Opening a table link: is the code good, and is this phone's session
-- (p_bill from its cookie) still alive?
create function public.table_session(p_slug text, p_code text, p_device text, p_bill uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop public.shops%rowtype;
  v_rs   public.shop_restaurant_settings%rowtype;
  t      public.shop_tables%rowtype;
  b      public.table_bills%rowtype;
begin
  select * into v_shop from public.shops where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'table_code_invalid');
  end if;
  select * into v_rs from public.shop_restaurant_settings where shop_id = v_shop.id;
  select * into t from public.shop_tables where shop_id = v_shop.id and code = trim(coalesce(p_code, '')) and visible;
  if t.id is null or not coalesce(v_rs.restaurant_on and v_rs.dine_in_on, false) then
    return jsonb_build_object('ok', false, 'error', 'table_code_invalid');
  end if;
  b := private.device_bill(v_shop.id, p_bill, p_device, true);
  if b.id is not null then
    select * into t from public.shop_tables where id = b.table_id;
  end if;
  return jsonb_build_object('ok', true, 'table', t.name, 'zone', t.zone, 'keep', b.id is not null,
                            'bill_id', b.id, 'paused', v_rs.table_ordering_paused);
end;
$$;

-- "Your table's bill": rounds (this phone's cancelled ones too), totals.
create function public.table_bill_view(p_slug text, p_bill uuid, p_device text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop public.shops%rowtype;
  b      public.table_bills%rowtype;
  v_h    text := private.device_hash(p_device);
  v_rounds jsonb;
begin
  select * into v_shop from public.shops where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'ended', true);
  end if;
  perform private.expire_held_rounds(v_shop.id);
  b := private.device_bill(v_shop.id, p_bill, p_device, false);
  if b.id is null then
    return jsonb_build_object('ok', false, 'ended', true);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'round', o.round_no, 'at', o.created_at, 'mine', o.device_hash = v_h,
           'state', case when o.status in ('cancelled', 'refused') then
                           case when o.cancel_reason = 'Not confirmed in time' then 'expired' else 'rejected' end
                         when o.kitchen_state = 'held' then 'waiting'
                         when o.status = 'paid' or o.kitchen_state = 'done' then 'served'
                         when o.kitchen_state in ('preparing', 'ready') then 'kitchen'
                         else 'sent' end,
           'ready_at', o.ready_at,
           'subtotal', o.subtotal, 'total', o.total, 'tva', o.tva_amount,
           'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                       'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                       'unit_price', i.unit_price, 'total', i.unit_price * i.quantity,
                       'addons', (select jsonb_agg(a ->> 'name') from jsonb_array_elements(coalesce(i.addons, '[]'::jsonb)) a),
                       'removals', i.removals, 'note', i.kitchen_note, 'deal', i.deal_choices) order by i.created_at), '[]'::jsonb)
                     from public.order_items i where i.order_id = o.id)
         ) order by o.round_no), '[]'::jsonb)
    into v_rounds
  from public.orders o
  where o.table_bill_id = b.id
    and (o.status not in ('cancelled', 'refused') or o.device_hash = v_h);
  return jsonb_build_object(
    'ok', true,
    'ended', b.status <> 'open',
    'status', b.status,
    'bill_id', b.id,
    'table', (select t.name from public.shop_tables t where t.id = b.table_id),
    'check_number', b.check_number,
    'opened_at', b.opened_at,
    'rounds', v_rounds,
    'subtotal', coalesce((select sum(o.subtotal) from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')), 0),
    'tva', case when b.tva_rate is not null then jsonb_build_object(
             'rate', b.tva_rate, 'included', b.tva_included,
             'amount', coalesce((select sum(o.tva_amount) from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')), 0) + b.service_tva) end,
    'service_pct', b.service_pct,
    'service', b.service_amount,
    'total', private.bill_total(b.id),
    'bill_asked', b.bill_asked_at is not null,
    'waiter_called', exists (select 1 from public.shop_tables t where t.id = b.table_id and t.waiter_called_at > now() - interval '15 minutes')
  );
end;
$$;

-- "Ask for the bill" (+ optional phone for a WhatsApp copy) / "Call waiter"
-- (also before the first round: by the table code). At most once a minute each.
create function public.table_call(p_slug text, p_code text, p_bill uuid, p_device text, p_what text, p_phone text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop  public.shops%rowtype;
  b       public.table_bills%rowtype;
  v_table uuid;
  v_phone text;
begin
  select * into v_shop from public.shops where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'table_session_ended');
  end if;
  if private.device_hash(p_device) is null
     or exists (select 1 from public.blocked_devices bd where bd.shop_id = v_shop.id
                and bd.device_hash = private.device_hash(p_device) and bd.unblocked_at is null) then
    return jsonb_build_object('ok', false, 'error', 'device_blocked');
  end if;
  b := private.device_bill(v_shop.id, p_bill, p_device, true);
  if p_what = 'waiter' and b.id is null then
    select t.id into v_table from public.shop_tables t
    where t.shop_id = v_shop.id and t.code = trim(coalesce(p_code, '')) and t.visible;
    if v_table is null then
      return jsonb_build_object('ok', false, 'error', 'table_session_ended');
    end if;
    update public.shop_tables
       set waiter_called_at = case when waiter_called_at > now() - interval '1 minute' then waiter_called_at else now() end
     where id = v_table;
    return jsonb_build_object('ok', true);
  end if;
  if b.id is null then
    return jsonb_build_object('ok', false, 'error', 'table_session_ended');
  end if;
  if trim(coalesce(p_phone, '')) <> '' then
    begin
      v_phone := private.normalize_lb_phone(p_phone);
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'phone');
    end;
  end if;
  if p_what = 'bill' then
    update public.table_bills
       set bill_asked_at = case when bill_asked_at > now() - interval '1 minute' then bill_asked_at else now() end,
           receipt_phone = coalesce(v_phone, receipt_phone), last_activity_at = now()
     where id = b.id;
    if b.bill_asked_at is null or b.bill_asked_at <= now() - interval '1 minute' then
      perform private.bill_history(b.id, null, 'Bill asked', null, null, null, 'Customer');
    end if;
  elsif p_what = 'waiter' then
    update public.shop_tables
       set waiter_called_at = case when waiter_called_at > now() - interval '1 minute' then waiter_called_at else now() end
     where id = b.table_id;
  else
    return jsonb_build_object('ok', false, 'error', 'unknown');
  end if;
  update public.table_bill_devices set last_seen_at = now()
   where bill_id = b.id and device_hash = private.device_hash(p_device);
  return jsonb_build_object('ok', true);
end;
$$;


-- =====================================================================
-- 14. FUNCTION PERMISSIONS
-- =====================================================================
revoke all on function
  public.table_round_confirm(uuid), public.table_round_reject(uuid, text),
  public.table_add_items(uuid, uuid, jsonb), public.table_edit_line(uuid, integer, jsonb, text),
  public.table_cancel_line(uuid, text), public.table_price_line(uuid, numeric, text),
  public.table_move_round(uuid, uuid), public.table_move_bill(uuid, uuid), public.table_set_table(uuid, text),
  public.table_close_bill(uuid, text), public.table_reopen_bill(uuid, text), public.table_clear_call(uuid, text),
  public.table_expire_held(uuid), public.block_device(uuid, text), public.unblock_device(uuid),
  public.set_table_ordering_paused(uuid, boolean), public.save_tables(uuid, jsonb), public.new_table_code(uuid),
  public.table_session(text, text, text, uuid), public.table_bill_view(text, uuid, text),
  public.table_call(text, text, uuid, text, text, text)
  from public, anon, authenticated;

-- Members (the functions check owner / member themselves).
grant execute on function
  public.table_round_confirm(uuid), public.table_round_reject(uuid, text),
  public.table_add_items(uuid, uuid, jsonb), public.table_edit_line(uuid, integer, jsonb, text),
  public.table_cancel_line(uuid, text), public.table_price_line(uuid, numeric, text),
  public.table_move_round(uuid, uuid), public.table_move_bill(uuid, uuid), public.table_set_table(uuid, text),
  public.table_close_bill(uuid, text), public.table_reopen_bill(uuid, text), public.table_clear_call(uuid, text),
  public.table_expire_held(uuid), public.block_device(uuid, text), public.unblock_device(uuid),
  public.set_table_ordering_paused(uuid, boolean), public.save_tables(uuid, jsonb), public.new_table_code(uuid)
  to authenticated, service_role;

-- Server only (customers at the table, through the app).
grant execute on function
  public.table_session(text, text, text, uuid), public.table_bill_view(text, uuid, text),
  public.table_call(text, text, uuid, text, text, text)
  to service_role;
