-- =====================================================================
-- Step 11 Part B1: delivery companies, drivers, handovers, tracking,
-- "cash with the company" → Mark paid (one or many, with a note)
-- =====================================================================
-- * delivery_companies / delivery_drivers: the shop's own lists (Settings →
--   Delivery). Members read; written ONLY by save_delivery_partners (owners).
--   A name used by orders is never deleted (hidden instead).
-- * order_handovers: one row per hand-over (batch #N per shop) — the pickup
--   sheet (company) or the run sheet (own driver) can be printed again.
-- * orders: company_id / driver_id / handover_id / tracking_number.
-- * orders_handover(shop, ids, kind, partner, tracking): moves the orders
--   (in_transit / out_for_delivery, checked by private.move_order) and
--   saves who took them. order_set_tracking(order, text).
-- * orders_mark_paid(shop, ids, note): orders delivered by a company whose
--   cash is still with the company (status pending, stage delivered).

-- 1. Lists ------------------------------------------------------------
create table public.delivery_companies (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references public.shops (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 60 and not private.has_html_tag(name)),
  phone      text check (phone is null or phone ~ '^\+?[0-9 ]{6,20}$'),
  note       text check (note is null or (char_length(note) <= 200 and not private.has_html_tag(note))),
  active     boolean not null default true,
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  unique (shop_id, name)
);
create table public.delivery_drivers (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references public.shops (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 60 and not private.has_html_tag(name)),
  phone      text check (phone is null or phone ~ '^\+961(3[0-9]{6}|(70|71|76|78|79|81)[0-9]{6})$'), -- Lebanese mobile
  note       text check (note is null or (char_length(note) <= 200 and not private.has_html_tag(note))),
  active     boolean not null default true,
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  unique (shop_id, name)
);
create index delivery_companies_shop_idx on public.delivery_companies (shop_id, position);
create index delivery_drivers_shop_idx on public.delivery_drivers (shop_id, position);

alter table public.delivery_companies enable row level security;
alter table public.delivery_drivers enable row level security;
create policy "Members read their shop's delivery companies"
  on public.delivery_companies for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members read their shop's drivers"
  on public.delivery_drivers for select to authenticated using (private.is_shop_member(shop_id));

-- 2. Handovers ----------------------------------------------------------
create table public.order_handovers (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  number       integer not null,
  kind         text not null check (kind in ('company', 'driver')),
  company_id   uuid references public.delivery_companies (id),
  driver_id    uuid references public.delivery_drivers (id),
  partner_name text,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  unique (shop_id, number),
  check (kind = 'company' or company_id is null),
  check (kind = 'driver' or driver_id is null)
);
create index order_handovers_shop_idx on public.order_handovers (shop_id, created_at desc);
alter table public.order_handovers enable row level security;
create policy "Members read their shop's handovers"
  on public.order_handovers for select to authenticated using (private.is_shop_member(shop_id));

alter table public.orders
  add column company_id      uuid references public.delivery_companies (id),
  add column driver_id       uuid references public.delivery_drivers (id),
  add column handover_id     uuid references public.order_handovers (id),
  add column tracking_number text check (tracking_number is null or tracking_number ~ '^[A-Za-z0-9][A-Za-z0-9 ._/#-]{0,39}$');
create index orders_handover_idx on public.orders (handover_id) where handover_id is not null;
create index orders_cash_company_idx on public.orders (shop_id) where stage = 'delivered' and status = 'pending';

-- 3. Saving the lists (owners) -------------------------------------------
-- p_kind = company | driver; p_list = [{id|null, name, phone, note, active}]
-- in order. Rows left out are deleted, or hidden when orders use them.
create function public.save_delivery_partners(p_shop_id uuid, p_kind text, p_list jsonb)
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
      if v_phone is null then
        raise exception 'Driver phone: a Lebanese mobile number, e.g. 70 123 456' using errcode = '22023';
      end if;
    end if;

    if p_kind = 'company' then
      if v_id is not null and not exists (select 1 from public.delivery_companies where id = v_id and shop_id = p_shop_id) then
        raise exception 'Not found' using errcode = '42501';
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

  -- Left out: deleted when no order / handover uses it, else hidden.
  if p_kind = 'company' then
    update public.delivery_companies c set active = false
     where c.shop_id = p_shop_id and not (c.id = any (v_keep))
       and (exists (select 1 from public.orders o where o.company_id = c.id) or exists (select 1 from public.order_handovers h where h.company_id = c.id));
    delete from public.delivery_companies c
     where c.shop_id = p_shop_id and not (c.id = any (v_keep))
       and not exists (select 1 from public.orders o where o.company_id = c.id)
       and not exists (select 1 from public.order_handovers h where h.company_id = c.id);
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

-- 4. Handing orders over (members) ----------------------------------------
-- Kind company → "With the delivery company" (in_transit); driver → "Out for
-- delivery". p_partner = one of the shop's companies / drivers (or null when
-- the shop has none). p_tracking = {"<order id>": "AB123", …} (optional).
-- ALL or NOTHING, max 200, only this shop's orders.
create function public.orders_handover(p_shop_id uuid, p_ids uuid[], p_kind text, p_partner uuid, p_tracking jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype;
  v_name  text;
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
      select name into v_name from public.delivery_companies where id = p_partner and shop_id = p_shop_id and active;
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
    update public.orders
       set handover_id = v_id,
           company_id = case when p_kind = 'company' then p_partner end,
           driver_id = case when p_kind = 'driver' then p_partner end,
           tracking_number = coalesce(v_track, tracking_number)
     where id = o.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (p_shop_id, o.id,
            'Hand-over #' || v_no || coalesce(': ' || v_name, '') || coalesce(' · tracking ' || v_track, ''),
            (select auth.uid()), private.actor_label());
  end loop;
  return jsonb_build_object('handover_id', v_id, 'number', v_no);
end;
$$;

-- The tracking number later (delivery orders still open or delivered).
create function public.order_set_tracking(p_order_id uuid, p_tracking text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype := private.member_order_for_update(p_order_id);
  v_track text := nullif(btrim(coalesce(p_tracking, '')), '');
begin
  if o.method <> 'delivery' or o.status in ('cancelled', 'refused') then
    raise exception 'Tracking numbers are for delivery orders' using errcode = 'P0001';
  end if;
  if v_track is not null and v_track !~ '^[A-Za-z0-9][A-Za-z0-9 ._/#-]{0,39}$' then
    raise exception 'Tracking number: letters, numbers, - . / # only (max 40)' using errcode = '22023';
  end if;
  update public.orders set tracking_number = v_track where id = o.id;
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id, coalesce('Tracking number: ' || v_track, 'Tracking number removed'), (select auth.uid()), private.actor_label());
  return jsonb_build_object('order_id', o.id, 'tracking_number', v_track);
end;
$$;

-- 5. Cash with the company → Mark paid (members) ------------------------------
-- ALL or NOTHING: every order must be delivered with its cash still out
-- (status pending, stage delivered). Optional note (max 200) in the history.
create function public.orders_mark_paid(p_shop_id uuid, p_ids uuid[], p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o      public.orders%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_n    integer := 0;
  v_sum  numeric := 0;
  v_from text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 200 then
    raise exception 'Choose 1 to 200 orders' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) > 200 or private.has_html_tag(v_note)) then
    raise exception 'The note can be up to 200 characters, without HTML' using errcode = '22023';
  end if;
  if (select count(*) from public.orders where id = any (p_ids) and shop_id = p_shop_id) <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'Some orders are not from this shop' using errcode = '42501';
  end if;

  for o in select * from public.orders where id = any (p_ids) order by order_number for update loop
    if o.status <> 'pending' or o.stage is distinct from 'delivered' then
      raise exception 'Order % is not waiting for its cash', o.display_number using errcode = 'P0001';
    end if;
    select name into v_from from public.delivery_companies where id = o.company_id;
    update public.orders set status = 'paid' where id = o.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (p_shop_id, o.id,
            'Cash received' || coalesce(' from ' || v_from, '') || coalesce(' — ' || v_note, ''),
            (select auth.uid()), private.actor_label());
    v_n := v_n + 1;
    v_sum := v_sum + o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end;
  end loop;
  return jsonb_build_object('done', v_n, 'amount', v_sum);
end;
$$;

-- 6. Permissions ----------------------------------------------------------
revoke all on public.delivery_companies, public.delivery_drivers, public.order_handovers from public, anon, authenticated;
grant select on public.delivery_companies, public.delivery_drivers, public.order_handovers to authenticated;

revoke all on function public.save_delivery_partners(uuid, text, jsonb),
  public.orders_handover(uuid, uuid[], text, uuid, jsonb),
  public.order_set_tracking(uuid, text),
  public.orders_mark_paid(uuid, uuid[], text)
  from public, anon, authenticated;
grant execute on function public.save_delivery_partners(uuid, text, jsonb),
  public.orders_handover(uuid, uuid[], text, uuid, jsonb),
  public.order_set_tracking(uuid, text),
  public.orders_mark_paid(uuid, uuid[], text)
  to authenticated;
