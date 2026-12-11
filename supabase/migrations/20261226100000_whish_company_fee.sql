-- Whish = items only, take 2 (follows 20261225100000):
--   * ONLY for shops that deliver with a delivery COMPANY (shops.delivery_by = 'company'). Shops with
--     their own drivers (own / both) always get the full amount on Whish.
--   * The delivery fee is the COMPANY's: at checkout it leaves the shop's order (delivery_fee = 0,
--     total = the items, no TVA on it) and is kept in orders.courier_fee — so the back office never
--     shows it for that order. The customer's pages (receipt, tracking, My orders) add it back:
--     "Delivery fee $4: pay it in cash to the driver".
--   * Whish received = paid at once again (the shop's money is complete).
--   * The company collects nothing for the shop on these orders and keeps its fee: balance line 0 / 0 / 0.
-- Mirrors: lib/orders/whish-split.ts.

alter table public.orders add column if not exists courier_fee numeric(10,2) check (courier_fee is null or courier_fee >= 0);

-- The customer's cash for the delivery company (items-only Whish orders), 0 otherwise.
create or replace function private.whish_cash(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when o.payment_method = 'whish' and o.whish_items_only then coalesce(o.courier_fee, 0) else 0 end
$$;

-- What the SHOP collects at the door through its courier (0 once paid; 0 for items-only Whish orders).
create or replace function private.cash_part(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when o.status = 'paid' then 0
              when o.payment_method = 'whish' and o.whish_items_only then 0
              else greatest(0, o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end) end
$$;

create or replace function private.balance_line(o public.orders)
returns table (kind text, collect numeric, fee numeric, due numeric)
language sql immutable set search_path = ''
as $$
  select 'returned', 0::numeric, coalesce(o.company_return_fee, 0), -coalesce(o.company_return_fee, 0)
   where o.stage = 'returned'
  union all
  -- Items-only Whish: nothing to collect for the shop, and the company keeps the fee it collected.
  select 'delivered', x.c, x.f, x.c - x.f
    from (select private.cash_part(o) as c,
                 case when o.payment_method = 'whish' and o.whish_items_only then 0 else coalesce(o.company_fee, 0) end as f) x
   where o.stage = 'delivered'
$$;
revoke all on function private.whish_cash(public.orders), private.cash_part(public.orders), private.balance_line(public.orders) from public, anon, authenticated;

create or replace function private.apply_order_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay  text := nullif(current_setting('app.order_payment', true), '');
  v_shop record;
  v_tvd  numeric := 0;
begin
  if v_pay is distinct from 'whish' then
    return new;
  end if;
  select whish_on, whish_minutes, whish_items_only, delivery_by into v_shop from public.shops where id = new.shop_id;
  if not coalesce(v_shop.whish_on, false) or new.method not in ('delivery', 'pickup') or new.table_bill_id is not null then
    perform private.refuse_order('whish_off');
  end if;
  new.payment_method := 'whish';
  new.whish_status := 'waiting';
  -- Items only on Whish: ONLY for shops delivering with a delivery company. The delivery fee then
  -- belongs to the company (the customer pays it to the driver in cash): it leaves the shop's order
  -- (delivery_fee 0, total = the items) and is kept apart in courier_fee for the customer's pages.
  new.whish_items_only := coalesce(v_shop.whish_items_only, true) and v_shop.delivery_by = 'company' and new.method = 'delivery';
  if new.whish_items_only and coalesce(new.delivery_fee, 0) > 0 then
    v_tvd := case when coalesce(new.tva_on_delivery, false) then private.tva_part(new.delivery_fee, new.tva_rate, new.tva_included) else 0 end;
    new.courier_fee := new.delivery_fee;
    new.tva_amount := greatest(0, coalesce(new.tva_amount, 0) - v_tvd);
    if not coalesce(new.tva_included, true) then
      new.tva_added := greatest(0, coalesce(new.tva_added, 0) - v_tvd);
      new.total := new.total - v_tvd;
    end if;
    new.total := new.total - new.delivery_fee;
    new.delivery_fee := 0;
  end if;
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
  perform set_config('app.keep_stage', 'on', true);
  update public.orders set status = 'paid' where id = o.id;
  perform set_config('app.keep_stage', '', true);
  perform private.money_history(o, 'Whish payment received');
  return jsonb_build_object('order_id', o.id, 'status', 'paid');
end;
$$;

create or replace function public.place_order_pay(
  p_payment          text,
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,
  p_policy_accepted  boolean,
  p_extras           jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb;
  o record;
begin
  if coalesce(p_payment, '') not in ('cod', 'whish') then
    raise exception 'Unknown payment method' using errcode = '22023';
  end if;
  perform set_config('app.order_payment', p_payment, true);
  r := public.place_order(p_shop_slug, p_customer_name, p_customer_phone, p_method, p_governorate, p_district,
                          p_city, p_neighbourhood, p_street, p_details, p_notes, p_items, p_policy_accepted, p_extras);
  perform set_config('app.order_payment', '', true);
  if coalesce((r ->> 'ok')::boolean, false) and r ? 'order_id' then
    select payment_method, whish_due_at, total, courier_fee, tva_amount, tva_added into o from public.orders where id = (r ->> 'order_id')::uuid;
    r := r || jsonb_build_object('payment_method', o.payment_method, 'whish_due_at', o.whish_due_at);
    if o.courier_fee is not null then
      -- Whish = the items (o.total); the delivery fee is paid in cash to the delivery company.
      r := r || jsonb_build_object('courier_fee', o.courier_fee, 'whish_amount', o.total,
                                   'delivery_fee', o.courier_fee, 'total', o.total + o.courier_fee);
      if r ? 'tva' and jsonb_typeof(r -> 'tva') = 'object' then
        r := jsonb_set(jsonb_set(r, '{tva,amount}', to_jsonb(o.tva_amount)), '{tva,added}', to_jsonb(o.tva_added));
      end if;
    end if;
  end if;
  return r;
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
    'whish_amount', case when o.payment_method = 'whish' then o.total end,
    -- cash to have ready: the company's delivery fee (items-only Whish), else what the shop collects.
    'cash', private.cash_part(o) + case when o.status in ('cancelled', 'refused') then 0 else coalesce(o.courier_fee, 0) end,
    'fulfil_date', o.fulfil_date,
    'fulfil_time', o.fulfil_time,
    'subtotal', o.subtotal,
    'discount', o.discount,
    'delivery_fee', o.delivery_fee + coalesce(o.courier_fee, 0),
    'extra_fees', o.extra_fees,
    'tva', case when o.tva_amount > 0 then jsonb_build_object(
        'rate', o.tva_rate, 'included', o.tva_included, 'amount', o.tva_amount, 'added', o.tva_added) end,
    'total', o.total + coalesce(o.courier_fee, 0),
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
