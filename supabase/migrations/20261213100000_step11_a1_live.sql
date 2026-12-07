-- =====================================================================
-- STEP 11 · PART A1 — "Live" area: where each order IS (stage), the
-- Orders board, bulk actions, the kitchen screen switch.
--
-- An order now has TWO things:
--   status  = money / accounting (unchanged: unconfirmed → pending → paid,
--             cancelled, refused — same functions, same guard)
--   stage   = where the order is:
--             new → confirmed → preparing → ready
--               → in_transit (delivery company) / out_for_delivery (own driver) → delivered
--               → picked_up (pickup) · served (dine-in) · returned (Part B)
--             null = not on any board (cancelled / refused)
--
-- The stage follows what already happens (one trigger keeps them in step):
--   confirm (status → pending)        → confirmed
--   kitchen preparing / ready         → preparing / ready
--   "Mark paid" on an open order      → delivered / picked_up / served
--   cancelled / refused               → null (unless "returned")
-- Members move it on purpose only with order_stage() / orders_bulk().
-- =====================================================================


-- =====================================================================
-- 1. SETTINGS
-- =====================================================================
-- Who delivers: a delivery company (default), own drivers (restaurants), or both.
alter table public.shops
  add column delivery_by text not null default 'company' check (delivery_by in ('company', 'own', 'both'));
grant update (delivery_by) on public.shops to authenticated;
update public.shops s set delivery_by = 'own'
 where exists (select 1 from public.shop_restaurant_settings r where r.shop_id = s.id and r.restaurant_on);

-- Kitchen screen (off by default, also for existing restaurants) and
-- "print the kitchen ticket when an order is confirmed" (used while it's off).
alter table public.shop_restaurant_settings
  add column kitchen_screen_on        boolean not null default false,
  add column kitchen_print_on_confirm boolean not null default true;
grant update (kitchen_screen_on, kitchen_print_on_confirm) on public.shop_restaurant_settings to authenticated;


-- =====================================================================
-- 2. ORDERS: the stage
-- =====================================================================
alter table public.orders
  add column stage    text default 'new'
    check (stage in ('new', 'confirmed', 'preparing', 'ready', 'in_transit', 'out_for_delivery',
                     'delivered', 'picked_up', 'served', 'returned')),
  add column stage_at timestamptz not null default now();

-- (index first: the backfill below leaves checks waiting until commit)
create index orders_live_idx on public.orders (shop_id, stage, stage_at)
  where stage is not null;

-- Existing orders (approved list):
--   unconfirmed → new · pending → confirmed (or preparing / ready / served
--   from the kitchen) · paid → delivered / picked_up / served by order type
--   · cancelled / refused → null.
update public.orders o set
  stage = case
    when o.status = 'unconfirmed' and o.table_bill_id is not null and o.kitchen_state in ('new', 'preparing', 'ready') then
      case o.kitchen_state when 'preparing' then 'preparing' when 'ready' then 'ready' else 'confirmed' end
    when o.status = 'unconfirmed' then 'new'
    when o.status = 'pending' then
      case
        when o.kitchen_state = 'preparing' then 'preparing'
        when o.kitchen_state = 'ready' then 'ready'
        when o.kitchen_state = 'done' and o.method = 'dine_in' then 'served'
        else 'confirmed'
      end
    when o.status = 'paid' then
      case o.method when 'pickup' then 'picked_up' when 'dine_in' then 'served' else 'delivered' end
    else null
  end,
  stage_at = coalesce(o.paid_at, o.created_at);

-- Keeps the stage in step with status and kitchen changes (BEFORE: only NEW
-- is changed, so nothing loops). Order matters: status first, then kitchen.
create function private.sync_order_stage()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_final text := case new.method when 'pickup' then 'picked_up' when 'dine_in' then 'served' else 'delivered' end;
begin
  if tg_op = 'INSERT' then
    -- A table round that goes straight to the kitchen (phone already OK'd) is confirmed.
    new.stage := case when new.table_bill_id is not null and new.kitchen_state = 'new' then 'confirmed' else 'new' end;
    new.stage_at := now();
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status in ('cancelled', 'refused') then
      if new.stage is distinct from 'returned' then new.stage := null; end if;
    elsif new.status = 'pending' and old.status = 'unconfirmed' and new.stage = 'new' then
      new.stage := 'confirmed';
    elsif new.status = 'paid' and coalesce(current_setting('app.keep_stage', true), '') <> 'on'
          and new.stage in ('new', 'confirmed', 'preparing', 'ready', 'in_transit', 'out_for_delivery') then
      -- "Mark paid" on an open order = it was handed over and paid.
      new.stage := v_final;
    end if;
  end if;

  if new.kitchen_state is distinct from old.kitchen_state and new.stage is not null then
    if old.kitchen_state = 'held' and new.kitchen_state = 'new' and new.stage = 'new' then
      new.stage := 'confirmed'; -- a table round OK'd by staff
    elsif new.kitchen_state = 'preparing' and new.stage in ('new', 'confirmed', 'ready') then
      new.stage := 'preparing';
    elsif new.kitchen_state = 'ready' and new.stage in ('new', 'confirmed', 'preparing') then
      new.stage := 'ready';
    elsif new.kitchen_state = 'done' and new.method = 'dine_in' and new.stage in ('confirmed', 'preparing', 'ready') then
      new.stage := 'served'; -- a dine-in dish done in the kitchen = at the table
    end if;
  end if;

  -- Past "ready": off the kitchen screen.
  if new.stage in ('in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'served', 'returned')
     and new.kitchen_state in ('new', 'preparing', 'ready') then
    new.kitchen_state := 'done';
  end if;

  if new.stage is distinct from old.stage then
    new.stage_at := now();
  end if;
  return new;
end;
$$;

create trigger orders_sync_stage
  before insert or update of status, kitchen_state, stage on public.orders
  for each row execute function private.sync_order_stage();

-- History: every stage a person moved the order to.
create function private.write_stage_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_text text;
begin
  if new.stage is not distinct from old.stage or new.stage is null then
    return null;
  end if;
  -- "Confirmed" is already written by the status history.
  if new.stage = 'confirmed' or (new.stage in ('delivered', 'picked_up', 'served') and new.status = 'paid' and old.status = 'pending') then
    return null;
  end if;
  v_text := case new.stage
    when 'preparing'        then case when new.kitchen_state is not null then 'Preparing' else 'Packing' end
    when 'ready'            then case new.method when 'pickup' then 'Ready for pickup' else 'Ready' end
    when 'in_transit'       then 'Handed to the delivery company'
    when 'out_for_delivery' then 'Out for delivery'
    when 'delivered'        then 'Delivered'
    when 'picked_up'        then 'Picked up'
    when 'served'           then 'Served'
    when 'returned'         then 'Returned'
    else 'Stage: ' || new.stage
  end;
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (new.shop_id, new.id, v_text, (select auth.uid()), private.actor_label());
  return null;
end;
$$;

create trigger orders_write_stage_history
  after update of stage on public.orders
  for each row execute function private.write_stage_history();


-- A delivery that reached the customer counts as "delivered" for the phone's
-- record even while the company still holds the cash (stage delivered,
-- status pending). Refused stays refused.
create or replace function private.record_delivery_outcome()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_phone text;
  v_out   text := case when new.status = 'refused' then 'refused'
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

drop trigger orders_record_delivery_outcome on public.orders;
create trigger orders_record_delivery_outcome
  after insert or update of status, stage on public.orders
  for each row execute function private.record_delivery_outcome();


-- =====================================================================
-- 3. MOVING AN ORDER (members of its shop)
-- =====================================================================
-- One move, checked. p_stage = confirmed | preparing | ready | in_transit
-- | out_for_delivery | delivered | picked_up | served. p_prep = minutes
-- (restaurant confirm, optional). Cash orders: picked up / delivered by
-- our own driver = paid; delivered by a company = still "cash with the
-- company" (pending) until "Mark paid".
create function private.move_order(o public.orders, p_stage text, p_prep integer default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_by      text := (select delivery_by from public.shops where id = o.shop_id);
  v_ready   timestamptz;
begin
  if o.status in ('cancelled', 'refused') or o.stage is null then
    raise exception 'This order is % — it is not on the board any more', o.status using errcode = 'P0001';
  end if;

  if p_stage = 'confirmed' then
    if o.status <> 'unconfirmed' or o.stage <> 'new' then
      raise exception 'Order % is already confirmed', o.display_number using errcode = 'P0001';
    end if;
    if p_prep is not null then
      if p_prep not between 1 and 600 then
        raise exception 'Prep time must be 1 to 600 minutes' using errcode = '22023';
      end if;
      v_ready := now() + make_interval(mins => p_prep);
      if o.fulfil_time is not null then
        v_ready := greatest(v_ready, (o.fulfil_date + o.fulfil_time) at time zone 'Asia/Beirut');
      end if;
    end if;
    update public.orders
       set status = 'pending',
           prep_minutes = coalesce(p_prep, prep_minutes),
           ready_at = coalesce(v_ready, ready_at)
     where id = o.id;
    return 'confirmed';
  end if;

  if o.status = 'unconfirmed' and not (o.table_bill_id is not null and o.stage <> 'new') then
    raise exception 'Confirm order % first', o.display_number using errcode = 'P0001';
  end if;

  if p_stage = 'preparing' then
    if o.stage not in ('confirmed', 'ready') then
      raise exception 'Order % can''t go back to preparing now', o.display_number using errcode = 'P0001';
    end if;
  elsif p_stage = 'ready' then
    if o.stage not in ('confirmed', 'preparing') then
      raise exception 'Order % is not being prepared', o.display_number using errcode = 'P0001';
    end if;
  elsif p_stage in ('in_transit', 'out_for_delivery') then
    if o.method <> 'delivery' then
      raise exception 'Order % is not a delivery', o.display_number using errcode = 'P0001';
    end if;
    if (p_stage = 'in_transit' and v_by = 'own') or (p_stage = 'out_for_delivery' and v_by = 'company') then
      raise exception 'Your shop doesn''t deliver this way (Settings → Delivery)' using errcode = 'P0001';
    end if;
    if o.stage not in ('confirmed', 'preparing', 'ready') then
      raise exception 'Order % can''t be handed over now', o.display_number using errcode = 'P0001';
    end if;
  elsif p_stage = 'delivered' then
    if o.method <> 'delivery' or o.stage not in ('in_transit', 'out_for_delivery') then
      raise exception 'Order % is not on its way', o.display_number using errcode = 'P0001';
    end if;
  elsif p_stage = 'picked_up' then
    if o.method <> 'pickup' or o.stage not in ('confirmed', 'preparing', 'ready') then
      raise exception 'Order % can''t be picked up now', o.display_number using errcode = 'P0001';
    end if;
  elsif p_stage = 'served' then
    if o.method <> 'dine_in' or o.stage not in ('confirmed', 'preparing', 'ready') then
      raise exception 'This round can''t be served now' using errcode = 'P0001';
    end if;
  else
    raise exception 'Unknown step' using errcode = '22023';
  end if;

  -- A table round still "unconfirmed" (straight from an OK'd phone) is now accepted.
  if o.status = 'unconfirmed' then
    update public.orders set status = 'pending' where id = o.id;
  end if;

  perform set_config('app.keep_stage', 'on', true);
  update public.orders
     set stage = p_stage,
         kitchen_state = case
           when kitchen_state is null or kitchen_state = 'held' then kitchen_state
           when p_stage = 'preparing' then 'preparing'
           when p_stage = 'ready' then 'ready'
           else kitchen_state end
   where id = o.id;
  -- Paid on hand-over: pickup, or our own driver brought the cash.
  if o.status in ('unconfirmed', 'pending') and o.payment_method = 'cod'
     and (p_stage = 'picked_up' or (p_stage = 'delivered' and o.stage = 'out_for_delivery')) then
    update public.orders set status = 'paid' where id = o.id;
  end if;
  perform set_config('app.keep_stage', '', true);
  return p_stage;
end;
$$;

create function public.order_stage(p_order_id uuid, p_stage text, p_prep integer default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  perform private.move_order(o, p_stage, p_prep);
  select * into o from public.orders where id = p_order_id;
  return jsonb_build_object('order_id', o.id, 'stage', o.stage, 'status', o.status);
end;
$$;

-- Several orders at once — ALL or NOTHING (one problem = nothing changes),
-- and only orders of THIS shop. Actions: confirm | ready | handed (to the
-- delivery company) | out (own driver) | delivered.
create function public.orders_bulk(p_shop_id uuid, p_ids uuid[], p_action text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o    public.orders%rowtype;
  v_n  integer := 0;
  v_st text := case p_action when 'confirm' then 'confirmed' when 'ready' then 'ready' when 'handed' then 'in_transit'
                       when 'out' then 'out_for_delivery' when 'delivered' then 'delivered' end;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if v_st is null then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 200 then
    raise exception 'Choose 1 to 200 orders' using errcode = '22023';
  end if;
  if (select count(*) from public.orders where id = any (p_ids) and shop_id = p_shop_id) <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'Some orders are not from this shop' using errcode = '42501';
  end if;
  for o in select * from public.orders where id = any (p_ids) order by order_number for update loop
    perform private.move_order(o, v_st);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('done', v_n);
end;
$$;


-- =====================================================================
-- 4. "NEEDS YOU" (one badge on Live) + refusal chips
-- =====================================================================
-- New delivery / pickup orders to confirm, table rounds needing an OK,
-- bills asked, waiters called — and which tab has the OLDEST waiting item.
-- (Whish to check is added in A2.)
create function public.live_needs(p_shop_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_orders  integer;
  v_rounds  integer;
  v_bills   integer;
  v_waiters integer;
  v_o timestamptz; v_r timestamptz; v_b timestamptz; v_w timestamptz;
  v_tab text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  select count(*), min(created_at) into v_orders, v_o from public.orders
   where shop_id = p_shop_id and status = 'unconfirmed' and stage = 'new' and table_bill_id is null;
  select count(*), min(created_at) into v_rounds, v_r from public.orders
   where shop_id = p_shop_id and status = 'unconfirmed' and kitchen_state = 'held';
  select count(*), min(bill_asked_at) into v_bills, v_b from public.table_bills
   where shop_id = p_shop_id and status = 'open' and bill_asked_at is not null;
  select count(*), min(waiter_called_at) into v_waiters, v_w from public.shop_tables
   where shop_id = p_shop_id and waiter_called_at is not null;
  v_tab := case
    when v_o is not null and v_o <= least(coalesce(v_r, 'infinity'), coalesce(v_b, 'infinity'), coalesce(v_w, 'infinity')) then 'orders'
    when coalesce(v_r, v_b, v_w) is not null then 'tables'
    else null end;
  return jsonb_build_object('orders', v_orders, 'rounds', v_rounds, 'bills', v_bills, 'waiters', v_waiters,
                            'total', v_orders + v_rounds + v_bills + v_waiters, 'tab', v_tab);
end;
$$;

-- "Refused N× elsewhere": refusals of the same phone at OTHER shops, only
-- for orders older than 24 h (a just-made fake order doesn't count).
-- Only counts, only for this shop's own orders.
create function public.orders_risk(p_shop_id uuid, p_ids uuid[])
returns table (order_id uuid, refused integer)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  return query
    select o.id, (select count(*)::integer from public.delivery_outcomes d
                  join public.orders x on x.id = d.order_id
                  where d.phone_hash = private.phone_hash(c.phone) and d.outcome = 'refused'
                    and d.shop_id <> p_shop_id and x.created_at < now() - interval '24 hours')
    from public.orders o join public.customers c on c.id = o.customer_id
    where o.shop_id = p_shop_id and o.id = any (p_ids[1:300]);
end;
$$;


-- =====================================================================
-- 5. PERMISSIONS
-- =====================================================================
revoke all on function private.sync_order_stage(), private.write_stage_history(),
  private.move_order(public.orders, text, integer) from public, anon, authenticated;
revoke all on function public.order_stage(uuid, text, integer), public.orders_bulk(uuid, uuid[], text),
  public.live_needs(uuid), public.orders_risk(uuid, uuid[]) from public, anon;
grant execute on function public.order_stage(uuid, text, integer), public.orders_bulk(uuid, uuid[], text),
  public.live_needs(uuid), public.orders_risk(uuid, uuid[]) to authenticated, service_role;
