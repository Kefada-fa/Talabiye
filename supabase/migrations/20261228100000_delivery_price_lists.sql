-- Step 11 — Delivery price lists (owner decision: the shop's delivery fee IS the delivery company's fee).
--
--   * delivery_price_lists: ONE per delivery company + ONE "own drivers" list per shop (company_id null).
--     Mode (one fixed fee / per governorate / own areas), fixed fee, free delivery from $X, return fee
--     (companies). Fees per governorate in delivery_price_fees; areas = shop_delivery_areas.list_id.
--   * shops.main_company_id = the MAIN company: its list is what customers see at checkout.
--     Active list (private.active_list): own drivers → the own list; company / both → the Main company's.
--   * Hand-over: company_fee = THAT company's list fee for the order's area (even with free delivery),
--     snapshotted; no match → the fee the customer paid + orders.company_fee_check ("check fee").
--     Returns: company_return_fee = that list's return fee.
--   * The storefront never reads these tables: public.delivery_prices(shop) gives only the ACTIVE list's
--     customer-facing values (fees, free-from, area names / minimums / extra minutes) — never a company
--     name, return fee or another list. Members (owner + staff) read the tables; only owners change them.
--   * Data: each shop's current delivery settings become its own list; shops delivering by company /
--     both get their first active company as Main with those settings as its list (areas keep their
--     ids); other companies: their saved fee (fixed) or a copy of the Main list; return fee = fee_return.
--     Old orders keep their snapshots. The old shop delivery columns, shop_delivery_fees and
--     delivery_companies.fee_delivery / fee_return are no longer read (dropped in a later clean-up).
-- Mirrors: lib/delivery/price-lists.ts.

-- =====================================================================
-- 1. TABLES
-- =====================================================================
alter table public.delivery_companies add constraint delivery_companies_id_shop unique (id, shop_id);

create table public.delivery_price_lists (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  company_id  uuid,                                   -- null = the shop's own drivers
  mode        text not null default 'fixed' check (mode in ('fixed', 'governorate', 'areas')),
  fixed_fee   numeric(10,2) not null default 0 check (fixed_fee between 0 and 1000),
  free_on     boolean not null default false,
  free_above  numeric(10,2) check (free_above > 0 and free_above <= 100000),
  return_fee  numeric(10,2) check (return_fee between 0 and 1000),
  customized  boolean not null default false,         -- saved by the owner (never overwritten by a pre-fill)
  unique (id, shop_id),
  foreign key (company_id, shop_id) references public.delivery_companies (id, shop_id) on delete cascade,
  constraint delivery_price_lists_free check (not free_on or free_above is not null),
  constraint delivery_price_lists_own_no_return check (company_id is not null or return_fee is null)
);
create unique index delivery_price_lists_company on public.delivery_price_lists (company_id) where company_id is not null;
create unique index delivery_price_lists_own on public.delivery_price_lists (shop_id) where company_id is null;

create table public.delivery_price_fees (
  list_id     uuid not null references public.delivery_price_lists (id) on delete cascade,
  governorate text not null references public.lebanon_governorates (name) on update cascade,
  fee         numeric(10,2) not null check (fee between 0 and 1000),
  primary key (list_id, governorate)
);

alter table public.shop_delivery_areas add column list_id uuid;
alter table public.shop_delivery_areas
  add constraint shop_delivery_areas_list foreign key (list_id, shop_id)
  references public.delivery_price_lists (id, shop_id) on delete cascade;
create index shop_delivery_areas_list_idx on public.shop_delivery_areas (list_id, position);

alter table public.shops add column main_company_id uuid;
alter table public.shops
  add constraint shops_main_company foreign key (main_company_id, id)
  references public.delivery_companies (id, shop_id) on delete set null (main_company_id);

-- The fee came from the "customer paid" fallback: the owner should check it.
alter table public.orders add column company_fee_check boolean not null default false;

-- ---- Who reads what: members read; only owners change (through functions); never the public ----
alter table public.delivery_price_lists enable row level security;
alter table public.delivery_price_fees enable row level security;
create policy "Members can view their price lists" on public.delivery_price_lists
  for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members can view their price list fees" on public.delivery_price_fees
  for select to authenticated using (exists (select 1 from public.delivery_price_lists l where l.id = list_id and private.is_shop_member(l.shop_id)));
revoke all on public.delivery_price_lists, public.delivery_price_fees from public, anon, authenticated;
grant select on public.delivery_price_lists, public.delivery_price_fees to authenticated;
grant all on public.delivery_price_lists, public.delivery_price_fees to service_role;

-- The storefront reads delivery through public.delivery_prices() only.
drop policy if exists "Public can view shown delivery areas of active shops" on public.shop_delivery_areas;
drop policy if exists "Public can view delivery fees of active shops" on public.shop_delivery_fees;
revoke select on public.shop_delivery_areas, public.shop_delivery_fees from anon;

-- =====================================================================
-- 2. HELPERS
-- =====================================================================
-- The list of a company (or the own list: p_company null), made when missing.
create function private.ensure_list(p_shop uuid, p_company uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.delivery_price_lists
   where shop_id = p_shop and company_id is not distinct from p_company;
  if v_id is null then
    insert into public.delivery_price_lists (shop_id, company_id) values (p_shop, p_company) returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- Copy one list into another (mode, fees, free delivery; areas too when p_areas — new ids).
create function private.copy_price_list(p_from uuid, p_to uuid, p_areas boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  f public.delivery_price_lists%rowtype;
  v_shop uuid;
begin
  select * into f from public.delivery_price_lists where id = p_from;
  if not found or p_from = p_to then
    return;
  end if;
  update public.delivery_price_lists
     set mode = f.mode, fixed_fee = f.fixed_fee, free_on = f.free_on, free_above = f.free_above
   where id = p_to
  returning shop_id into v_shop;
  delete from public.delivery_price_fees where list_id = p_to;
  insert into public.delivery_price_fees (list_id, governorate, fee)
  select p_to, governorate, fee from public.delivery_price_fees where list_id = p_from;
  if p_areas then
    delete from public.shop_delivery_areas where list_id = p_to;
    insert into public.shop_delivery_areas (shop_id, list_id, name, fee, min_order, free_over, extra_minutes, position, visible)
    select v_shop, p_to, name, fee, min_order, free_over, extra_minutes, position, visible
      from public.shop_delivery_areas where list_id = p_from;
  end if;
end;
$$;

-- The OLD shop delivery settings (shop columns + shop_delivery_fees + areas without a list) → the
-- shop's own list, unless the owner already saved that list. Used once by this migration, by
-- seed.sql for the demo shops, and by the tests.
create function private.sync_own_list(p_shop uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  s public.shops%rowtype;
  v_own uuid := private.ensure_list(p_shop, null);
begin
  select * into s from public.shops where id = p_shop;
  if exists (select 1 from public.delivery_price_lists where id = v_own and customized) then
    return v_own;
  end if;
  update public.delivery_price_lists
     set mode = coalesce(s.delivery_mode, 'fixed'), fixed_fee = coalesce(s.delivery_fixed, 0),
         free_on = coalesce(s.free_delivery_on, false) and s.free_delivery_above is not null,
         free_above = s.free_delivery_above
   where id = v_own;
  delete from public.delivery_price_fees where list_id = v_own;
  insert into public.delivery_price_fees (list_id, governorate, fee)
  select v_own, f.governorate, f.fee from public.shop_delivery_fees f where f.shop_id = p_shop and f.fee is not null;
  update public.shop_delivery_areas set list_id = v_own where shop_id = p_shop and list_id is null;
  return v_own;
end;
$$;

-- All of a shop's lists from its old settings: own list; Main company (first active one when the shop
-- delivers by company / both) = those settings, areas MOVED to it (ids kept) and copied back to the own
-- list; other companies = their saved fixed fee, or a copy of the Main list. Return fee = fee_return.
create function private.lists_from_shop_settings(p_shop uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s      public.shops%rowtype;
  v_own  uuid;
  v_main uuid;
  v_ml   uuid;
  v_l    uuid;
  v_c    record;
begin
  select * into s from public.shops where id = p_shop;
  if not found then
    return;
  end if;
  v_own := private.ensure_list(p_shop, null);
  update public.delivery_price_lists set customized = false where id = v_own;
  perform private.sync_own_list(p_shop);
  if s.delivery_by <> 'own' then
    v_main := coalesce(
      (select c.id from public.delivery_companies c where c.id = s.main_company_id and c.active),
      (select c.id from public.delivery_companies c where c.shop_id = p_shop and c.active order by c.position, c.created_at limit 1));
    update public.shops set main_company_id = v_main where id = p_shop and main_company_id is distinct from v_main;
  end if;
  for v_c in select * from public.delivery_companies where shop_id = p_shop
           order by (id = v_main) desc nulls last, position, created_at loop
    v_l := private.ensure_list(p_shop, v_c.id);
    if v_c.id = v_main then
      v_ml := v_l;
      perform private.copy_price_list(v_own, v_l, false);
      if not exists (select 1 from public.shop_delivery_areas where list_id = v_l) then
        update public.shop_delivery_areas set list_id = v_l where list_id = v_own;
        perform private.copy_price_list(v_l, v_own, true);
      end if;
    elsif v_c.fee_delivery is not null then
      update public.delivery_price_lists
         set mode = 'fixed', fixed_fee = v_c.fee_delivery, free_on = false, free_above = null where id = v_l;
      delete from public.delivery_price_fees where list_id = v_l;
      delete from public.shop_delivery_areas where list_id = v_l;
    else
      perform private.copy_price_list(coalesce(v_ml, v_own), v_l, true);
    end if;
    update public.delivery_price_lists set return_fee = v_c.fee_return, customized = false where id = v_l;
  end loop;
end;
$$;

-- The list customers see: own drivers → the own list; company / both → the Main company's (when
-- active), else the own list.
create function private.active_list(p_shop uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select l.id from public.delivery_price_lists l
       join public.delivery_companies c on c.id = l.company_id and c.active
      where s.delivery_by <> 'own' and l.company_id = s.main_company_id),
    (select l.id from public.delivery_price_lists l where l.shop_id = s.id and l.company_id is null))
  from public.shops s where s.id = p_shop
$$;

-- A list's fee for an order (by the list's mode: the order's area — by id or by name in any
-- language —, its governorate, or the fixed fee). Free delivery doesn't matter here. No match →
-- the fee the customer paid, matched = false ("check fee").
create function private.list_fee(p_list uuid, o public.orders)
returns table (fee numeric, matched boolean)
language sql stable security definer set search_path = ''
as $$
  with l as (select * from public.delivery_price_lists where id = p_list),
  pick as (
    select case l.mode
             when 'areas' then (
               select a.fee from public.shop_delivery_areas a
                where a.list_id = l.id
                  and (a.id = o.area_id
                       or (o.area_name is not null and exists (
                             select 1 from jsonb_each_text(a.name) x where lower(btrim(x.value)) = lower(btrim(o.area_name)))))
                order by (a.id = o.area_id) desc, a.visible desc, a.position limit 1)
             when 'governorate' then (
               select f.fee from public.delivery_price_fees f where f.list_id = l.id and f.governorate = o.governorate)
             else l.fixed_fee
           end as f
      from l)
  select coalesce((select f from pick), o.delivery_fee + coalesce(o.courier_fee, 0)), (select f from pick) is not null
$$;

revoke all on function private.ensure_list(uuid, uuid), private.copy_price_list(uuid, uuid, boolean),
  private.sync_own_list(uuid), private.lists_from_shop_settings(uuid), private.active_list(uuid),
  private.list_fee(uuid, public.orders) from public, anon, authenticated;

-- =====================================================================
-- 3. MOVE THE EXISTING SETTINGS
-- =====================================================================
do $$
declare
  v uuid;
begin
  for v in select id from public.shops loop
    perform private.lists_from_shop_settings(v);
  end loop;
end $$;

-- =====================================================================
-- 4. NEW SHOPS / COMPANIES / SWITCHING "WHO DELIVERS"
-- =====================================================================
-- A new shop gets its own list (food shops start with areas: private.food_shops_use_areas).
create function private.shop_own_list()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.delivery_price_lists (shop_id, company_id, mode, fixed_fee)
  values (new.id, null, coalesce(new.delivery_mode, 'fixed'), coalesce(new.delivery_fixed, 0));
  return null;
end;
$$;
create trigger shops_own_price_list after insert on public.shops
  for each row execute function private.shop_own_list();

-- A new company's price list = a copy of what customers see now (edit it after); the first one
-- becomes Main when the shop delivers by company / both.
create function private.company_price_list()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_from uuid := private.active_list(new.shop_id);
  v_l    uuid := private.ensure_list(new.shop_id, new.id);
begin
  if v_from is not null then
    perform private.copy_price_list(v_from, v_l, true);
  end if;
  update public.shops set main_company_id = new.id
   where id = new.shop_id and main_company_id is null and delivery_by <> 'own' and new.active;
  return null;
end;
$$;
create trigger delivery_companies_price_list after insert on public.delivery_companies
  for each row execute function private.company_price_list();

-- Company → own drivers: the own list starts as a copy of the Main company's list (unless the owner
-- already saved it). Own → company: the Main company is the first active one. Lists are kept, so
-- switching back loses nothing.
create function private.delivery_by_switch()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_own  uuid;
  v_main uuid;
begin
  if new.delivery_by = 'own' and old.delivery_by <> 'own' then
    v_own := private.ensure_list(new.id, null);
    select l.id into v_main from public.delivery_price_lists l where l.company_id = old.main_company_id;
    if v_main is not null and not exists (select 1 from public.delivery_price_lists where id = v_own and customized) then
      perform private.copy_price_list(v_main, v_own, true);
    end if;
  elsif new.delivery_by <> 'own' and new.main_company_id is null then
    new.main_company_id := (select c.id from public.delivery_companies c where c.shop_id = new.id and c.active
                             order by c.position, c.created_at limit 1);
  end if;
  return new;
end;
$$;
create trigger shops_delivery_by_switch before update of delivery_by on public.shops
  for each row when (new.delivery_by is distinct from old.delivery_by)
  execute function private.delivery_by_switch();

revoke all on function private.shop_own_list(), private.company_price_list(), private.delivery_by_switch()
  from public, anon, authenticated;


-- Older inputs (the shop's delivery columns — e.g. a food shop type switching to areas —,
-- shop_delivery_fees, areas added without a list) feed the OWN list until the owner saves it.
create function private.legacy_delivery_sync()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.sync_own_list((to_jsonb(new) ->> case when tg_table_name = 'shops' then 'id' else 'shop_id' end)::uuid);
  return null;
end;
$$;
create trigger shops_legacy_delivery_sync
  after update of delivery_mode, delivery_fixed, free_delivery_on, free_delivery_above on public.shops
  for each row execute function private.legacy_delivery_sync();
create trigger shop_delivery_fees_legacy_sync after insert or update on public.shop_delivery_fees
  for each row execute function private.legacy_delivery_sync();

create function private.area_default_list()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.list_id is null then
    new.list_id := private.ensure_list(new.shop_id, null);
  end if;
  return new;
end;
$$;
create trigger shop_delivery_areas_default_list before insert on public.shop_delivery_areas
  for each row execute function private.area_default_list();
revoke all on function private.legacy_delivery_sync(), private.area_default_list() from public, anon, authenticated;

-- =====================================================================
-- 5. WHAT THE STOREFRONT MAY KNOW (public)
-- =====================================================================
create function public.delivery_prices(p_shop_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'mode', l.mode,
    'fixed_fee', l.fixed_fee,
    'free_on', l.free_on,
    'free_above', l.free_above,
    'fees', coalesce((select jsonb_object_agg(f.governorate, f.fee) from public.delivery_price_fees f where f.list_id = l.id), '{}'::jsonb),
    'areas', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', a.id, 'name', a.name, 'fee', a.fee, 'min_order', a.min_order, 'free_over', a.free_over,
                 'extra_minutes', a.extra_minutes) order by a.position)
               from public.shop_delivery_areas a where a.list_id = l.id and a.visible), '[]'::jsonb))
  from public.shops s
  join public.delivery_price_lists l on l.id = private.active_list(s.id)
  where s.id = p_shop_id and s.is_active
$$;
revoke all on function public.delivery_prices(uuid) from public;
grant execute on function public.delivery_prices(uuid) to anon, authenticated, service_role;

-- =====================================================================
-- 6. SAVING (owners)
-- =====================================================================
-- One list: {mode, fixed_fee, free_on, free_above, return_fee, fees: {governorate: fee|null}, areas: [...]}.
-- fees / areas missing = left as they are.
create function private.save_list(p_list uuid, p jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  l      public.delivery_price_lists%rowtype;
  v_mode text := coalesce(p ->> 'mode', 'fixed');
  v_gov  record;
  v_fee  numeric;
  v_a    record;
  v_keep uuid[] := '{}';
  v_id   uuid;
begin
  select * into l from public.delivery_price_lists where id = p_list;
  if not found then
    raise exception 'Price list not found' using errcode = '42501';
  end if;
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'Invalid price list' using errcode = '22023';
  end if;
  if v_mode not in ('fixed', 'governorate', 'areas') then
    raise exception 'Please choose a fee type' using errcode = '23514';
  end if;
  if coalesce((p ->> 'free_on')::boolean, false) and nullif(p ->> 'free_above', '') is null then
    raise exception 'Please type the amount for free delivery' using errcode = '23514';
  end if;
  if (p ->> 'fixed_fee')::numeric not between 0 and 1000 or (p ->> 'return_fee')::numeric not between 0 and 1000 then
    raise exception 'Delivery fees must be between 0 and 1000' using errcode = '23514';
  end if;

  if p ? 'fees' then
    if jsonb_typeof(p -> 'fees') <> 'object' then
      raise exception 'Invalid delivery fees' using errcode = '22023';
    end if;
    delete from public.delivery_price_fees where list_id = p_list;
    for v_gov in select g.name from public.lebanon_governorates g loop
      v_fee := case when jsonb_typeof(p -> 'fees' -> v_gov.name) = 'number' then (p -> 'fees' ->> v_gov.name)::numeric end;
      if v_fee is not null and (v_fee < 0 or v_fee > 1000) then
        raise exception 'Delivery fees must be between 0 and 1000' using errcode = '23514';
      end if;
      if v_fee is not null then
        insert into public.delivery_price_fees (list_id, governorate, fee) values (p_list, v_gov.name, v_fee);
      end if;
    end loop;
  end if;

  if p ? 'areas' then
    if jsonb_typeof(p -> 'areas') <> 'array' or jsonb_array_length(p -> 'areas') > 50 then
      raise exception 'A shop can have up to 50 delivery areas' using errcode = '22023';
    end if;
    for v_a in select a, o from jsonb_array_elements(p -> 'areas') with ordinality x(a, o) loop
      if jsonb_typeof(v_a.a) <> 'object' or not private.is_plain_json(v_a.a)
         or jsonb_typeof(v_a.a -> 'fee') <> 'number'
         or (v_a.a ? 'id' and jsonb_typeof(v_a.a -> 'id') not in ('null', 'string')) then
        raise exception 'Invalid delivery area' using errcode = '22023';
      end if;
      v_id := nullif(v_a.a ->> 'id', '')::uuid;
      if v_id is not null and exists (select 1 from public.shop_delivery_areas d where d.id = v_id and d.list_id = p_list) then
        update public.shop_delivery_areas
           set name = v_a.a -> 'name', fee = (v_a.a ->> 'fee')::numeric,
               min_order = (v_a.a ->> 'min_order')::numeric, free_over = (v_a.a ->> 'free_over')::numeric,
               extra_minutes = coalesce((v_a.a ->> 'extra_minutes')::smallint, 0),
               visible = coalesce((v_a.a ->> 'visible')::boolean, true), position = v_a.o
         where id = v_id;
      else
        insert into public.shop_delivery_areas (shop_id, list_id, name, fee, min_order, free_over, extra_minutes, visible, position)
        values (l.shop_id, p_list, v_a.a -> 'name', (v_a.a ->> 'fee')::numeric, (v_a.a ->> 'min_order')::numeric,
                (v_a.a ->> 'free_over')::numeric, coalesce((v_a.a ->> 'extra_minutes')::smallint, 0),
                coalesce((v_a.a ->> 'visible')::boolean, true), v_a.o)
        returning id into v_id;
      end if;
      v_keep := v_keep || v_id;
    end loop;
    delete from public.shop_delivery_areas d where d.list_id = p_list and not (d.id = any (v_keep));
  end if;

  if v_mode = 'governorate' and not exists (select 1 from public.delivery_price_fees f where f.list_id = p_list) then
    raise exception 'Type a fee for at least one governorate, or choose one fixed fee.' using errcode = '23514';
  end if;
  if v_mode = 'areas' and not exists (select 1 from public.shop_delivery_areas d where d.list_id = p_list and d.visible) then
    raise exception 'Add at least one delivery area that customers can see.' using errcode = '23514';
  end if;

  update public.delivery_price_lists
     set mode = v_mode, fixed_fee = coalesce((p ->> 'fixed_fee')::numeric, 0),
         free_on = coalesce((p ->> 'free_on')::boolean, false),
         free_above = case when coalesce((p ->> 'free_on')::boolean, false) then (p ->> 'free_above')::numeric end,
         return_fee = case when company_id is not null then nullif(p ->> 'return_fee', '')::numeric end,
         customized = true
   where id = p_list;
end;
$$;
revoke all on function private.save_list(uuid, jsonb) from public, anon, authenticated;

create function public.price_list_save(p_shop_id uuid, p_list_id uuid, p_data jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Only the shop owner can change this' using errcode = '42501';
  end if;
  if not exists (select 1 from public.delivery_price_lists where id = p_list_id and shop_id = p_shop_id) then
    raise exception 'Price list not found' using errcode = '42501';
  end if;
  perform private.save_list(p_list_id, p_data);
end;
$$;
revoke all on function public.price_list_save(uuid, uuid, jsonb) from public, anon;
grant execute on function public.price_list_save(uuid, uuid, jsonb) to authenticated, service_role;

-- The Main company (its list is what customers see).
create function public.set_main_company(p_shop_id uuid, p_company_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Only the shop owner can change this' using errcode = '42501';
  end if;
  if not exists (select 1 from public.delivery_companies where id = p_company_id and shop_id = p_shop_id and active) then
    raise exception 'Choose one of your active delivery companies' using errcode = '42501';
  end if;
  perform private.ensure_list(p_shop_id, p_company_id);
  update public.shops set main_company_id = p_company_id where id = p_shop_id;
end;
$$;
revoke all on function public.set_main_company(uuid, uuid) from public, anon;
grant execute on function public.set_main_company(uuid, uuid) to authenticated, service_role;

-- Step 1 of Settings → Delivery: who delivers + delivery / pickup on, notes. The list customers will
-- see must be usable.
create function public.save_delivery_basics(
  p_shop_id uuid, p_delivery_on boolean, p_delivery_by text, p_delivery_note text,
  p_pickup_on boolean, p_pickup_note text, p_areas_whatsapp_on boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not coalesce(p_delivery_on, false) and not coalesce(p_pickup_on, false) then
    raise exception 'Your shop needs delivery or pickup, otherwise customers can''t order.' using errcode = '23514';
  end if;
  if p_delivery_by not in ('company', 'own', 'both') then
    raise exception 'Choose who delivers your orders' using errcode = '22023';
  end if;
  update public.shops
     set delivery_on = coalesce(p_delivery_on, false), delivery_by = p_delivery_by,
         delivery_note = nullif(trim(coalesce(p_delivery_note, '')), ''),
         pickup_on = coalesce(p_pickup_on, false), pickup_note = nullif(trim(coalesce(p_pickup_note, '')), ''),
         areas_whatsapp_on = coalesce(p_areas_whatsapp_on, true)
   where id = p_shop_id;
  perform private.sync_active_check(p_shop_id);
end;
$$;

-- The list customers see must work while delivery is on.
create function private.sync_active_check(p_shop uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_l public.delivery_price_lists%rowtype;
begin
  if not (select delivery_on from public.shops where id = p_shop) then
    return;
  end if;
  select * into v_l from public.delivery_price_lists where id = private.active_list(p_shop);
  if v_l.mode = 'governorate' and not exists (select 1 from public.delivery_price_fees f where f.list_id = v_l.id) then
    raise exception 'Type a fee for at least one governorate, or choose one fixed fee.' using errcode = '23514';
  end if;
  if v_l.mode = 'areas' and not exists (select 1 from public.shop_delivery_areas d where d.list_id = v_l.id and d.visible) then
    raise exception 'Add at least one delivery area that customers can see.' using errcode = '23514';
  end if;
end;
$$;
revoke all on function private.sync_active_check(uuid) from public, anon, authenticated;
revoke all on function public.save_delivery_basics(uuid, boolean, text, text, boolean, text, boolean) from public, anon;
grant execute on function public.save_delivery_basics(uuid, boolean, text, text, boolean, text, boolean) to authenticated, service_role;

-- The older all-in-one save (same inputs as before): basics + the list customers see.
create or replace function public.save_delivery_settings(
  p_shop_id uuid, p_delivery_on boolean, p_delivery_mode text, p_delivery_fixed numeric, p_fees jsonb,
  p_free_delivery_on boolean, p_free_delivery_above numeric, p_delivery_note text, p_pickup_on boolean,
  p_pickup_note text, p_areas jsonb default null, p_areas_whatsapp_on boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_data jsonb;
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not coalesce(p_delivery_on, false) and not coalesce(p_pickup_on, false) then
    raise exception 'Your shop needs delivery or pickup, otherwise customers can''t order.' using errcode = '23514';
  end if;
  if p_fees is not null and jsonb_typeof(p_fees) <> 'object' then
    raise exception 'Invalid delivery fees' using errcode = '22023';
  end if;
  v_data := jsonb_build_object('mode', coalesce(p_delivery_mode, 'fixed'), 'fixed_fee', coalesce(p_delivery_fixed, 0),
              'free_on', coalesce(p_free_delivery_on, false), 'free_above', p_free_delivery_above,
              'return_fee', (select l.return_fee from public.delivery_price_lists l where l.id = private.active_list(p_shop_id)))
            || case when p_fees is not null then jsonb_build_object('fees', p_fees) else '{}'::jsonb end
            || case when p_areas is not null then jsonb_build_object('areas', p_areas) else '{}'::jsonb end;
  perform private.save_list(private.active_list(p_shop_id), v_data);
  update public.shops
     set delivery_on = coalesce(p_delivery_on, false),
         delivery_note = nullif(trim(coalesce(p_delivery_note, '')), ''),
         pickup_on = coalesce(p_pickup_on, false), pickup_note = nullif(trim(coalesce(p_pickup_note, '')), ''),
         areas_whatsapp_on = coalesce(p_areas_whatsapp_on, true)
   where id = p_shop_id;
end;
$$;

-- =====================================================================
-- 7. CHECKOUT, HAND-OVER, RETURNS, COMPANY LIST (read the price lists)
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
  v_plist       uuid;
  v_pl          public.delivery_price_lists%rowtype;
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
  -- Delivery prices = the ACTIVE price list (own drivers, or the Main company's).
  v_plist := private.active_list(v_shop.id);
  select * into v_pl from public.delivery_price_lists where id = v_plist;
  if found then
    v_shop.delivery_mode := v_pl.mode;
    v_shop.delivery_fixed := v_pl.fixed_fee;
    v_shop.free_delivery_on := v_pl.free_on;
    v_shop.free_delivery_above := v_pl.free_above;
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
      where a.id = (v_extras ->> 'area_id')::uuid and a.shop_id = v_shop.id and a.list_id = v_plist and a.visible;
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
      from public.delivery_price_fees f
      where f.list_id = v_plist and f.governorate = v_gov;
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

create or replace function public.orders_handover(p_shop_id uuid, p_ids uuid[], p_kind text, p_partner uuid, p_tracking jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype;
  v_name  text;
  v_fee   numeric;
  v_list  uuid;
  v_cfee  numeric;
  v_cok   boolean;
  v_id    uuid;
  v_no    integer;
  v_track text;
  v_stage text := case p_kind when 'company' then 'in_transit' when 'driver' then 'out_for_delivery' end;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if v_stage is null then
    raise exception 'Unknown hand-over' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 200 then
    raise exception 'Choose 1 to 200 orders' using errcode = '22023';
  end if;
  if (select count(*) from public.orders where id = any (p_ids) and shop_id = p_shop_id) <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'Some orders are not from this shop' using errcode = '42501';
  end if;
  if p_tracking is not null and jsonb_typeof(p_tracking) <> 'object' then
    raise exception 'Bad tracking numbers' using errcode = '22023';
  end if;

  if p_partner is not null then
    if p_kind = 'company' then
      select name, fee_delivery into v_name, v_fee from public.delivery_companies where id = p_partner and shop_id = p_shop_id and active;
    else
      select name into v_name from public.delivery_drivers where id = p_partner and shop_id = p_shop_id and active;
    end if;
    if v_name is null then
      raise exception 'Choose one of your % (Settings → Delivery)', (case p_kind when 'company' then 'delivery companies' else 'drivers' end) using errcode = 'P0001';
    end if;
  elsif exists (select 1 from public.delivery_companies where shop_id = p_shop_id and active and p_kind = 'company')
     or exists (select 1 from public.delivery_drivers where shop_id = p_shop_id and active and p_kind = 'driver') then
    raise exception 'Choose who takes the orders' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('handover:' || p_shop_id::text));
  select coalesce(max(number), 0) + 1 into v_no from public.order_handovers where shop_id = p_shop_id;
  insert into public.order_handovers (shop_id, number, kind, company_id, driver_id, partner_name, created_by)
  values (p_shop_id, v_no, p_kind,
          case when p_kind = 'company' then p_partner end, case when p_kind = 'driver' then p_partner end,
          v_name, (select auth.uid()))
  returning id into v_id;

  for o in select * from public.orders where id = any (p_ids) order by order_number for update loop
    v_track := nullif(btrim(coalesce(p_tracking ->> o.id::text, '')), '');
    if v_track is not null and v_track !~ '^[A-Za-z0-9][A-Za-z0-9 ._/#-]{0,39}$' then
      raise exception 'Tracking number for % : letters, numbers, - . / # only (max 40)', o.display_number using errcode = '22023';
    end if;
    perform private.move_order(o, v_stage);
    -- The company's fee = ITS price list for the order's area (even with free delivery); no match =
    -- the fee the customer paid, marked "check fee".
    v_cfee := null; v_cok := true;
    if p_kind = 'company' then
      v_list := (select l.id from public.delivery_price_lists l where l.company_id = p_partner);
      select f.fee, f.matched into v_cfee, v_cok from private.list_fee(v_list, o) f;
    end if;
    update public.orders
       set handover_id = v_id,
           company_id = case when p_kind = 'company' then p_partner end,
           driver_id = case when p_kind = 'driver' then p_partner end,
           tracking_number = coalesce(v_track, tracking_number),
           company_fee = case when p_kind = 'company' then coalesce(v_cfee, o.delivery_fee + coalesce(o.courier_fee, 0)) end,
           company_fee_check = (p_kind = 'company' and not coalesce(v_cok, false)),
           balance_open = (p_kind = 'company')
     where id = o.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (p_shop_id, o.id,
            'Hand-over #' || v_no || coalesce(': ' || v_name, '') || coalesce(' · tracking ' || v_track, ''),
            (select auth.uid()), private.actor_label());
  end loop;
  return jsonb_build_object('handover_id', v_id, 'number', v_no);
end;
$$;

create or replace function public.order_return(p_order_id uuid, p_reason text, p_restock boolean, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype := private.member_order_for_update(p_order_id);
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_label  text := case p_reason
                     when 'refused_door' then 'Refused at the door'
                     when 'no_answer' then 'No answer'
                     when 'wrong_address' then 'Wrong address'
                     when 'damaged' then 'Damaged'
                     when 'other' then 'Other' end;
  v_status text;
  v_kept   numeric;
  v_refund numeric;
  v_company boolean;
  v_rfee   numeric;
begin
  if v_label is null then
    raise exception 'Choose why it came back' using errcode = '22023';
  end if;
  if p_restock is null then
    raise exception 'Say if the items go back in stock' using errcode = '22023';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'Please write what happened' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) > 300 or private.has_html_tag(v_note)) then
    raise exception 'The note can be up to 300 characters, without HTML' using errcode = '22023';
  end if;
  if o.method <> 'delivery' or o.stage is null or o.stage not in ('in_transit', 'out_for_delivery', 'delivered')
     or o.status not in ('pending', 'paid') then
    raise exception 'Order % can''t be marked returned now', o.display_number using errcode = 'P0001';
  end if;

  -- A company parcel: its return fee (null on the company = free) is owed to the company.
  v_company := o.company_id is not null or o.balance_open
               or exists (select 1 from public.order_handovers h where h.id = o.handover_id and h.kind = 'company');
  if v_company then
    v_rfee := coalesce((select l.return_fee from public.delivery_price_lists l where l.company_id = o.company_id), 0);
  end if;

  if o.status = 'paid' then
    v_refund := o.total;
    update public.orders
       set stage = 'returned', return_reason = p_reason, return_note = v_note, returned_at = now(),
           restocked = p_restock, refund_owed = v_refund,
           company_return_fee = v_rfee, balance_open = coalesce(v_rfee > 0, false)
     where id = o.id;
    if p_restock then
      perform private.order_stock_back(o.id, 'order_returned');
    end if;
  else
    -- Refused at the door / no answer = the customer didn't take it → refused (counted).
    v_status := case when p_reason in ('refused_door', 'no_answer') then 'refused' else 'cancelled' end;
    if o.deposit_status = 'paid' and o.deposit_amount > 0 then
      v_kept := o.deposit_amount;
    end if;
    perform set_config('app.no_restock', case when p_restock then '' else 'on' end, true);
    update public.orders
       set stage = 'returned', status = v_status,
           cancel_reason = case when v_status = 'cancelled' then 'Returned: ' || v_label || coalesce(' — ' || v_note, '') else cancel_reason end,
           return_reason = p_reason, return_note = v_note, returned_at = now(),
           restocked = p_restock, deposit_kept = v_kept,
           company_return_fee = v_rfee, balance_open = coalesce(v_rfee > 0, false)
     where id = o.id;
    perform set_config('app.no_restock', '', true);
  end if;

  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id,
          'Returned: ' || v_label || coalesce(' — ' || v_note, '')
            || case when p_restock then ' · items back in stock' else ' · items NOT put back in stock' end
            || coalesce(' · refund owed $' || to_char(v_refund, 'FM999999990.00'), '')
            || coalesce(' · deposit kept $' || to_char(v_kept, 'FM999999990.00'), '')
            || case when v_rfee > 0 then ' · return fee $' || to_char(v_rfee, 'FM999999990.00') else '' end,
          (select auth.uid()), private.actor_label());

  select * into o from public.orders where id = p_order_id;
  return jsonb_build_object('order_id', o.id, 'status', o.status, 'stage', o.stage,
                            'refund_owed', o.refund_owed, 'deposit_kept', o.deposit_kept, 'return_fee', o.company_return_fee);
end;
$$;

create or replace function public.order_set_company_fee(p_order_id uuid, p_fee numeric)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if not o.balance_open then
    raise exception 'This order''s fee can''t change any more (collected, or not with a company)' using errcode = 'P0001';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 1000 or p_fee <> round(p_fee, 2) then
    raise exception 'The fee is a USD amount from 0 to 1000' using errcode = '22023';
  end if;
  if o.stage = 'returned' then
    update public.orders set company_return_fee = p_fee where id = o.id;
  else
    update public.orders set company_fee = p_fee, company_fee_check = false where id = o.id;
  end if;
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id,
          case when o.stage = 'returned' then 'Return fee: $' else 'Delivery company fee: $' end || to_char(p_fee, 'FM999999990.00'),
          (select auth.uid()), private.actor_label());
  return jsonb_build_object('order_id', o.id, 'fee', p_fee);
end;
$$;

create or replace function public.save_delivery_partners(p_shop_id uuid, p_kind text, p_list jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_item  jsonb;
  v_pos   integer := 0;
  v_id    uuid;
  v_keep  uuid[] := '{}';
  v_name  text;
  v_phone text;
  v_note  text;
  v_main  uuid := (select main_company_id from public.shops where id = p_shop_id);
  v_gone  record;
begin
  if not private.is_shop_owner(p_shop_id) then
    raise exception 'Only the shop owner can change this' using errcode = '42501';
  end if;
  if p_kind not in ('company', 'driver') then
    raise exception 'Unknown list' using errcode = '22023';
  end if;
  if jsonb_typeof(p_list) is distinct from 'array' or jsonb_array_length(p_list) > (case p_kind when 'company' then 20 else 30 end) then
    raise exception 'Too many in the list (max %)', (case p_kind when 'company' then 20 else 30 end) using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_list) loop
    v_pos   := v_pos + 1;
    v_id    := nullif(v_item ->> 'id', '')::uuid;
    v_name  := btrim(coalesce(v_item ->> 'name', ''));
    v_phone := nullif(btrim(coalesce(v_item ->> 'phone', '')), '');
    v_note  := nullif(btrim(coalesce(v_item ->> 'note', '')), '');
    if v_name = '' then
      raise exception 'Every line needs a name' using errcode = '22023';
    end if;
    if p_kind = 'driver' and v_phone is not null then
      v_phone := private.normalize_lb_phone(v_phone);
    end if;

    if p_kind = 'company' then
      if v_id is not null and not exists (select 1 from public.delivery_companies where id = v_id and shop_id = p_shop_id) then
        raise exception 'Not found' using errcode = '42501';
      end if;
      -- The Main company stays active (make another one Main first). Fees live in its price list.
      if v_id = v_main and not coalesce((v_item ->> 'active')::boolean, true) then
        raise exception 'The Main company can''t be inactive — make another company Main first' using errcode = 'P0001';
      end if;
      insert into public.delivery_companies as c (id, shop_id, name, phone, note, active, position)
      values (coalesce(v_id, gen_random_uuid()), p_shop_id, v_name, v_phone, v_note, coalesce((v_item ->> 'active')::boolean, true), v_pos)
      on conflict (id) do update
        set name = excluded.name, phone = excluded.phone, note = excluded.note, active = excluded.active, position = excluded.position
      returning c.id into v_id;
    else
      if v_id is not null and not exists (select 1 from public.delivery_drivers where id = v_id and shop_id = p_shop_id) then
        raise exception 'Not found' using errcode = '42501';
      end if;
      insert into public.delivery_drivers as d (id, shop_id, name, phone, note, active, position)
      values (coalesce(v_id, gen_random_uuid()), p_shop_id, v_name, v_phone, v_note, coalesce((v_item ->> 'active')::boolean, true), v_pos)
      on conflict (id) do update
        set name = excluded.name, phone = excluded.phone, note = excluded.note, active = excluded.active, position = excluded.position
      returning d.id into v_id;
    end if;
    v_keep := v_keep || v_id;
  end loop;

  if p_kind = 'company' then
    -- Removing: never the Main company; never one with parcels on the way or an open balance (set it
    -- inactive instead — its balances and old hand-overs stay).
    for v_gone in select c.id, c.name from public.delivery_companies c
                   where c.shop_id = p_shop_id and not (c.id = any (v_keep)) loop
      if v_gone.id = v_main then
        raise exception '% is your Main company — make another company Main first', v_gone.name using errcode = 'P0001';
      end if;
      if exists (select 1 from public.orders o where o.company_id = v_gone.id and (o.stage = 'in_transit' or o.balance_open)) then
        raise exception '% has parcels on the way or an open balance — set it inactive instead of removing it', v_gone.name using errcode = 'P0001';
      end if;
    end loop;
    update public.delivery_companies c set active = false
     where c.shop_id = p_shop_id and not (c.id = any (v_keep))
       and (exists (select 1 from public.orders o where o.company_id = c.id)
            or exists (select 1 from public.order_handovers h where h.company_id = c.id)
            or exists (select 1 from public.company_collections k where k.company_id = c.id));
    delete from public.delivery_companies c
     where c.shop_id = p_shop_id and not (c.id = any (v_keep))
       and not exists (select 1 from public.orders o where o.company_id = c.id)
       and not exists (select 1 from public.order_handovers h where h.company_id = c.id)
       and not exists (select 1 from public.company_collections k where k.company_id = c.id);
  else
    update public.delivery_drivers d set active = false
     where d.shop_id = p_shop_id and not (d.id = any (v_keep))
       and (exists (select 1 from public.orders o where o.driver_id = d.id) or exists (select 1 from public.order_handovers h where h.driver_id = d.id));
    delete from public.delivery_drivers d
     where d.shop_id = p_shop_id and not (d.id = any (v_keep))
       and not exists (select 1 from public.orders o where o.driver_id = d.id)
       and not exists (select 1 from public.order_handovers h where h.driver_id = d.id);
  end if;
  return jsonb_build_object('saved', v_pos);
end;
$$;
