-- Whish = items only (shop setting, on by default): a Whish DELIVERY order is paid in two parts —
-- the customer sends total − delivery fee on Whish, and pays the delivery fee in cash to the driver.
--   * shops.whish_items_only (owners), snapshot on the order (orders.whish_items_only) at checkout.
--   * private.whish_cash(o) = the cash part (the delivery fee) — 0 for pickup / full-Whish / cash orders.
--   * private.cash_part(o)  = what the courier collects at the door (0 once paid).
--   * whish_received: such an order stays PENDING until the cash part is in (own driver delivered /
--     company collection); move_order + company_collect then make it paid.
--   * Delivery company: it collects the delivery fee and KEEPS it → that order's balance line is $0.
--   * Tracking page: whish_amount + cash.
-- Mirrors: lib/orders/whish-split.ts (unit-tested with the same cases).

alter table public.shops add column if not exists whish_items_only boolean not null default true;
grant update (whish_items_only) on public.shops to authenticated;

alter table public.orders add column if not exists whish_items_only boolean not null default false;

create or replace function private.whish_cash(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when o.payment_method = 'whish' and o.whish_items_only and o.method = 'delivery'
              then greatest(0, coalesce(o.delivery_fee, 0)) else 0 end
$$;

create or replace function private.cash_part(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when o.status = 'paid' then 0
              when private.whish_cash(o) > 0 then private.whish_cash(o)
              else greatest(0, o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end) end
$$;

revoke all on function private.whish_cash(public.orders), private.cash_part(public.orders) from public, anon, authenticated;

create or replace function private.apply_order_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay  text := nullif(current_setting('app.order_payment', true), '');
  v_shop record;
begin
  if v_pay is distinct from 'whish' then
    return new;
  end if;
  select whish_on, whish_minutes, whish_items_only into v_shop from public.shops where id = new.shop_id;
  if not coalesce(v_shop.whish_on, false) or new.method not in ('delivery', 'pickup') or new.table_bill_id is not null then
    perform private.refuse_order('whish_off');
  end if;
  new.payment_method := 'whish';
  new.whish_status := 'waiting';
  new.whish_items_only := coalesce(v_shop.whish_items_only, true);
  new.whish_due_at := now() + make_interval(mins => v_shop.whish_minutes);
  return new;
end;
$$;

create or replace function public.whish_received(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.payment_method <> 'whish' or o.whish_status not in ('waiting', 'proof') then
    raise exception 'This order is not waiting for a Whish payment' using errcode = 'P0001';
  end if;
  if o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order is % — it can''t be marked paid', o.status using errcode = 'P0001';
  end if;
  update public.orders set whish_status = 'received', whish_received_at = now() where id = o.id;
  if o.status = 'unconfirmed' then
    update public.orders set status = 'pending' where id = o.id;
  end if;
  -- Items only on Whish (delivery fee in cash on delivery): paid once that cash is in too —
  -- already delivered by our own driver / collected from the company, else at delivery / collection.
  if private.whish_cash(o) > 0 and not (o.stage = 'delivered' and not o.balance_open) then
    perform private.money_history(o, 'Whish payment received ($' || to_char(o.total - private.whish_cash(o), 'FM999999990.00')
      || ') — delivery fee $' || to_char(private.whish_cash(o), 'FM999999990.00') || ' in cash on delivery');
    return jsonb_build_object('order_id', o.id, 'status', 'pending');
  end if;
  perform set_config('app.keep_stage', 'on', true);
  update public.orders set status = 'paid' where id = o.id;
  perform set_config('app.keep_stage', '', true);
  perform private.money_history(o, 'Whish payment received');
  return jsonb_build_object('order_id', o.id, 'status', 'paid');
end;
$$;

create or replace function private.move_order(o public.orders, p_stage text, p_prep integer default null)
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
  -- Whish items only: the driver brought the delivery fee, and the Whish part is already in.
  if o.status in ('unconfirmed', 'pending')
     and (o.payment_method = 'cod' or (private.whish_cash(o) > 0 and o.whish_status = 'received'))
     and (p_stage = 'picked_up' or (p_stage = 'delivered' and o.stage = 'out_for_delivery')) then
    update public.orders set status = 'paid' where id = o.id;
  end if;
  perform set_config('app.keep_stage', '', true);
  return p_stage;
end;
$$;

create or replace function private.balance_line(o public.orders)
returns table (kind text, collect numeric, fee numeric, due numeric)
language sql immutable set search_path = ''
as $$
  select 'returned', 0::numeric, coalesce(o.company_return_fee, 0), -coalesce(o.company_return_fee, 0)
   where o.stage = 'returned'
  union all
  -- Whish items only: the company collects the delivery fee and KEEPS it (due 0).
  select 'delivered', x.c, x.f, x.c - x.f
    from (select private.cash_part(o) as c,
                 case when private.whish_cash(o) > 0 then private.cash_part(o) else coalesce(o.company_fee, 0) end as f) x
   where o.stage = 'delivered'
$$;

create or replace function public.company_collect(p_shop_id uuid, p_company_id uuid, p_ids uuid[], p_received numeric, p_note text default null)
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
    -- Whish items only: paid only once the Whish part is in too (else it stays pending, cash settled).
    v_paid := o.stage = 'delivered' and o.status = 'pending'
              and not (private.whish_cash(o) > 0 and o.whish_status is distinct from 'received');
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

create or replace function private.track_view(o public.orders)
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
  if private.can_review(o) and not exists (select 1 from public.order_reviews r where r.order_id = o.id) then
    v_review := private.review_token_for(o.id, o.shop_id);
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
    -- Whish items only: what to send on Whish, and the cash to have ready at the door.
    'whish_amount', case when o.payment_method = 'whish' then o.total - private.whish_cash(o) end,
    'cash', private.cash_part(o),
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
