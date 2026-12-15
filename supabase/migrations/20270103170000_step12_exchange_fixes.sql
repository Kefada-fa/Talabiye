-- Step 12 Part 7 fixes (owner test):
--   * The pieces the customer gives back go back in stock only once the EXCHANGE ORDER is done (delivered / picked up
--     AND paid), not when it is saved (the new items are taken at once, as any order). Kept per exchange in
--     order_exchange_lines (members read; written only by order_exchange + the trigger).
--   * The exchange order cancelled / refused / returned = the exchange is undone: its new items go back (as any cancel),
--     the original pieces can be exchanged again (exchanged_qty back) and, if they had already gone back in stock, they
--     leave the stock again (the customer keeps them).
--   * One exchange at a time per order: a new one only once the last is settled or cancelled (P0010 'exchange_open').
-- Every DELETE / UPDATE has a WHERE.

create table public.order_exchange_lines (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  exchange_id  uuid not null references public.orders (id) on delete cascade,  -- the new (exchange) order
  order_id     uuid not null references public.orders (id) on delete cascade,  -- the order the pieces came from
  line_id      uuid not null references public.order_items (id) on delete cascade,
  quantity     integer not null check (quantity between 1 and 99),
  damaged      boolean not null default false,
  credit       numeric(12,2) not null check (credit >= 0),
  restocked_at timestamptz,   -- back in stock (exchange done, not damaged)
  undone_at    timestamptz    -- the exchange was cancelled / refused / returned
);
create index order_exchange_lines_exchange_idx on public.order_exchange_lines (exchange_id);
create index order_exchange_lines_order_idx on public.order_exchange_lines (order_id);
alter table public.order_exchange_lines enable row level security;
create policy "Members can view their exchange lines" on public.order_exchange_lines
  for select to authenticated using (private.is_shop_member(shop_id));
revoke all on public.order_exchange_lines from public, anon, authenticated;
grant select on public.order_exchange_lines to authenticated;
grant all on public.order_exchange_lines to service_role;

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
begin
  perform private.require_right(o.shop_id, 'exchange');
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'Invalid exchange' using errcode = '22023'; end if;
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
         refund_owed = nullif(round(v_refund, 2), 0)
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
                                           else '; customer pays $' || to_char(n.total, 'FM999990.00') end
                                   || coalesce(' — ' || v_note, ''));
  return jsonb_build_object('ok', true, 'order_id', n.id, 'display_number', n.display_number, 'total', n.total,
                            'refund', coalesce(n.refund_owed, 0), 'credit', v_credit);
end;
$$;

revoke all on function public.order_exchange(uuid, jsonb) from public, anon;
grant execute on function public.order_exchange(uuid, jsonb) to authenticated, service_role;

-- The exchange order moves on: done = the returned pieces back in stock (not damaged ones); cancelled / refused /
-- returned = the exchange undone (pieces exchangeable again; out of stock again if they had come back).
create function private.exchange_settle()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  l       record;
  v_done  boolean := new.status = 'paid' and new.stage in ('delivered', 'picked_up');
  v_undo  boolean := new.status in ('cancelled', 'refused') or new.stage = 'returned';
  v_delta integer;
  v_undid boolean := false;
begin
  if not v_done and not v_undo then
    return null;
  end if;
  for l in
    select x.id, x.line_id, x.quantity, x.damaged, x.restocked_at, i.product_id, i.variant_id
      from public.order_exchange_lines x
      join public.order_items i on i.id = x.line_id
     where x.exchange_id = new.id and x.undone_at is null
     order by x.created_at, x.id
  loop
    v_delta := 0;
    if v_undo then
      update public.order_items set exchanged_qty = greatest(0, exchanged_qty - l.quantity) where id = l.line_id;
      update public.order_exchange_lines set undone_at = now() where id = l.id;
      v_undid := true;
      if l.restocked_at is not null then v_delta := -l.quantity; end if;
    elsif l.restocked_at is null and not l.damaged then
      update public.order_exchange_lines set restocked_at = now() where id = l.id;
      v_delta := l.quantity;
    end if;
    if v_delta <> 0 and l.product_id is not null then
      perform set_config('app.stock_reason', 'order_exchange', true);
      perform set_config('app.stock_order_id', new.exchange_of::text, true);
      if l.variant_id is not null then
        update public.product_variants set stock = greatest(0, stock + v_delta) where id = l.variant_id and stock is not null;
      else
        update public.products set stock = greatest(0, stock + v_delta) where id = l.product_id and stock is not null;
      end if;
      perform set_config('app.stock_reason', '', true);
      perform set_config('app.stock_order_id', '', true);
    end if;
  end loop;
  if v_undid then
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (new.shop_id, new.exchange_of, 'Exchange ' || new.display_number || ' undone: the pieces stay with the customer',
            (select auth.uid()), private.actor_label());
  end if;
  return null;
end;
$$;
revoke all on function private.exchange_settle() from public, anon, authenticated;

create trigger orders_exchange_settle
  after update of status, stage on public.orders
  for each row when (new.source = 'exchange' and (old.status is distinct from new.status or old.stage is distinct from new.stage))
  execute function private.exchange_settle();
