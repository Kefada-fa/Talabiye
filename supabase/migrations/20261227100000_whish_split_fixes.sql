-- Step 11 W-fix (follows 20261226100000): Whish items-only edge cases.
--   * Delivery company sheet / balances: an items-only Whish order = "Collect from customer" the
--     delivery fee (the company keeps it), Company fee = its fee, Due to you = the difference
--     (normally $0). Free delivery (customer fee $0) = nothing to collect, the shop owes the
--     company's fee: a minus line, like return fees.
--   * Hand-over: a company with no fee of its own takes the fee the customer pays (delivery fee,
--     or the courier fee for items-only Whish orders).
--   * "Customer pays cash instead": the delivery fee (and its TVA, when taxed) comes back into the
--     order total; the order is a normal cash-on-delivery order again.
--   * My orders: each order also says what went on Whish (the split is shown, never one mixed total).
-- Mirrors: lib/orders/balances.ts, lib/orders/whish-split.ts.

create or replace function private.balance_line(o public.orders)
returns table (kind text, collect numeric, fee numeric, due numeric)
language sql immutable set search_path = ''
as $$
  select 'returned', 0::numeric, coalesce(o.company_return_fee, 0), -coalesce(o.company_return_fee, 0)
   where o.stage = 'returned'
  union all
  -- Items-only Whish: the company collects the delivery fee (its own) and keeps it.
  select 'delivered', x.c, x.f, x.c - x.f
    from (select case when o.payment_method = 'whish' and o.whish_items_only then private.whish_cash(o)
                      else private.cash_part(o) end as c,
                 coalesce(o.company_fee, 0) as f) x
   where o.stage = 'delivered'
$$;
revoke all on function private.balance_line(public.orders) from public, anon, authenticated;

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
           company_fee = case when p_kind = 'company' then coalesce(v_fee, o.delivery_fee + coalesce(o.courier_fee, 0)) end,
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

create or replace function public.whish_to_cash(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
  v_tvd numeric := 0;
begin
  if o.payment_method <> 'whish' or o.whish_status not in ('waiting', 'proof') or o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order can''t switch to cash now' using errcode = 'P0001';
  end if;
  update public.orders set payment_method = 'cod', whish_status = null, whish_due_at = null where id = o.id;
  -- Items-only Whish: the delivery fee comes back into the shop's order (cash on delivery = everything).
  if o.whish_items_only and coalesce(o.courier_fee, 0) > 0 then
    v_tvd := case when coalesce(o.tva_on_delivery, false) then private.tva_part(o.courier_fee, o.tva_rate, o.tva_included) else 0 end;
    update public.orders
       set delivery_fee = o.courier_fee,
           tva_amount   = coalesce(o.tva_amount, 0) + v_tvd,
           tva_added    = coalesce(o.tva_added, 0) + case when coalesce(o.tva_included, true) then 0 else v_tvd end,
           total        = o.total + o.courier_fee + case when coalesce(o.tva_included, true) then 0 else v_tvd end,
           courier_fee  = null,
           whish_items_only = false
     where id = o.id;
  elsif o.whish_items_only then
    update public.orders set whish_items_only = false where id = o.id;
  end if;
  perform private.money_history(o, 'Switched to cash (no Whish payment)');
  return jsonb_build_object('order_id', o.id, 'payment_method', 'cod');
end;
$$;

create or replace function public.my_orders(p_shop_id uuid, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid;
  c          public.customers%rowtype;
  v_reviews  boolean;
begin
  perform private.hit('my', p_ip);
  v_customer := private.device_customer(p_shop_id, p_device);
  if v_customer is null then
    return null;
  end if;
  select * into c from public.customers where id = v_customer;
  select reviews_on into v_reviews from public.shops where id = p_shop_id;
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
          'total', o.total + coalesce(o.courier_fee, 0),
          -- Whish = items only: what went on Whish and what is cash to the driver (never one mixed total).
          'whish_amount', case when o.payment_method = 'whish' then o.total end,
          'whish_received', o.payment_method = 'whish' and o.whish_status = 'received',
          'track_token', case when o.table_bill_id is null then o.track_token end,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'unit_price', i.unit_price, 'photo', i.photo,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.order_reviews r where r.order_id = o.id),
          'review_token', case
            when v_reviews and private.can_review(o)
             and not exists (select 1 from public.order_reviews r where r.order_id = o.id)
            then private.review_token_for(o.id, o.shop_id) end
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
