-- =====================================================================
-- Step 11 Part B3 (owner changes): "No answer" = refusal, company fees,
-- delivery balances + collections
-- =====================================================================
-- 1. Returns: refused_door AND no_answer → status refused + counted on the
--    shared refusal record (reason kept). Wrong address / damaged / other →
--    cancelled, not counted.
-- 2. delivery_companies.fee_delivery (null = the delivery fee the customer
--    paid on that order) / fee_return (null = free). Snapshot on the order at
--    hand-over (orders.company_fee) / at return (orders.company_return_fee);
--    editable with order_set_company_fee while not collected.
-- 3. Balances: an order is "open" with its company (orders.balance_open)
--    from the hand-over until a collection settles it. Lines:
--      delivered → collect (total − paid deposit; 0 when already paid),
--                  fee = company_fee, due = collect − fee
--      returned  → collect 0, fee = company_return_fee, due = −fee
--    company_collect(shop, company, ids, received, note) saves ONE
--    company_collections row + its lines (snapshots) and marks the cash
--    orders paid. A difference (received ≠ expected) needs a note.
--    company_collection_delete(collection, reason): owners, same Beirut day,
--    orders go back to "due". Step 15 posts each collection into the cash
--    box (money_entry_id) — a posted collection can't be deleted.
--    Own drivers are unchanged (paid when delivered, never open).
--    orders_mark_paid (B1) is replaced by company_collect.

-- ---------------------------------------------------------------------
-- 1. Fees on the company list
-- ---------------------------------------------------------------------
alter table public.delivery_companies
  add column fee_delivery numeric(10, 2) check (fee_delivery is null or fee_delivery between 0 and 1000),
  add column fee_return   numeric(10, 2) check (fee_return is null or fee_return between 0 and 1000);

-- 2. Orders: fee snapshots + the open balance ---------------------------
alter table public.orders
  add column company_fee        numeric(10, 2) check (company_fee is null or company_fee between 0 and 1000),
  add column company_return_fee numeric(10, 2) check (company_return_fee is null or company_return_fee between 0 and 1000),
  add column balance_open       boolean not null default false;
create index orders_balance_open_idx on public.orders (shop_id, company_id) where balance_open;

-- 3. Collections ----------------------------------------------------------
create table public.company_collections (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references public.shops (id) on delete cascade,
  number           integer not null,
  company_id       uuid references public.delivery_companies (id),
  company_name     text,                       -- snapshot (null = orders saved without a company)
  created_at       timestamptz not null default now(),
  created_by       uuid,
  created_by_label text,
  orders_count     integer not null check (orders_count > 0),
  expected         numeric(12, 2) not null,    -- sum of the lines' "due"
  received         numeric(12, 2) not null check (received between -100000 and 100000),
  difference       numeric(12, 2) generated always as (received - expected) stored,
  note             text check (note is null or (char_length(note) <= 300 and not private.has_html_tag(note))),
  money_entry_id   uuid references public.money_entries (id),  -- Step 15: the cash box entry
  deleted_at       timestamptz,
  deleted_by       uuid,
  delete_reason    text check (delete_reason is null or char_length(delete_reason) <= 300),
  unique (shop_id, number),
  check (received = expected or note is not null)
);
create table public.company_collection_lines (
  collection_id uuid not null references public.company_collections (id) on delete cascade,
  order_id      uuid not null references public.orders (id) on delete cascade,
  kind          text not null check (kind in ('delivered', 'returned')),
  collect       numeric(12, 2) not null,
  fee           numeric(12, 2) not null,
  due           numeric(12, 2) not null,
  made_paid     boolean not null default false,   -- this collection marked the order paid
  primary key (collection_id, order_id)
);
create index company_collections_shop_idx on public.company_collections (shop_id, created_at desc);
create index company_collection_lines_order_idx on public.company_collection_lines (order_id);
alter table public.orders add column collection_id uuid references public.company_collections (id);

alter table public.company_collections enable row level security;
alter table public.company_collection_lines enable row level security;
create policy "Members read their shop's collections"
  on public.company_collections for select to authenticated using (private.is_shop_member(shop_id));
create policy "Members read their shop's collection lines"
  on public.company_collection_lines for select to authenticated
  using (exists (select 1 from public.company_collections c where c.id = collection_id and private.is_shop_member(c.shop_id)));

-- One order's balance line (the TS twin is lib/orders/balances.ts).
create function private.balance_line(o public.orders)
returns table (kind text, collect numeric, fee numeric, due numeric)
language sql immutable set search_path = ''
as $$
  select 'returned', 0::numeric, coalesce(o.company_return_fee, 0), -coalesce(o.company_return_fee, 0)
   where o.stage = 'returned'
  union all
  select 'delivered', x.c, coalesce(o.company_fee, 0), x.c - coalesce(o.company_fee, 0)
    from (select case when o.status = 'paid' then 0
                      else greatest(0, o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end) end as c) x
   where o.stage = 'delivered'
$$;

-- ---------------------------------------------------------------------
-- 4. Saving the lists (owners) — now with the company fees
-- ---------------------------------------------------------------------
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
  v_fee   numeric;
  v_ret   numeric;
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
    v_fee   := nullif(v_item ->> 'fee_delivery', '')::numeric;
    v_ret   := nullif(v_item ->> 'fee_return', '')::numeric;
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
      insert into public.delivery_companies as c (id, shop_id, name, phone, note, active, position, fee_delivery, fee_return)
      values (coalesce(v_id, gen_random_uuid()), p_shop_id, v_name, v_phone, v_note, coalesce((v_item ->> 'active')::boolean, true), v_pos, v_fee, v_ret)
      on conflict (id) do update
        set name = excluded.name, phone = excluded.phone, note = excluded.note, active = excluded.active, position = excluded.position,
            fee_delivery = excluded.fee_delivery, fee_return = excluded.fee_return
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

-- ---------------------------------------------------------------------
-- 5. Hand-over: company orders open a balance with the fee snapshot
-- ---------------------------------------------------------------------
create or replace function public.orders_handover(p_shop_id uuid, p_ids uuid[], p_kind text, p_partner uuid, p_tracking jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype;
  v_name  text;
  v_fee   numeric;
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
    update public.orders
       set handover_id = v_id,
           company_id = case when p_kind = 'company' then p_partner end,
           driver_id = case when p_kind = 'driver' then p_partner end,
           tracking_number = coalesce(v_track, tracking_number),
           company_fee = case when p_kind = 'company' then coalesce(v_fee, o.delivery_fee) end,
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

-- ---------------------------------------------------------------------
-- 6. Returns: no_answer = refused; company return fee
-- ---------------------------------------------------------------------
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
    v_rfee := coalesce((select c.fee_return from public.delivery_companies c where c.id = o.company_id), 0);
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

create or replace function private.record_delivery_outcome()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_phone text;
  v_out   text := case
                    when new.stage = 'returned' then case when new.return_reason in ('refused_door', 'no_answer') then 'refused' end
                    when new.status = 'refused' then 'refused'
                    when new.status = 'paid' or new.stage in ('delivered', 'picked_up') then 'delivered' end;
begin
  if new.method = 'dine_in' or new.customer_id is null or v_out is null then
    delete from public.delivery_outcomes d where d.order_id = new.id;
    return new;
  end if;
  select c.phone into v_phone from public.customers c where c.id = new.customer_id;
  insert into public.delivery_outcomes (phone_hash, shop_id, order_id, outcome)
  values (private.phone_hash(v_phone), new.shop_id, new.id, v_out)
  on conflict (order_id)
    do update set outcome = excluded.outcome, phone_hash = excluded.phone_hash;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. The fee of one open order (members): delivery fee, or the return fee once returned
-- ---------------------------------------------------------------------
create function public.order_set_company_fee(p_order_id uuid, p_fee numeric)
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
    update public.orders set company_fee = p_fee where id = o.id;
  end if;
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id,
          case when o.stage = 'returned' then 'Return fee: $' else 'Delivery company fee: $' end || to_char(p_fee, 'FM999999990.00'),
          (select auth.uid()), private.actor_label());
  return jsonb_build_object('order_id', o.id, 'fee', p_fee);
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Collect (members) — ALL or NOTHING
-- ---------------------------------------------------------------------
create function public.company_collect(p_shop_id uuid, p_company_id uuid, p_ids uuid[], p_received numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o          public.orders%rowtype;
  l          record;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_expected numeric := 0;
  v_id       uuid;
  v_no       integer;
  v_name     text;
  v_paid     boolean;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then
    raise exception 'Choose 1 to 500 orders' using errcode = '22023';
  end if;
  if p_received is null or p_received < -100000 or p_received > 100000 or p_received <> round(p_received, 2) then
    raise exception 'Type the amount received in USD' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) > 300 or private.has_html_tag(v_note)) then
    raise exception 'The note can be up to 300 characters, without HTML' using errcode = '22023';
  end if;
  if (select count(*) from public.orders where id = any (p_ids) and shop_id = p_shop_id) <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'Some orders are not from this shop' using errcode = '42501';
  end if;
  if p_company_id is not null then
    select name into v_name from public.delivery_companies where id = p_company_id and shop_id = p_shop_id;
    if v_name is null then
      raise exception 'Company not found' using errcode = '42501';
    end if;
  end if;

  -- Every order must be open with THIS company, and delivered or returned.
  for o in select * from public.orders where id = any (p_ids) order by order_number for update loop
    if not o.balance_open or o.company_id is distinct from p_company_id or o.stage not in ('delivered', 'returned') then
      raise exception 'Order % is not waiting to be collected from this company', o.display_number using errcode = 'P0001';
    end if;
    select sum(b.due) + v_expected into v_expected from private.balance_line(o) b;
  end loop;
  if round(p_received, 2) <> round(v_expected, 2) and v_note is null then
    raise exception 'The amount is different from the total (%): please add a note', to_char(v_expected, 'FM999999990.00') using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('collection:' || p_shop_id::text));
  select coalesce(max(number), 0) + 1 into v_no from public.company_collections where shop_id = p_shop_id;
  insert into public.company_collections
    (shop_id, number, company_id, company_name, created_by, created_by_label, orders_count, expected, received, note)
  values (p_shop_id, v_no, p_company_id, v_name, (select auth.uid()), private.actor_label(),
          cardinality(array(select distinct unnest(p_ids))), v_expected, p_received, v_note)
  returning id into v_id;

  for o in select * from public.orders where id = any (p_ids) order by order_number loop
    select * into l from private.balance_line(o) limit 1;
    v_paid := o.stage = 'delivered' and o.status = 'pending';
    insert into public.company_collection_lines (collection_id, order_id, kind, collect, fee, due, made_paid)
    values (v_id, o.id, l.kind, l.collect, l.fee, l.due, v_paid);
    if v_paid then
      perform set_config('app.keep_stage', 'on', true);
      update public.orders set status = 'paid' where id = o.id;
      perform set_config('app.keep_stage', '', true);
    end if;
    update public.orders set balance_open = false, collection_id = v_id where id = o.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (p_shop_id, o.id,
            'Collection #' || v_no || coalesce(' from ' || v_name, '') || ': '
              || case when l.kind = 'returned' then 'return fee $' || to_char(l.fee, 'FM999999990.00')
                      else 'collected $' || to_char(l.collect, 'FM999999990.00') || ', fee $' || to_char(l.fee, 'FM999999990.00') end
              || coalesce(' — ' || v_note, ''),
            (select auth.uid()), private.actor_label());
  end loop;
  return jsonb_build_object('collection_id', v_id, 'number', v_no, 'expected', v_expected, 'received', p_received);
end;
$$;

-- Undo a collection made by mistake (OWNERS, the same day in Lebanon, a reason).
create function public.company_collection_delete(p_collection_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  k     public.company_collections%rowtype;
  l     record;
  v_why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into k from public.company_collections where id = p_collection_id for update;
  if not found or not private.is_shop_owner(k.shop_id) then
    raise exception 'Only the shop owner can undo a collection' using errcode = '42501';
  end if;
  if k.deleted_at is not null then
    raise exception 'This collection was already undone' using errcode = 'P0001';
  end if;
  if k.money_entry_id is not null then
    raise exception 'This collection is already in the cash box' using errcode = 'P0001';
  end if;
  if (k.created_at at time zone 'Asia/Beirut')::date <> (now() at time zone 'Asia/Beirut')::date then
    raise exception 'Only a collection made today can be undone' using errcode = 'P0001';
  end if;
  if v_why is null or char_length(v_why) > 300 or private.has_html_tag(v_why) then
    raise exception 'Please write why (up to 300 characters)' using errcode = '22023';
  end if;

  for l in select * from public.company_collection_lines where collection_id = k.id loop
    if l.made_paid then
      perform set_config('app.reopen_paid_order', 'on', true);
      update public.orders set status = 'pending' where id = l.order_id and status = 'paid';
      perform set_config('app.reopen_paid_order', '', true);
    end if;
    update public.orders set balance_open = true, collection_id = null where id = l.order_id and collection_id = k.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (k.shop_id, l.order_id, 'Collection #' || k.number || ' undone — ' || v_why, (select auth.uid()), private.actor_label());
  end loop;
  update public.company_collections set deleted_at = now(), deleted_by = (select auth.uid()), delete_reason = v_why where id = k.id;
  return jsonb_build_object('collection_id', k.id, 'undone', true);
end;
$$;

-- "Mark paid" can't skip the collection: an order open with a company is paid by collecting it.
create or replace function public.mark_paid(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.status <> 'pending' then
    raise exception 'Only pending orders can be marked as paid (this order is %)', o.status;
  end if;
  if o.balance_open then
    raise exception 'This order is with a delivery company: collect it in Delivery balances' using errcode = 'P0001';
  end if;
  update public.orders set status = 'paid' where id = o.id;
  return jsonb_build_object('order_id', o.id, 'display_number', o.display_number, 'status', 'paid');
end;
$$;

-- B1's quick "Mark paid" is replaced by collections.
drop function public.orders_mark_paid(uuid, uuid[], text);

-- ---------------------------------------------------------------------
-- 9. Permissions
-- ---------------------------------------------------------------------
revoke all on public.company_collections, public.company_collection_lines from public, anon, authenticated;
grant select on public.company_collections, public.company_collection_lines to authenticated;
revoke all on function private.balance_line(public.orders) from public, anon, authenticated;
revoke all on function public.order_set_company_fee(uuid, numeric),
  public.company_collect(uuid, uuid, uuid[], numeric, text),
  public.company_collection_delete(uuid, text)
  from public, anon, authenticated;
grant execute on function public.order_set_company_fee(uuid, numeric),
  public.company_collect(uuid, uuid, uuid[], numeric, text),
  public.company_collection_delete(uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- 10. Backfill — LAST, after every ALTER TABLE on orders: updating orders
--     queues the deferred total check, and Postgres refuses to ALTER a table
--     with pending trigger events (55006).
-- ---------------------------------------------------------------------
-- Existing company orders on their way / delivered with the cash still out: open, fee = their delivery fee.
update public.orders o
   set balance_open = true,
       company_fee = coalesce((select c.fee_delivery from public.delivery_companies c where c.id = o.company_id), o.delivery_fee)
 where o.method = 'delivery' and o.status = 'pending' and o.stage in ('in_transit', 'delivered')
   and (o.company_id is not null or exists (select 1 from public.order_handovers h where h.id = o.handover_id and h.kind = 'company'));
