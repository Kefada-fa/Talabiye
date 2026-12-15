-- Step 12: refunds + exchange display fixes (owner test).
--   * Exchange "No refund" (tick box): when the new items cost less, the customer loses the difference; it is kept by
--     the shop in orders.exchange_kept (Step 15/16: counts as income / profit), no refund_owed.
--   * orders.exchange_fee = the exchange delivery fee as typed (the credit may have paid part of it: delivery_fee is
--     what is left). The screens show "Exchange credit −$19" + "Delivery $3" (= the full credit and the typed fee).
--   * Refunds are sent on WHISH only: refund_sent(order, note) (members, right "refund") — an order with "Refund owed $X"
--     (paid order edited down, paid order returned, exchange cheaper than what came back) → one order_refunds row
--     (amount, method 'whish', who, when; members read), orders.refunded += X, refund_owed cleared, history line.
--     Step 15 (money / cash box) and 16 (profit) read order_refunds as money going out.
-- Every DELETE / UPDATE has a WHERE.

alter table public.orders
  add column exchange_fee  numeric(10,2) check (exchange_fee is null or exchange_fee >= 0),
  add column exchange_kept numeric(12,2) check (exchange_kept is null or exchange_kept >= 0),
  add column refunded      numeric(12,2) not null default 0 check (refunded >= 0);

-- Exchanges made before this: the typed fee = what is left + the part the credit paid.
update public.orders
   set exchange_fee = delivery_fee + greatest(0, exchange_credit - discount - coalesce(refund_owed, 0))
 where source = 'exchange' and exchange_credit is not null and method = 'delivery';

create table public.order_refunds (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  shop_id    uuid not null references public.shops (id) on delete cascade,
  order_id   uuid not null references public.orders (id) on delete cascade,
  amount     numeric(12,2) not null check (amount > 0),
  method     text not null default 'whish' check (method in ('whish')),
  note       text check (char_length(note) <= 300),
  created_by uuid
);
create index order_refunds_shop_idx on public.order_refunds (shop_id, created_at);
create index order_refunds_order_idx on public.order_refunds (order_id);
alter table public.order_refunds enable row level security;
create policy "Members can view their refunds" on public.order_refunds
  for select to authenticated using (private.is_shop_member(shop_id));
revoke all on public.order_refunds from public, anon, authenticated;
grant select on public.order_refunds to authenticated;
grant all on public.order_refunds to service_role;

create function public.refund_sent(p_order uuid, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o      public.orders%rowtype := private.member_order_for_update(p_order);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform private.require_right(o.shop_id, 'refund');
  if coalesce(o.refund_owed, 0) <= 0 then
    raise exception 'refund_none' using errcode = 'P0010';
  end if;
  if v_note is not null and char_length(v_note) > 300 then raise exception 'The note is too long (max 300)' using errcode = '22023'; end if;
  insert into public.order_refunds (shop_id, order_id, amount, method, note, created_by)
  values (o.shop_id, o.id, o.refund_owed, 'whish', v_note, (select auth.uid()));
  update public.orders set refunded = refunded + o.refund_owed, refund_owed = null where id = o.id;
  perform private.money_history(o, 'Refund sent on Whish $' || to_char(o.refund_owed, 'FM999990.00') || coalesce(' — ' || v_note, ''));
  return jsonb_build_object('ok', true, 'amount', o.refund_owed);
end;
$$;
revoke all on function public.refund_sent(uuid, text) from public, anon;
grant execute on function public.refund_sent(uuid, text) to authenticated, service_role;

create or replace function public.order_exchange(p_order uuid, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype := private.member_order_for_update(p_order);
  n        public.orders%rowtype;
  c        public.customers%rowtype;
  i        public.order_items%rowtype;
  r        jsonb;
  v_rest   boolean;
  v_days   integer;
  v_slug   text;
  v_qty    integer;
  v_dmg    boolean;
  v_factor numeric;
  v_credit numeric := 0;
  v_back   text[] := '{}';
  v_fee    numeric := 0;
  v_key    text := encode(extensions.gen_random_bytes(16), 'hex');
  v_extras jsonb;
  v_res    jsonb;
  v_id     uuid;
  v_disc   numeric;
  v_spill  numeric;
  v_feeoff numeric;
  v_refund numeric;
  v_note   text := nullif(btrim(coalesce(p_data ->> 'note', '')), '');
  v_open   text;
  v_lines  jsonb := '[]'::jsonb;
  v_norefund boolean;
begin
  perform private.require_right(o.shop_id, 'exchange');
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'Invalid exchange' using errcode = '22023'; end if;
  if jsonb_typeof(p_data -> 'no_refund') not in ('boolean', 'null') then raise exception 'Invalid exchange' using errcode = '22023'; end if;
  -- "No refund": a cheaper exchange = the customer loses the difference (kept by the shop: exchange_kept).
  v_norefund := coalesce((p_data ->> 'no_refund')::boolean, false);
  select coalesce(rs.restaurant_on, false) into v_rest from public.shop_restaurant_settings rs where rs.shop_id = o.shop_id;
  if coalesce(v_rest, false) then
    raise exception 'exchange_restaurant' using errcode = 'P0010';
  end if;
  if o.table_bill_id is not null or o.method not in ('delivery', 'pickup') or o.stage is null
     or o.stage not in ('delivered', 'picked_up') or o.status not in ('pending', 'paid') then
    raise exception 'exchange_locked' using errcode = 'P0010';
  end if;
  select s.exchange_days, s.slug into v_days, v_slug from public.shops s where s.id = o.shop_id and s.is_active;
  if v_slug is null then raise exception 'Shop not found' using errcode = '42501'; end if;
  if v_days is not null and coalesce(o.stage_at, o.created_at) + make_interval(days => v_days) < now() then
    raise exception 'exchange_too_late' using errcode = 'P0010', detail = jsonb_build_object('days', v_days)::text;
  end if;
  -- One exchange at a time: the last one must be settled (delivered / picked up AND paid) or cancelled first.
  select e.display_number into v_open from public.orders e
   where e.exchange_of = o.id and e.status not in ('cancelled', 'refused') and e.stage is distinct from 'returned'
     and not (e.status = 'paid' and e.stage in ('delivered', 'picked_up'))
   order by e.created_at desc limit 1;
  if v_open is not null then
    raise exception 'exchange_open' using errcode = 'P0010', detail = jsonb_build_object('number', v_open)::text;
  end if;
  if v_note is not null and char_length(v_note) > 300 then raise exception 'The note is too long (max 300)' using errcode = '22023'; end if;

  -- ---- 1. What comes back (+ stock unless damaged) -----------------------------------------------------------
  if jsonb_typeof(p_data -> 'returns') is distinct from 'array' or jsonb_array_length(p_data -> 'returns') = 0 then
    raise exception 'exchange_no_returns' using errcode = 'P0010';
  end if;
  if jsonb_array_length(p_data -> 'returns') > 50 then raise exception 'Too many lines' using errcode = '22023'; end if;
  v_factor := case when o.subtotal > 0 then (o.subtotal - o.discount + coalesce(o.tva_added, 0)) / o.subtotal else 0 end;
  for r in select x from jsonb_array_elements(p_data -> 'returns') x loop
    if jsonb_typeof(r) <> 'object' or coalesce(r ->> 'line_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(r -> 'quantity') <> 'number' or jsonb_typeof(r -> 'damaged') not in ('boolean', 'null') then
      raise exception 'Invalid exchange line' using errcode = '22023';
    end if;
    select * into i from public.order_items where id = (r ->> 'line_id')::uuid and order_id = o.id for update;
    if not found then raise exception 'Invalid exchange line' using errcode = '22023'; end if;
    v_qty := (r ->> 'quantity')::numeric;
    if v_qty <> (r ->> 'quantity')::numeric or v_qty < 1 or v_qty > i.quantity - i.exchanged_qty then
      raise exception 'exchange_too_many' using errcode = 'P0010',
        detail = jsonb_build_object('name', i.name, 'left', i.quantity - i.exchanged_qty)::text;
    end if;
    v_dmg := coalesce((r ->> 'damaged')::boolean, false);
    update public.order_items set exchanged_qty = exchanged_qty + v_qty where id = i.id;
    v_credit := v_credit + round(i.unit_price * v_qty * v_factor, 2);
    -- Back in stock only once the exchange order is delivered / picked up AND paid (private.exchange_settle).
    v_lines := v_lines || jsonb_build_object('line_id', i.id, 'quantity', v_qty, 'damaged', v_dmg,
                                             'credit', round(i.unit_price * v_qty * v_factor, 2));
    v_back := v_back || (v_qty || ' × ' || i.name || coalesce(' (' || i.option_label || ')', '')
                         || case when v_dmg then ' — damaged' else ' — back in stock when delivered + paid' end);
  end loop;

  -- ---- 2. The new items = a new linked order (place_order in shop mode: every cart rule) ----------------------
  if jsonb_typeof(p_data -> 'items') is distinct from 'array' or jsonb_array_length(p_data -> 'items') = 0 then
    raise exception 'exchange_no_items' using errcode = 'P0010';
  end if;
  if jsonb_typeof(p_data -> 'delivery_fee') not in ('number', 'null') then raise exception 'Invalid amount' using errcode = '22023'; end if;
  if o.method = 'delivery' then
    v_fee := round(coalesce((p_data ->> 'delivery_fee')::numeric, 0), 2);
    if v_fee < 0 or v_fee > 1000 then raise exception 'Invalid delivery fee' using errcode = '22023'; end if;
  end if;
  select * into c from public.customers where id = o.customer_id;

  v_extras := jsonb_strip_nulls(jsonb_build_object(
    -- No customer (a counter sale): place_order's counter rules (customer optional, pickup); the source is set after.
    'shop_order', v_key, 'source', case when c.id is null then 'counter' else 'other' end,
    'area_id', o.area_id, 'building', o.building, 'floor', o.floor, 'apartment', o.apartment, 'landmark', o.landmark,
    'lat', o.lat, 'lng', o.lng,
    'delivery_fee', case when o.method = 'delivery' then to_jsonb(v_fee) end));
  perform set_config('app.shop_order', v_key, true);
  perform set_config('app.order_payment', 'cod', true);
  v_res := public.place_order(v_slug, coalesce(c.name, ''), coalesce(c.phone, ''), o.method,
    o.governorate, o.district, o.city, o.neighbourhood, o.street, o.details,
    'Exchange of ' || o.display_number, p_data -> 'items', true, v_extras);
  perform set_config('app.shop_order', '', true);
  perform set_config('app.order_payment', '', true);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    -- Undo everything above (stock back, exchanged pieces): one clear refusal with place_order's lists.
    raise exception 'exchange_problems' using errcode = 'P0010', detail = v_res::text;
  end if;
  v_id := (v_res ->> 'order_id')::uuid;

  -- ---- 3. Money: the credit off the items, then off the exchange fee, the rest = a refund ---------------------
  select * into n from public.orders where id = v_id;
  v_disc   := least(v_credit, n.subtotal);
  v_spill  := v_credit - v_disc;
  v_feeoff := least(v_spill, n.delivery_fee);
  v_refund := v_spill - v_feeoff;
  update public.orders
     set source = 'exchange', exchange_of = o.id, exchange_credit = v_credit, created_by = (select auth.uid()),
         discount = v_disc, shop_discount = 0, delivery_fee = n.delivery_fee - v_feeoff,
         exchange_fee = case when o.method = 'delivery' then n.delivery_fee end,
         refund_owed = case when v_norefund then null else nullif(round(v_refund, 2), 0) end,
         exchange_kept = case when v_norefund then nullif(round(v_refund, 2), 0) end
   where id = v_id;
  perform private.order_tva_recalc(v_id);
  select * into n from public.orders where id = v_id;
  insert into public.order_exchange_lines (shop_id, exchange_id, order_id, line_id, quantity, damaged, credit)
  select o.shop_id, v_id, o.id, (x ->> 'line_id')::uuid, (x ->> 'quantity')::integer, (x ->> 'damaged')::boolean, (x ->> 'credit')::numeric
    from jsonb_array_elements(v_lines) x;

  perform private.money_history(o, 'Exchange → ' || n.display_number || ': ' || array_to_string(v_back, '; ')
                                   || '; credit $' || to_char(v_credit, 'FM999990.00') || coalesce(' — ' || v_note, ''));
  perform private.money_history(n, 'Exchange of ' || o.display_number || ': ' || array_to_string(v_back, '; ')
                                   || '; credit $' || to_char(v_credit, 'FM999990.00')
                                   || case when coalesce(n.refund_owed, 0) > 0 then '; refund owed $' || to_char(n.refund_owed, 'FM999990.00')
                                           when coalesce(n.exchange_kept, 0) > 0 then '; no refund: $' || to_char(n.exchange_kept, 'FM999990.00') || ' kept by the shop'
                                           else '; customer pays $' || to_char(n.total, 'FM999990.00') end
                                   || coalesce(' — ' || v_note, ''));
  return jsonb_build_object('ok', true, 'order_id', n.id, 'display_number', n.display_number, 'total', n.total,
                            'refund', coalesce(n.refund_owed, 0), 'credit', v_credit);
end;
$$;

revoke all on function public.order_exchange(uuid, jsonb) from public, anon;
grant execute on function public.order_exchange(uuid, jsonb) to authenticated, service_role;
