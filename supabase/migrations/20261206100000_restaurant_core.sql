-- =====================================================================
-- STEP 10b — RESTAURANT MODE CORE, part A (data + back office)
--
--   1. Shop types: + café, home food
--   2. Opening hours: up to 2 time ranges per day + time helpers
--      (next opening, open until…) used by "sold out today", busy mode
--      and (part C) order for later
--   3. Items: kind (item / meal deal), leave-out list, kitchen note,
--      dish badges, spicy, calories, serves, sold out today, available
--      hours, "goes well with"
--   4. Add-on groups + options (+ owner-only costs), linked to items
--   5. Meal deals: steps + allowed items (+ owner-only upgrade costs)
--   6. Restaurant settings (one row per shop) + pause / busy
--   7. Orders: dine-in + table number, scheduled time, prep time;
--      order lines: snapshots of add-ons / removals / note / deal choices
--   8. Functions: save_addon_group, delete_addon_group, save_deal,
--      save_item_menu, set_sold_out_today, set_busy, set_orders_paused,
--      reorder_menu
--
-- Owner texts are {en, ar, fr} objects (add-on names, leave-out names,
-- deal step names). Costs are OWNERS ONLY, never shown to staff or
-- customers. New tables can only be changed through the functions
-- below (one place that checks everything).
-- =====================================================================


-- =====================================================================
-- 1. SHOP TYPES
-- =====================================================================
alter table public.shops drop constraint shops_shop_type_check;
alter table public.shops
  add constraint shops_shop_type_check
  check (shop_type in ('fashion', 'kids', 'beauty', 'perfume', 'jewellery', 'electronics', 'supplements',
                       'restaurant', 'cafe', 'sweets', 'home_food', 'gifts', 'home', 'toys', 'other'));


-- =====================================================================
-- 2. OPENING HOURS: 2 ranges per day + time helpers (Lebanon time)
-- =====================================================================
-- {"mon": {"open": true, "from": "12:00", "to": "15:00", "from2": "18:00", "to2": "01:00"}, …}
-- Range 1 must end the same day when there is a range 2; range 2 starts
-- after range 1 ends and may close after midnight.
create or replace function private.hours_ok(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and not exists (select 1 from jsonb_object_keys(p) k where k not in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))
    and not exists (
      select 1 from jsonb_each(p) d
      where jsonb_typeof(d.value) <> 'object'
         or jsonb_typeof(d.value -> 'open') <> 'boolean'
         or exists (select 1 from jsonb_object_keys(d.value) k where k not in ('open', 'from', 'to', 'from2', 'to2'))
         or ((d.value ->> 'open')::boolean and (
               coalesce(d.value ->> 'from', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or coalesce(d.value ->> 'to', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or (d.value ->> 'from') = (d.value ->> 'to')))
         or ((d.value ? 'from2' or d.value ? 'to2') and (
               not (d.value ->> 'open')::boolean
            or coalesce(d.value ->> 'from2', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or coalesce(d.value ->> 'to2', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or (d.value ->> 'from2') = (d.value ->> 'to2')
            or (d.value ->> 'to') <= (d.value ->> 'from')      -- range 1 ends the same day
            or (d.value ->> 'from2') < (d.value ->> 'to')))    -- range 2 starts after range 1
    )
  );
$$;

-- Every open time range of the Lebanon days p_from … p_from + p_days, as
-- real moments. A range whose end is not after its start closes after
-- midnight (the next day). Mirrored in lib/storefront/hours.ts.
create function private.hour_ranges(p_hours jsonb, p_from date, p_days integer)
returns table (starts timestamptz, ends timestamptz)
language sql stable set search_path = ''
as $$
  select (x.d + r.f::time) at time zone 'Asia/Beirut',
         (x.d + r.t::time + case when r.t::time <= r.f::time then interval '1 day' else interval '0' end) at time zone 'Asia/Beirut'
  from generate_series(p_from::timestamp, (p_from + p_days)::timestamp, interval '1 day') g(dd)
  cross join lateral (select g.dd::date as d) x
  cross join lateral (select p_hours -> (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[extract(isodow from x.d)::int] as v) y
  cross join lateral (values (y.v ->> 'from', y.v ->> 'to'), (y.v ->> 'from2', y.v ->> 'to2')) r(f, t)
  where p_hours is not null
    and jsonb_typeof(y.v) = 'object'
    and (y.v ->> 'open') = 'true'
    and r.f is not null and r.t is not null;
$$;

-- The next midnight in Lebanon after a moment.
create function private.next_beirut_midnight(p_at timestamptz)
returns timestamptz
language sql stable set search_path = ''
as $$ select (((p_at at time zone 'Asia/Beirut')::date + 1)::timestamp) at time zone 'Asia/Beirut' $$;

-- When the shop next OPENS after p_at ("sold out today" comes back then).
-- No hours, or no open day in the next week → the next midnight in Lebanon.
create function private.next_opening(p_hours jsonb, p_at timestamptz)
returns timestamptz
language sql stable set search_path = ''
as $$
  select coalesce(
    (select min(r.starts) from private.hour_ranges(p_hours, (p_at at time zone 'Asia/Beirut')::date - 1, 9) r where r.starts > p_at),
    private.next_beirut_midnight(p_at));
$$;

-- Open at p_at? null = can't tell (no hours given).
create function private.is_open_at(p_hours jsonb, p_at timestamptz)
returns boolean
language sql stable set search_path = ''
as $$
  select case when p_hours is null then null
              else exists (select 1 from private.hour_ranges(p_hours, (p_at at time zone 'Asia/Beirut')::date - 1, 1) r
                           where r.starts <= p_at and p_at < r.ends) end;
$$;

-- When the current open range ends ("busy" switches off then). Closed or
-- no hours → the next midnight in Lebanon.
create function private.open_until(p_hours jsonb, p_at timestamptz)
returns timestamptz
language sql stable set search_path = ''
as $$
  select coalesce(
    (select max(r.ends) from private.hour_ranges(p_hours, (p_at at time zone 'Asia/Beirut')::date - 1, 1) r
     where r.starts <= p_at and p_at < r.ends),
    private.next_beirut_midnight(p_at));
$$;

revoke all on function private.hour_ranges(jsonb, date, integer), private.next_beirut_midnight(timestamptz),
  private.next_opening(jsonb, timestamptz), private.is_open_at(jsonb, timestamptz), private.open_until(jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function private.hour_ranges(jsonb, date, integer), private.next_beirut_midnight(timestamptz),
  private.next_opening(jsonb, timestamptz), private.is_open_at(jsonb, timestamptz), private.open_until(jsonb, timestamptz)
  to authenticated, service_role;


-- =====================================================================
-- 3. ITEMS (any shop can use them; restaurants by default)
-- =====================================================================
-- A list of short owner texts: [{"en": "Onions"}, {"en": "Pickles", "ar": "…"}],
-- each with some text, plain, max p_len characters.
create function private.is_text_list(p jsonb, p_items integer, p_len integer)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null
     and jsonb_typeof(p) = 'array'
     and jsonb_array_length(p) <= p_items
     and not exists (
       select 1 from jsonb_array_elements(p) e
       where jsonb_typeof(e) <> 'object'
          or not private.is_localized(e, p_len)
          or not exists (select 1 from jsonb_each_text(e) v where trim(v.value) <> ''));
$$;

-- One owner text {en, ar, fr} with some text, max p_len characters.
create function private.is_name(p jsonb, p_len integer)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null and jsonb_typeof(p) = 'object' and private.is_localized(p, p_len)
     and exists (select 1 from jsonb_each_text(p) v where trim(v.value) <> '');
$$;

revoke all on function private.is_text_list(jsonb, integer, integer), private.is_name(jsonb, integer) from public, anon, authenticated;
grant execute on function private.is_text_list(jsonb, integer, integer), private.is_name(jsonb, integer) to authenticated, service_role;

alter table public.products
  add column kind            text not null default 'item' check (kind in ('item', 'deal')),
  add column leave_out       jsonb not null default '[]'::jsonb,        -- free removals [{en…}], max 12
  add column kitchen_note_on boolean not null default false,            -- customer may write a note (max 140)
  add column dish_badges     text[] not null default '{}',
  add column spicy           smallint not null default 0 check (spicy between 0 and 3),
  add column calories        integer check (calories between 0 and 10000),
  add column serves          smallint check (serves between 1 and 50),
  add column sold_out_until  timestamptz,                               -- "sold out today": back at the next opening
  add column avail_from      time,                                      -- available hours, e.g. breakfast 07:00–11:00
  add column avail_to        time,
  add column avail_mode      text not null default 'hide' check (avail_mode in ('hide', 'show')),
  add column goes_with       uuid[] not null default '{}',              -- "Goes well with" (same shop, max 6)
  add constraint products_leave_out_ok check (private.is_text_list(leave_out, 12, 40)),
  add constraint products_dish_badges_ok
    check (dish_badges <@ array['vegetarian', 'vegan', 'gluten_free', 'halal', 'nuts', 'sesame', 'chefs_pick', 'limited']::text[]
           and cardinality(dish_badges) <= 8),
  add constraint products_avail_pair check ((avail_from is null) = (avail_to is null) and (avail_from is null or avail_from <> avail_to)),
  add constraint products_goes_with_max check (cardinality(goes_with) <= 6);

-- "Goes well with": only items of the same shop, never itself.
create function private.check_goes_with()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if cardinality(new.goes_with) > 0 and (
       new.id = any(new.goes_with)
    or (select count(*) from public.products p where p.id = any(new.goes_with) and p.shop_id = new.shop_id)
       <> (select count(distinct x) from unnest(new.goes_with) x)) then
    raise exception 'Goes well with: pick other items of this shop.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger products_goes_with_check
  before insert or update of goes_with on public.products
  for each row execute function private.check_goes_with();

-- A meal deal has no option types (its steps are the choices).
create function private.no_options_on_deals()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.products p where p.id = new.product_id and p.kind = 'deal') then
    raise exception 'A meal deal has no options — its steps are the choices.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger product_option_types_not_on_deals
  before insert on public.product_option_types
  for each row execute function private.no_options_on_deals();


-- =====================================================================
-- 4. ADD-ON GROUPS ("Choose your bread", "Extras"…)
-- =====================================================================
create table public.addon_groups (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  name        jsonb not null check (private.is_name(name, 40)),
  required    boolean not null default false,
  min_choices smallint not null default 0 check (min_choices between 0 and 20),
  max_choices smallint not null default 1 check (max_choices between 1 and 20),
  position    integer not null default 0,
  unique (id, shop_id),
  check (min_choices <= max_choices),
  check (not required or min_choices >= 1)
);
create index addon_groups_shop_idx on public.addon_groups (shop_id, position);

create table public.addon_options (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  shop_id        uuid not null,
  group_id       uuid not null,
  name           jsonb not null check (private.is_name(name, 40)),
  price          numeric(10,2) not null default 0 check (price between 0 and 10000),   -- $0 allowed
  sold_out_until timestamptz,
  position       integer not null default 0,
  unique (id, shop_id),
  foreign key (group_id, shop_id) references public.addon_groups (id, shop_id) on delete cascade
);
create index addon_options_group_idx on public.addon_options (group_id, position);

-- Which groups an item uses (one group → many items), in order.
create table public.product_addon_groups (
  shop_id    uuid not null,
  product_id uuid not null,
  group_id   uuid not null,
  position   integer not null default 0,
  primary key (product_id, group_id),
  foreign key (product_id, shop_id) references public.products (id, shop_id) on delete cascade,
  foreign key (group_id, shop_id) references public.addon_groups (id, shop_id) on delete cascade
);
create index product_addon_groups_group_idx on public.product_addon_groups (group_id);

-- OWNERS ONLY: what an add-on option costs the shop (profit, Step 15).
create table public.addon_option_costs (
  option_id  uuid primary key,
  shop_id    uuid not null,
  cost       numeric(10,2) not null check (cost between 0 and 10000),
  updated_at timestamptz not null default now(),
  foreign key (option_id, shop_id) references public.addon_options (id, shop_id) on delete cascade
);


-- =====================================================================
-- 5. MEAL DEALS (a product of kind 'deal' + 2–4 steps)
-- =====================================================================
create table public.deal_steps (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null,
  deal_id    uuid not null,
  name       jsonb not null check (private.is_name(name, 40)),     -- "Choose your burger"
  position   smallint not null check (position between 1 and 4),
  unique (id, shop_id),
  unique (deal_id, position),
  foreign key (deal_id, shop_id) references public.products (id, shop_id) on delete cascade
);

create table public.deal_step_items (
  id            uuid primary key default gen_random_uuid(),
  shop_id       uuid not null,
  step_id       uuid not null,
  product_id    uuid not null,
  upgrade_price numeric(10,2) not null default 0 check (upgrade_price between 0 and 10000),
  position      integer not null default 0,
  unique (id, shop_id),
  unique (step_id, product_id),
  foreign key (step_id, shop_id) references public.deal_steps (id, shop_id) on delete cascade,
  foreign key (product_id, shop_id) references public.products (id, shop_id) on delete cascade
);
create index deal_step_items_product_idx on public.deal_step_items (product_id);

-- OWNERS ONLY: what an upgrade costs the shop.
create table public.deal_item_costs (
  step_item_id uuid primary key,
  shop_id      uuid not null,
  cost         numeric(10,2) not null check (cost between 0 and 10000),
  updated_at   timestamptz not null default now(),
  foreign key (step_item_id, shop_id) references public.deal_step_items (id, shop_id) on delete cascade
);


-- =====================================================================
-- 6. RESTAURANT SETTINGS (one row per shop) + PAUSE
-- =====================================================================
create table public.shop_restaurant_settings (
  shop_id           uuid primary key references public.shops (id) on delete cascade,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  restaurant_on     boolean not null default false,   -- menu tools, kitchen board, quick controls
  addons_on         boolean not null default false,   -- add-on groups on the item page
  badges_on         boolean not null default false,   -- dish badges + dietary filters
  upsells_on        boolean not null default false,   -- "Goes well with" + "Complete your meal"
  deals_on          boolean not null default false,   -- meal deals
  hours_ordering_on boolean not null default false,   -- orders only while open (opening hours)
  closed_mode       text not null default 'later' check (closed_mode in ('none', 'later')),  -- while closed
  later_on          boolean not null default false,   -- "order for later" (time slots)
  slot_minutes      smallint not null default 30 check (slot_minutes in (15, 30, 60)),
  slot_max_orders   smallint check (slot_max_orders between 1 and 500),     -- null = no limit
  prep_min          smallint check (prep_min between 1 and 240),
  prep_max          smallint check (prep_max between 1 and 240),
  busy_minutes      smallint not null default 0 check (busy_minutes in (0, 15, 30)),
  busy_until        timestamptz,                      -- busy switches off at closing
  dine_in_on        boolean not null default false,
  kitchen_sound_on  boolean not null default true,
  cart_upsell       uuid[] not null default '{}',     -- "Complete your meal" (max 6, same shop)
  check ((prep_min is null) = (prep_max is null) and (prep_min is null or prep_min <= prep_max)),
  check (cardinality(cart_upsell) <= 6)
);

-- "Complete your meal": items of the same shop only.
create function private.check_cart_upsell()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if cardinality(new.cart_upsell) > 0
     and (select count(*) from public.products p where p.id = any(new.cart_upsell) and p.shop_id = new.shop_id)
         <> (select count(distinct x) from unnest(new.cart_upsell) x) then
    raise exception 'Complete your meal: pick items of this shop.' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger shop_restaurant_settings_check
  before insert or update on public.shop_restaurant_settings
  for each row execute function private.check_cart_upsell();

-- Every shop has a row (new shops too). Food shops start with the menu tools on.
create function private.add_restaurant_settings()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.shop_restaurant_settings (shop_id, restaurant_on, addons_on, badges_on, upsells_on)
  values (new.id, new.shop_type in ('restaurant', 'cafe', 'sweets', 'home_food'),
          new.shop_type in ('restaurant', 'cafe', 'sweets', 'home_food'),
          new.shop_type in ('restaurant', 'cafe', 'sweets', 'home_food'),
          new.shop_type in ('restaurant', 'cafe', 'sweets', 'home_food'))
  on conflict (shop_id) do nothing;
  return new;
end;
$$;
create trigger shops_add_restaurant_settings
  after insert on public.shops
  for each row execute function private.add_restaurant_settings();

insert into public.shop_restaurant_settings (shop_id, restaurant_on, addons_on, badges_on, upsells_on)
select s.id, f, f, f, f
from public.shops s
cross join lateral (select s.shop_type in ('restaurant', 'cafe', 'sweets', 'home_food') as f) x
on conflict (shop_id) do nothing;

-- PAUSE ORDERS = the shop's open/closed switch, marked as a pause (the
-- shop page then says "Not taking orders right now"). Re-opening in any
-- way ends the pause.
alter table public.shops add column orders_paused_at timestamptz;

create function private.end_pause_on_open()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.accepting_orders then
    new.orders_paused_at := null;
  end if;
  return new;
end;
$$;
create trigger shops_end_pause_on_open
  before update of accepting_orders on public.shops
  for each row execute function private.end_pause_on_open();


-- =====================================================================
-- 7. ORDERS: dine-in, scheduled time, prep time; line snapshots
-- =====================================================================
-- ONE moment for scheduled orders: the existing fulfil_date (day, Lebanon)
-- + fulfil_time (the slot's start). No time = any time that day / ASAP.
alter table public.orders drop constraint orders_method_check;
alter table public.orders
  add constraint orders_method_check check (method in ('pickup', 'delivery', 'dine_in')),
  add column table_number text check (table_number ~ '^[A-Za-z0-9]{1,20}$'),
  add column fulfil_time  time,
  add column prep_minutes smallint check (prep_minutes between 1 and 600),
  add column ready_at     timestamptz,
  add constraint orders_time_needs_day check (fulfil_time is null or fulfil_date is not null),
  add constraint orders_table_only_dine_in check (table_number is null or method = 'dine_in'),
  -- Dine-in: a table, no delivery fee, no address.
  add constraint orders_dine_in_ok
    check (method <> 'dine_in' or (table_number is not null and delivery_fee = 0
           and governorate is null and district is null and city is null
           and neighbourhood is null and street is null and details is null));
create index orders_slot_idx on public.orders (shop_id, fulfil_date, fulfil_time) where fulfil_time is not null;

-- Order lines keep what was chosen, as it was (later changes never touch
-- placed orders). extras_cost = OWNERS ONLY (never granted, like cost).
alter table public.order_items
  add column addons       jsonb,        -- [{group, name, price}]
  add column removals     jsonb,        -- ["Onions", …] in the customer's language
  add column kitchen_note text check (char_length(kitchen_note) between 1 and 140),
  add column deal_choices jsonb,        -- [{step, item, upgrade_price, addons…}]
  add column extras_cost  numeric(10,2) check (extras_cost >= 0),
  add constraint order_items_snapshots_plain
    check (private.is_plain_json(addons) and private.is_plain_json(removals) and private.is_plain_json(deal_choices));
grant select (addons, removals, kitchen_note, deal_choices) on public.order_items to authenticated;


-- =====================================================================
-- RLS + GRANTS (tables are read-only for apps: changes go through the
-- functions below)
-- =====================================================================
alter table public.addon_groups             enable row level security;
alter table public.addon_options            enable row level security;
alter table public.product_addon_groups     enable row level security;
alter table public.addon_option_costs       enable row level security;
alter table public.deal_steps               enable row level security;
alter table public.deal_step_items          enable row level security;
alter table public.deal_item_costs          enable row level security;
alter table public.shop_restaurant_settings enable row level security;

-- Public: the menu of ACTIVE shops. Members: their own shop, always.
create policy "Public can view add-on groups of active shops" on public.addon_groups
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their add-on groups" on public.addon_groups
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Public can view add-on options of active shops" on public.addon_options
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their add-on options" on public.addon_options
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Public can view item add-on links of active shops" on public.product_addon_groups
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their item add-on links" on public.product_addon_groups
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Public can view deal steps of active shops" on public.deal_steps
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their deal steps" on public.deal_steps
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Public can view deal choices of active shops" on public.deal_step_items
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their deal choices" on public.deal_step_items
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Public can view restaurant settings of active shops" on public.shop_restaurant_settings
  for select to anon, authenticated using (exists (select 1 from public.shops s where s.id = shop_id and s.is_active));
create policy "Members can view their restaurant settings" on public.shop_restaurant_settings
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Owners can change their restaurant settings" on public.shop_restaurant_settings
  for update to authenticated using (private.is_shop_owner(shop_id)) with check (private.is_shop_owner(shop_id));
-- Costs: owners only (like product_costs).
create policy "Owners can view add-on costs" on public.addon_option_costs
  for select to authenticated using (private.is_shop_owner(shop_id));
create policy "Owners can view deal upgrade costs" on public.deal_item_costs
  for select to authenticated using (private.is_shop_owner(shop_id));

revoke all on public.addon_groups, public.addon_options, public.product_addon_groups, public.addon_option_costs,
  public.deal_steps, public.deal_step_items, public.deal_item_costs, public.shop_restaurant_settings
  from public, anon, authenticated;
grant select on public.addon_groups, public.addon_options, public.product_addon_groups,
  public.deal_steps, public.deal_step_items, public.shop_restaurant_settings to anon, authenticated;
grant select on public.addon_option_costs, public.deal_item_costs to authenticated;
-- Owners change the settings directly (RLS = owners); busy is a function (members).
grant update (restaurant_on, addons_on, badges_on, upsells_on, deals_on, hours_ordering_on, closed_mode,
              later_on, slot_minutes, slot_max_orders, prep_min, prep_max, dine_in_on, kitchen_sound_on, cart_upsell)
  on public.shop_restaurant_settings to authenticated;
grant all on public.addon_groups, public.addon_options, public.product_addon_groups, public.addon_option_costs,
  public.deal_steps, public.deal_step_items, public.deal_item_costs, public.shop_restaurant_settings to service_role;


-- =====================================================================
-- 8. FUNCTIONS
-- =====================================================================

-- Save one add-on group with its options (members). p_data:
-- {"id": null|uuid, "name": {"en": "Extras"}, "required": false, "min": 0, "max": 3,
--  "options": [{"id": null|uuid, "name": {"en": "Cheese"}, "price": 1, "cost": 0.4}]}
-- Options keep their id (and "sold out today") between saves. Costs: owners
-- only — a staff save never changes them. Returns the group id.
create function public.save_addon_group(p_shop_id uuid, p_data jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_owner    boolean := private.is_shop_owner(p_shop_id);
  v_id       uuid := nullif(p_data ->> 'id', '')::uuid;
  v_required boolean := coalesce((p_data ->> 'required')::boolean, false);
  v_min      integer := coalesce((p_data ->> 'min')::integer, 0);
  v_max      integer := coalesce((p_data ->> 'max')::integer, 1);
  v_count    integer;
  v_keep     uuid[] := '{}';
  v_opt      jsonb;
  v_opt_id   uuid;
  v_pos      integer := 0;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Only members of this shop can do this.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_data) <> 'object' or jsonb_typeof(p_data -> 'options') <> 'array' then
    raise exception 'Add-on group: missing data.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_data -> 'options');
  if v_count < 1 or v_count > 30 then
    raise exception 'An add-on group needs 1 to 30 choices.' using errcode = '22023';
  end if;
  if v_required and v_min < 1 then v_min := 1; end if;
  if not v_required then v_min := 0; end if;
  if v_max < greatest(v_min, 1) or v_max > v_count then
    raise exception 'Add-on group: "up to" must be between % and %.', greatest(v_min, 1), v_count using errcode = '22023';
  end if;

  if v_id is null then
    if (select count(*) from public.addon_groups where shop_id = p_shop_id) >= 50 then
      raise exception 'A shop can have up to 50 add-on groups.' using errcode = '22023';
    end if;
    insert into public.addon_groups (shop_id, name, required, min_choices, max_choices, position)
    values (p_shop_id, p_data -> 'name', v_required, v_min, v_max,
            coalesce((select max(position) + 1 from public.addon_groups where shop_id = p_shop_id), 1))
    returning id into v_id;
  else
    update public.addon_groups
       set name = p_data -> 'name', required = v_required, min_choices = v_min, max_choices = v_max
     where id = v_id and shop_id = p_shop_id;
    if not found then
      raise exception 'Add-on group not found.' using errcode = 'P0002';
    end if;
  end if;

  for v_opt in select * from jsonb_array_elements(p_data -> 'options') loop
    v_pos := v_pos + 1;
    v_opt_id := nullif(v_opt ->> 'id', '')::uuid;
    if v_opt_id is not null and exists (select 1 from public.addon_options where id = v_opt_id and group_id = v_id) then
      update public.addon_options
         set name = v_opt -> 'name', price = coalesce((v_opt ->> 'price')::numeric, 0), position = v_pos
       where id = v_opt_id;
    else
      insert into public.addon_options (shop_id, group_id, name, price, position)
      values (p_shop_id, v_id, v_opt -> 'name', coalesce((v_opt ->> 'price')::numeric, 0), v_pos)
      returning id into v_opt_id;
    end if;
    v_keep := v_keep || v_opt_id;
    if v_owner and v_opt ? 'cost' then
      if v_opt -> 'cost' = 'null'::jsonb then
        delete from public.addon_option_costs where option_id = v_opt_id;
      else
        insert into public.addon_option_costs (option_id, shop_id, cost)
        values (v_opt_id, p_shop_id, (v_opt ->> 'cost')::numeric)
        on conflict (option_id) do update set cost = excluded.cost, updated_at = now();
      end if;
    end if;
  end loop;
  delete from public.addon_options where group_id = v_id and not (id = any(v_keep));
  return v_id;
end;
$$;

-- Delete an add-on group (owners, like deleting items). Items lose the link.
create function public.delete_addon_group(p_group_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid := (select shop_id from public.addon_groups where id = p_group_id);
begin
  if v_shop is null or not private.is_shop_owner(v_shop) then
    raise exception 'Only owners can delete add-on groups.' using errcode = '42501';
  end if;
  delete from public.addon_groups where id = p_group_id;
end;
$$;

-- A product's menu fields (members). p_data keys (all optional):
-- dish_badges, spicy, calories, serves, leave_out, kitchen_note_on,
-- avail_from, avail_to, avail_mode, goes_with, addon_groups (ids, in order, max 10).
create function public.save_item_menu(p_product_id uuid, p_data jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop uuid := (select shop_id from public.products where id = p_product_id);
  v_groups uuid[];
begin
  if v_shop is null or not private.is_shop_member(v_shop) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_data) <> 'object' then
    raise exception 'Missing data.' using errcode = '22023';
  end if;

  update public.products set
    dish_badges     = case when p_data ? 'dish_badges' then array(select jsonb_array_elements_text(p_data -> 'dish_badges')) else dish_badges end,
    spicy           = case when p_data ? 'spicy' then coalesce((p_data ->> 'spicy')::smallint, 0) else spicy end,
    calories        = case when p_data ? 'calories' then (p_data ->> 'calories')::integer else calories end,
    serves          = case when p_data ? 'serves' then (p_data ->> 'serves')::smallint else serves end,
    leave_out       = case when p_data ? 'leave_out' then coalesce(p_data -> 'leave_out', '[]'::jsonb) else leave_out end,
    kitchen_note_on = case when p_data ? 'kitchen_note_on' then coalesce((p_data ->> 'kitchen_note_on')::boolean, false) else kitchen_note_on end,
    avail_from      = case when p_data ? 'avail_from' then (p_data ->> 'avail_from')::time else avail_from end,
    avail_to        = case when p_data ? 'avail_to' then (p_data ->> 'avail_to')::time else avail_to end,
    avail_mode      = case when p_data ? 'avail_mode' then coalesce(p_data ->> 'avail_mode', 'hide') else avail_mode end,
    goes_with       = case when p_data ? 'goes_with' then array(select (jsonb_array_elements_text(p_data -> 'goes_with'))::uuid) else goes_with end
  where id = p_product_id;

  if p_data ? 'addon_groups' then
    v_groups := array(select (jsonb_array_elements_text(p_data -> 'addon_groups'))::uuid);
    if cardinality(v_groups) > 10 then
      raise exception 'An item can use up to 10 add-on groups.' using errcode = '22023';
    end if;
    if (select count(*) from public.addon_groups g where g.id = any(v_groups) and g.shop_id = v_shop)
       <> (select count(distinct x) from unnest(v_groups) x) then
      raise exception 'Add-on groups: pick groups of this shop.' using errcode = '22023';
    end if;
    delete from public.product_addon_groups where product_id = p_product_id;
    insert into public.product_addon_groups (shop_id, product_id, group_id, position)
    select v_shop, p_product_id, g, o from unnest(v_groups) with ordinality as u(g, o);
  end if;
end;
$$;

-- Meal deal steps (members). p_steps = null → back to a normal item.
-- [{"name": {"en": "Burger"}, "items": [{"product_id": uuid, "upgrade_price": 0, "cost": 0.5}]}]
-- 2–4 steps, 1–30 items each, items of this shop (not deals). Costs:
-- owners only — a staff save keeps the costs that were there.
create function public.save_deal(p_product_id uuid, p_steps jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop  uuid := (select shop_id from public.products where id = p_product_id);
  v_owner boolean;
  v_step  jsonb;
  v_item  jsonb;
  v_pos   integer := 0;
  v_ipos  integer;
  v_step_id uuid;
  v_item_id uuid;
  v_prod  uuid;
  v_old   jsonb;
begin
  if v_shop is null or not private.is_shop_member(v_shop) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  v_owner := private.is_shop_owner(v_shop);

  -- Costs that were there (staff saves keep them): "<step>:<product>" → cost.
  select coalesce(jsonb_object_agg(s.position || ':' || i.product_id, c.cost), '{}'::jsonb) into v_old
  from public.deal_steps s
  join public.deal_step_items i on i.step_id = s.id
  join public.deal_item_costs c on c.step_item_id = i.id
  where s.deal_id = p_product_id;

  delete from public.deal_steps where deal_id = p_product_id;

  if p_steps is null or p_steps = 'null'::jsonb then
    update public.products set kind = 'item' where id = p_product_id;
    return;
  end if;
  if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 2 and 4 then
    raise exception 'A meal deal has 2 to 4 steps.' using errcode = '22023';
  end if;
  if exists (select 1 from public.product_option_types where product_id = p_product_id) then
    raise exception 'A meal deal has no options — remove its options first.' using errcode = '22023';
  end if;
  update public.products set kind = 'deal' where id = p_product_id;

  for v_step in select * from jsonb_array_elements(p_steps) loop
    v_pos := v_pos + 1;
    if jsonb_typeof(v_step -> 'items') <> 'array' or jsonb_array_length(v_step -> 'items') not between 1 and 30 then
      raise exception 'Each step needs 1 to 30 items.' using errcode = '22023';
    end if;
    insert into public.deal_steps (shop_id, deal_id, name, position)
    values (v_shop, p_product_id, v_step -> 'name', v_pos)
    returning id into v_step_id;
    v_ipos := 0;
    for v_item in select * from jsonb_array_elements(v_step -> 'items') loop
      v_ipos := v_ipos + 1;
      v_prod := (v_item ->> 'product_id')::uuid;
      if not exists (select 1 from public.products p where p.id = v_prod and p.shop_id = v_shop and p.kind = 'item') then
        raise exception 'Meal deal: pick items of this shop (not other deals).' using errcode = '22023';
      end if;
      insert into public.deal_step_items (shop_id, step_id, product_id, upgrade_price, position)
      values (v_shop, v_step_id, v_prod, coalesce((v_item ->> 'upgrade_price')::numeric, 0), v_ipos)
      returning id into v_item_id;
      if v_owner then
        if v_item ? 'cost' and v_item -> 'cost' <> 'null'::jsonb then
          insert into public.deal_item_costs (step_item_id, shop_id, cost) values (v_item_id, v_shop, (v_item ->> 'cost')::numeric);
        end if;
      elsif v_old ? (v_pos || ':' || v_prod) then
        insert into public.deal_item_costs (step_item_id, shop_id, cost) values (v_item_id, v_shop, (v_old ->> (v_pos || ':' || v_prod))::numeric);
      end if;
    end loop;
  end loop;
end;
$$;

-- "Sold out today" (members): an item ('item') or an add-on option
-- ('option'). Back by itself at the shop's next opening (no hours: next
-- midnight in Lebanon). Returns when it comes back (null = available).
create function public.set_sold_out_today(p_kind text, p_id uuid, p_on boolean)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  v_shop  uuid;
  v_until timestamptz;
begin
  if p_kind = 'item' then
    v_shop := (select shop_id from public.products where id = p_id);
  elsif p_kind = 'option' then
    v_shop := (select shop_id from public.addon_options where id = p_id);
  end if;
  if v_shop is null or not private.is_shop_member(v_shop) then
    raise exception 'Not found.' using errcode = 'P0002';
  end if;
  v_until := case when p_on then private.next_opening((select hours from public.shops where id = v_shop), now()) end;
  if p_kind = 'item' then
    update public.products set sold_out_until = v_until where id = p_id;
  else
    update public.addon_options set sold_out_until = v_until where id = p_id;
  end if;
  return v_until;
end;
$$;

-- Busy mode (members): +15 / +30 minutes on the shown time, off at
-- closing (no hours: at midnight). 0 = off. Returns when it ends.
create function public.set_busy(p_shop_id uuid, p_minutes integer)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  v_until timestamptz;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Only members of this shop can do this.' using errcode = '42501';
  end if;
  if p_minutes not in (0, 15, 30) then
    raise exception 'Busy: 0, 15 or 30 minutes.' using errcode = '22023';
  end if;
  v_until := case when p_minutes > 0 then private.open_until((select hours from public.shops where id = p_shop_id), now()) end;
  update public.shop_restaurant_settings set busy_minutes = p_minutes, busy_until = v_until where shop_id = p_shop_id;
  return v_until;
end;
$$;

-- Pause orders (members): customers can still look, not order. Never
-- re-opens a shop the owner closed (holiday) — only ends a pause.
-- Returns true when orders are paused afterwards.
create function public.set_orders_paused(p_shop_id uuid, p_on boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_open   boolean;
  v_paused timestamptz;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Only members of this shop can do this.' using errcode = '42501';
  end if;
  select accepting_orders, orders_paused_at into v_open, v_paused from public.shops where id = p_shop_id;
  if p_on and v_open then
    update public.shops set accepting_orders = false, orders_paused_at = now() where id = p_shop_id;
    return true;
  elsif not p_on and v_paused is not null then
    update public.shops set accepting_orders = true where id = p_shop_id;   -- the trigger ends the pause
    return false;
  end if;
  return v_paused is not null;
end;
$$;

-- Menu fast mode: the whole menu in its new order (members). Item i gets
-- sort number i × 10; items not in the list keep theirs.
create function public.reorder_menu(p_shop_id uuid, p_ids uuid[])
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Only members of this shop can do this.' using errcode = '42501';
  end if;
  if cardinality(p_ids) > 1000
     or (select count(*) from public.products where id = any(p_ids) and shop_id = p_shop_id) <> (select count(distinct x) from unnest(p_ids) x) then
    raise exception 'Pick items of this shop.' using errcode = '22023';
  end if;
  update public.products p set sort_order = u.o * 10
  from (select x, min(o) as o from unnest(p_ids) with ordinality as w(x, o) group by x) u
  where p.id = u.x and p.sort_order is distinct from u.o * 10;
end;
$$;

revoke all on function public.save_addon_group(uuid, jsonb), public.delete_addon_group(uuid),
  public.save_item_menu(uuid, jsonb), public.save_deal(uuid, jsonb), public.set_sold_out_today(text, uuid, boolean),
  public.set_busy(uuid, integer), public.set_orders_paused(uuid, boolean), public.reorder_menu(uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.save_addon_group(uuid, jsonb), public.delete_addon_group(uuid),
  public.save_item_menu(uuid, jsonb), public.save_deal(uuid, jsonb), public.set_sold_out_today(text, uuid, boolean),
  public.set_busy(uuid, integer), public.set_orders_paused(uuid, boolean), public.reorder_menu(uuid, uuid[])
  to authenticated, service_role;

revoke all on function private.check_goes_with(), private.no_options_on_deals(), private.check_cart_upsell(),
  private.add_restaurant_settings(), private.end_pause_on_open() from public, anon, authenticated;
