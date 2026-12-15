-- Step 12 Part 7 = Exchange (Invoices → a delivered / picked-up order → "Exchange").
-- order_exchange(order, data) (members, right "exchange"):
--   * NOT for restaurants (Restaurant mode on: nobody exchanges food — they give a free order instead);
--   * only a finished delivery / pickup order (stage delivered / picked_up, status pending or paid, never a table
--     round), within shops.exchange_days of the day it was finished (null = no limit);
--   * data.returns = [{line_id, quantity, damaged}]: pieces the customer gives back (each line at most what is left:
--     order_items.exchanged_qty). Back in stock unless "damaged" (stock reason 'order_exchange'). Credit for each
--     piece = what the customer really paid for it: unit price × (subtotal − discount + TVA added on top) / subtotal;
--   * data.items = the new items (the same cart rules as every order: private.price_lines through place_order in
--     shop mode, so stock / prices / "Available for" / coverage are checked); data.delivery_fee = optional
--     "Exchange delivery fee" (delivery orders only, 0–1000); data.note = optional, in the history;
--   * a NEW linked order: source 'exchange', exchange_of = the first order, same customer + address + method,
--     notes "Exchange of KF-0012", confirmed (pending + stage confirmed) → it goes through Live like any order;
--   * money: the credit comes off the new items (orders.discount; exchange_credit keeps the full credit); what is left
--     comes off the exchange delivery fee; what is STILL left = refund_owed on the new order ("Refund owed $X").
--     Otherwise the new order's total = what the customer pays ("Customer pays $X");
--   * loyalty: the exchange order earns nothing (source 'exchange' is not an online order); the first order keeps
--     what it earned;
--   * history on both orders.
-- Any problem (stock, prices, coverage) = P0010 'exchange_problems' (+ place_order's lists) and NOTHING is saved.
-- Every DELETE / UPDATE has a WHERE.

alter table public.orders drop constraint if exists orders_source_check;
alter table public.orders add constraint orders_source_check
  check (source in ('website', 'table', 'whatsapp', 'instagram', 'phone', 'other', 'counter', 'exchange'));
-- An exchange of a counter sale has no customer either.
alter table public.orders drop constraint orders_customer_or_table;
alter table public.orders add constraint orders_customer_or_table
  check (customer_id is not null or table_bill_id is not null or source in ('counter', 'exchange'));

alter table public.orders
  add column exchange_of     uuid references public.orders (id) on delete set null,
  add column exchange_credit numeric(12,2) check (exchange_credit is null or exchange_credit >= 0);
create index orders_exchange_of_idx on public.orders (exchange_of) where exchange_of is not null;

alter table public.order_items
  add column exchanged_qty integer not null default 0 check (exchanged_qty >= 0 and exchanged_qty <= quantity);
grant select (exchanged_qty) on public.order_items to authenticated;
-- Settings → Taking orders: "Exchanges allowed for (days)" (owners; RLS = owners only on shops).
grant update (exchange_days) on public.shops to authenticated;

alter table public.stock_changes drop constraint stock_changes_reason_check;
alter table public.stock_changes add constraint stock_changes_reason_check
  check (reason in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit', 'order_returned', 'order_exchange'));

-- The stock history knows the new reason.
create or replace function private.log_stock_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason   text := coalesce(nullif(current_setting('app.stock_reason', true), ''), 'edit');
  v_order    uuid := nullif(current_setting('app.stock_order_id', true), '')::uuid;
  v_old      integer := case when tg_op = 'UPDATE' then old.stock end;
  v_product  uuid;
  v_variant  uuid;
  v_label    text;
begin
  if tg_op = 'UPDATE' and old.stock is not distinct from new.stock then
    return null;
  end if;
  if tg_op = 'INSERT' and new.stock is null then
    return null;
  end if;
  if v_reason not in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit', 'order_returned', 'order_exchange') then
    v_reason := 'edit';
  end if;

  if tg_table_name = 'product_variants' then
    v_product := new.product_id;
    v_variant := new.id;
    select string_agg(t.name || ': ' || ov.value, ' / ' order by t.position) into v_label
    from public.product_option_values ov
    join public.product_option_types t on t.id = ov.option_type_id
    where ov.id in (new.value1_id, new.value2_id);
    v_label := coalesce(v_label, new.label);
  else
    v_product := new.id;
  end if;

  insert into public.stock_changes
    (shop_id, product_id, variant_id, option_label, stock_from, stock_to, change, reason, user_id, order_id)
  values
    (new.shop_id, v_product, v_variant, v_label, v_old, new.stock, new.stock - v_old, v_reason,
     (select auth.uid()), case when v_reason like 'order_%' then v_order end);
  return null;
end;
$$;


create function public.order_exchange(p_order uuid, p_data jsonb)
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
    if not v_dmg and i.product_id is not null then
      perform set_config('app.stock_reason', 'order_exchange', true);
      perform set_config('app.stock_order_id', o.id::text, true);
      if i.variant_id is not null then
        update public.product_variants set stock = stock + v_qty where id = i.variant_id and stock is not null;
      else
        update public.products set stock = stock + v_qty where id = i.product_id and stock is not null;
      end if;
      perform set_config('app.stock_reason', '', true);
      perform set_config('app.stock_order_id', '', true);
    end if;
    v_back := v_back || (v_qty || ' × ' || i.name || coalesce(' (' || i.option_label || ')', '')
                         || case when v_dmg then ' — damaged' else ' — back in stock' end);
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

-- Editing never touches an exchange order (its credit stays as it was made).
create or replace function public.order_edit(p_order uuid, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o         public.orders%rowtype := private.member_order_for_update(p_order);
  n         public.orders%rowtype;
  v_shop    public.shops%rowtype;
  v_rs      public.shop_restaurant_settings%rowtype;
  v_rest    boolean;
  v_lang    text;
  i         public.order_items%rowtype;
  v_e       record;
  v_keep    jsonb := '{}'::jsonb;          -- line id → new quantity
  v_new     jsonb := '[]'::jsonb;          -- lines to price (private.price_lines)
  v_q       integer;
  v_pr      jsonb;
  v_line    jsonb;
  v_hist    text[] := '{}';
  v_sub     numeric(10,2);
  v_disc    numeric(10,2);
  v_old_disc numeric(10,2) := coalesce(o.shop_discount, 0);
  v_addr    jsonb := p_data -> 'address';
  v_plist   uuid;
  v_mode    text;
  v_area_id uuid := o.area_id;
  v_area_nm text := o.area_name;
  v_area_ex integer := o.area_extra_minutes;
  v_gov     text := o.governorate;
  v_dist    text := o.district;
  v_city    text := o.city;
  v_neigh   text := o.neighbourhood;
  v_street  text := o.street;
  v_build   text := o.building;
  v_floor   text := o.floor;
  v_apt     text := o.apartment;
  v_details text := o.details;
  v_landm   text := o.landmark;
  v_moved   boolean := false;               -- another area / governorate
  v_cur_fee numeric(10,2) := coalesce(o.courier_fee, o.delivery_fee);
  v_fee     numeric(10,2);
  v_quote   jsonb;
  v_notes   text := o.notes;
  v_note    text := nullif(left(btrim(coalesce(p_data ->> 'note', '')), 300), '');
  r         public.customer_rewards%rowtype;
  v_base    numeric;
  v_rline   public.order_items%rowtype;
  v_ok      boolean;
  v_amount  numeric(10,2);
  v_gone    text;
  v_dep     numeric := 0;
  v_recv    numeric;
  v_owes    numeric;
  v_refund  numeric;
  v_txt     text;
begin
  perform private.require_right(o.shop_id, 'edit_order');
  if jsonb_typeof(p_data) is distinct from 'object' or jsonb_typeof(p_data -> 'items') is distinct from 'array' then
    raise exception 'Invalid order' using errcode = '22023';
  end if;
  -- Only before it leaves the shop.
  -- An exchange order keeps its credit as it was made (cancel it and make a new exchange instead).
  if o.table_bill_id is not null or o.source = 'exchange' or o.status not in ('unconfirmed', 'pending', 'paid')
     or o.stage is null or o.stage not in ('new', 'confirmed', 'preparing', 'ready')
     or o.handover_id is not null or coalesce(o.balance_open, false) then
    raise exception 'edit_locked' using errcode = 'P0010';
  end if;
  if jsonb_array_length(p_data -> 'items') = 0 then
    raise exception 'edit_empty' using errcode = 'P0010';
  end if;
  if jsonb_array_length(p_data -> 'items') > 100 then
    raise exception 'Invalid order' using errcode = '22023';
  end if;

  select * into v_shop from public.shops where id = o.shop_id;
  select * into v_rs from public.shop_restaurant_settings where shop_id = o.shop_id;
  v_rest := found and v_rs.restaurant_on;
  v_lang := coalesce(o.customer_language, v_shop.default_language, 'en');

  -- ---- 1. Which lines stay (line_id + quantity) and which are new ---------------------------------
  for v_e in select value as e from jsonb_array_elements(p_data -> 'items') loop
    if jsonb_typeof(v_e.e) <> 'object' then raise exception 'Invalid order' using errcode = '22023'; end if;
    if coalesce(v_e.e ->> 'line_id', '') <> '' then
      if v_e.e ->> 'line_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or not exists (select 1 from public.order_items x where x.id = (v_e.e ->> 'line_id')::uuid and x.order_id = o.id)
         or v_keep ? (v_e.e ->> 'line_id') then
        raise exception 'Invalid order line' using errcode = '22023';
      end if;
      if jsonb_typeof(v_e.e -> 'quantity') <> 'number' or (v_e.e ->> 'quantity')::numeric <> trunc((v_e.e ->> 'quantity')::numeric)
         or (v_e.e ->> 'quantity')::numeric not between 1 and 99 then
        raise exception 'Quantity must be 1 to 99' using errcode = '22023';
      end if;
      v_keep := v_keep || jsonb_build_object(v_e.e ->> 'line_id', (v_e.e ->> 'quantity')::integer);
    else
      v_new := v_new || jsonb_build_array(v_e.e - 'line_id');
    end if;
  end loop;

  -- ---- 2. Stock FIRST: removed lines and lower quantities give back, then higher quantities take ----------
  for i in select * from public.order_items x where x.order_id = o.id and not (v_keep ? x.id::text) order by x.created_at, x.id loop
    perform private.line_stock(i, -i.quantity);
    v_hist := v_hist || ('Removed ' || private.line_text(i));
    delete from public.order_items where id = i.id;
  end loop;
  for i in select * from public.order_items x where x.order_id = o.id and (v_keep ->> x.id::text)::integer < x.quantity order by x.created_at, x.id loop
    v_q := (v_keep ->> i.id::text)::integer;
    perform private.line_stock(i, v_q - i.quantity);
    update public.order_items set quantity = v_q where id = i.id;
    v_hist := v_hist || (i.name || coalesce(' (' || i.option_label || ')', '') || ': ' || i.quantity || ' → ' || v_q);
  end loop;
  for i in select * from public.order_items x where x.order_id = o.id and (v_keep ->> x.id::text)::integer > x.quantity order by x.created_at, x.id loop
    v_q := (v_keep ->> i.id::text)::integer;
    perform private.line_stock(i, v_q - i.quantity);
    update public.order_items set quantity = v_q where id = i.id;
    v_hist := v_hist || (i.name || coalesce(' (' || i.option_label || ')', '') || ': ' || i.quantity || ' → ' || v_q);
  end loop;

  -- ---- 3. New lines: the SAME rules as every order (options, add-ons, deals, stock, "Available for") --------
  if jsonb_array_length(v_new) > 0 then
    v_pr := private.price_lines(v_shop, v_rs, v_rest, o.method, now(), v_lang, v_new, null);
    if jsonb_array_length(v_pr -> 'problems') > 0 or jsonb_array_length(v_pr -> 'changes') > 0 then
      raise exception 'edit_problems' using errcode = 'P0010', detail = jsonb_build_object(
        'error', case when jsonb_array_length(v_pr -> 'problems') > 0 then 'stock' else 'prices' end,
        'stock_problems', v_pr -> 'problems', 'price_changes', v_pr -> 'changes')::text;
    end if;
    perform set_config('app.stock_reason', 'order_edit', true);
    perform set_config('app.stock_order_id', o.id::text, true);
    for v_line in select value from jsonb_array_elements(v_pr -> 'lines') loop
      insert into public.order_items (
        shop_id, order_id, product_id, variant_id, name, code, option_label,
        list_price, unit_price, quantity, photo,
        addons, removals, kitchen_note, deal_choices, extras_cost, tva_amount, tva_exempt
      )
      values (
        o.shop_id, o.id,
        (v_line ->> 'product_id')::uuid, (v_line ->> 'variant_id')::uuid,
        v_line ->> 'name', v_line ->> 'code', v_line ->> 'option_label',
        (v_line ->> 'list_price')::numeric, (v_line ->> 'unit_price')::numeric,
        (v_line ->> 'quantity')::integer, v_line ->> 'photo',
        nullif(v_line -> 'addons', 'null'::jsonb), nullif(v_line -> 'removals', 'null'::jsonb),
        v_line ->> 'note', nullif(v_line -> 'deal', 'null'::jsonb), (v_line ->> 'extras_cost')::numeric,
        (v_line ->> 'tva')::numeric, (v_line ->> 'tva_exempt')::boolean
      )
      returning * into i;
      if (v_line ->> 'tracked')::boolean then
        if v_line ->> 'variant_id' is not null then
          update public.product_variants pv set stock = pv.stock - (v_line ->> 'quantity')::integer
           where pv.id = (v_line ->> 'variant_id')::uuid;
        else
          update public.products p set stock = p.stock - (v_line ->> 'quantity')::integer
           where p.id = (v_line ->> 'product_id')::uuid;
        end if;
      end if;
      v_hist := v_hist || ('Added ' || private.line_text(i));
    end loop;
    perform set_config('app.stock_reason', '', true);
    perform set_config('app.stock_order_id', '', true);
  end if;
  select coalesce(sum(x.unit_price * x.quantity), 0) into v_sub from public.order_items x where x.order_id = o.id;

  -- ---- 4. Address (delivery) ----------------------------------------------------------------------
  if o.method = 'delivery' and jsonb_typeof(v_addr) = 'object' then
    v_plist := private.active_list(o.shop_id);
    v_mode := coalesce((select l.mode from public.delivery_price_lists l where l.id = v_plist), v_shop.delivery_mode);
    if v_mode = 'areas' then
      if coalesce(v_addr ->> 'area_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        perform private.refuse_order('area_choose');
      end if;
      select a.id, private.text_in(a.name, v_lang), a.extra_minutes into v_area_id, v_area_nm, v_area_ex
        from public.shop_delivery_areas a
       where a.id = (v_addr ->> 'area_id')::uuid and a.shop_id = o.shop_id and a.list_id = v_plist and a.visible;
      if not found then perform private.refuse_order('area_invalid'); end if;
      v_gov := null; v_dist := null;
    else
      select g.name into v_gov from public.lebanon_governorates g where lower(g.name) = lower(trim(coalesce(v_addr ->> 'governorate', '')));
      if v_gov is null then raise exception 'Please choose the governorate'; end if;
      select d.name into v_dist from public.lebanon_districts d
       where d.governorate = v_gov and lower(d.name) = lower(trim(coalesce(v_addr ->> 'district', '')));
      if v_dist is null then raise exception 'Please choose a district in %', v_gov; end if;
      v_area_id := null; v_area_nm := null; v_area_ex := null;
    end if;
    v_city    := nullif(trim(coalesce(v_addr ->> 'city', '')), '');
    v_neigh   := nullif(trim(coalesce(v_addr ->> 'neighbourhood', '')), '');
    v_street  := nullif(trim(coalesce(v_addr ->> 'street', '')), '');
    v_build   := nullif(trim(coalesce(v_addr ->> 'building', '')), '');
    v_floor   := nullif(trim(coalesce(v_addr ->> 'floor', '')), '');
    v_apt     := nullif(trim(coalesce(v_addr ->> 'apartment', '')), '');
    v_details := nullif(trim(coalesce(v_addr ->> 'details', '')), '');
    if v_addr ? 'landmark' then v_landm := nullif(trim(coalesce(v_addr ->> 'landmark', '')), ''); end if;
    if v_city is null and v_mode <> 'areas' then raise exception 'Please enter the city or town'; end if;
    if v_street is null then raise exception 'Please enter the street'; end if;
    if char_length(coalesce(v_city, '')) > 100 or char_length(v_street) > 200 or char_length(coalesce(v_neigh, '')) > 100
       or char_length(coalesce(v_details, '')) > 500 or char_length(coalesce(v_build, '')) > 60
       or char_length(coalesce(v_floor, '')) > 30 or char_length(coalesce(v_apt, '')) > 30 or char_length(coalesce(v_landm, '')) > 120 then
      raise exception 'Some of the address is too long';
    end if;
    v_moved := v_area_id is distinct from o.area_id or v_gov is distinct from o.governorate;
    if row(v_area_id, v_gov, v_dist, v_city, v_neigh, v_street, v_build, v_floor, v_apt, v_details, v_landm)
       is distinct from row(o.area_id, o.governorate, o.district, o.city, o.neighbourhood, o.street, o.building, o.floor, o.apartment, o.details, o.landmark) then
      v_hist := v_hist || ('Address: ' || coalesce(nullif(concat_ws(', ', coalesce(v_area_nm, v_city), v_street, v_build), ''), '—'));
    end if;
  end if;

  -- ---- 5. Delivery fee: typed by an owner, else the list's fee for a new place, else the same --------
  if o.method = 'delivery' then
    if jsonb_typeof(p_data -> 'delivery_fee') = 'number' then
      v_fee := round((p_data ->> 'delivery_fee')::numeric, 2);
      if v_fee < 0 or v_fee > 1000 then raise exception 'Invalid delivery fee' using errcode = '22023'; end if;
      if v_fee <> v_cur_fee then perform private.require_right(o.shop_id, 'change_delivery_fee'); end if;
    elsif v_moved then
      v_quote := private.delivery_quote(o.shop_id, v_area_id, v_gov, v_sub);
      if not (v_quote ->> 'covered')::boolean then
        raise exception 'edit_not_covered' using errcode = 'P0010',
          detail = jsonb_build_object('place', coalesce(v_area_nm, v_gov))::text;
      end if;
      v_fee := (v_quote ->> 'fee')::numeric;
    else
      v_fee := v_cur_fee;
    end if;
    if v_fee <> v_cur_fee then
      v_hist := v_hist || ('Delivery fee $' || to_char(v_cur_fee, 'FM999990.00') || ' → $' || to_char(v_fee, 'FM999990.00'));
    end if;
  else
    v_fee := 0;
  end if;

  -- ---- 6. The shop's discount (0 … the items) ------------------------------------------------------
  if jsonb_typeof(p_data -> 'discount') = 'number' then
    v_disc := round((p_data ->> 'discount')::numeric, 2);
  elsif jsonb_typeof(p_data -> 'discount') is null or jsonb_typeof(p_data -> 'discount') = 'null' then
    v_disc := v_old_disc;
  else
    raise exception 'Invalid amount' using errcode = '22023';
  end if;
  if v_disc <> v_old_disc then
    perform private.require_right(o.shop_id, 'give_discount');
    v_hist := v_hist || ('Discount $' || to_char(v_old_disc, 'FM999990.00') || ' → $' || to_char(v_disc, 'FM999990.00'));
  end if;
  if v_disc < 0 or v_disc > v_sub then raise exception 'The discount can''t be more than the items' using errcode = 'P0001'; end if;

  if p_data ? 'notes' then
    v_notes := nullif(left(btrim(coalesce(p_data ->> 'notes', '')), 2000), '');
    if v_notes is distinct from o.notes then v_hist := v_hist || 'Notes changed'::text; end if;
  end if;

  update public.orders
     set subtotal = v_sub, discount = v_disc, reward_amount = 0,   -- the reward is worked out again below
         shop_discount = v_disc,
         delivery_fee = case when o.courier_fee is not null then 0 else v_fee end,
         courier_fee  = case when o.courier_fee is not null then v_fee end,
         area_id = v_area_id, area_name = v_area_nm, area_extra_minutes = v_area_ex,
         governorate = v_gov, district = v_dist, city = v_city, neighbourhood = v_neigh, street = v_street,
         building = v_build, floor = v_floor, apartment = v_apt, details = v_details, landmark = v_landm,
         lat = case when v_moved then null else lat end, lng = case when v_moved then null else lng end,
         notes = v_notes
   where id = o.id;

  -- ---- 7. A held loyalty reward stays only if the order still meets its rules -------------------------
  if o.reward_id is not null then
    update public.order_items set reward_free = false where order_id = o.id and reward_free;
    select * into r from public.customer_rewards where id = o.reward_id;
    v_base := greatest(v_sub - v_disc, 0);
    v_ok := found and r.state = 'held' and (r.min_order is null or v_base >= r.min_order);
    if v_ok and r.kind = 'free_item' then
      select x.* into v_rline from public.order_items x
       where x.order_id = o.id and x.product_id = r.product_id
       order by (r.variant_id is not null and x.variant_id is not distinct from r.variant_id) desc,
                private.reward_free_amount(r, x) desc
       limit 1;
      v_ok := found;
    end if;
    if v_ok then
      v_amount := private.reward_amount_for(r, v_base, case when r.kind = 'free_item' then private.reward_free_amount(r, v_rline) end);
      if r.kind = 'free_item' then update public.order_items set reward_free = true where id = v_rline.id; end if;
      update public.orders set discount = discount + v_amount, reward_amount = v_amount where id = o.id;
    else
      perform private.release_reward(o.reward_id, 'Order edited');
      update public.orders set reward_id = null, reward_label = null, reward_amount = 0 where id = o.id;
      v_gone := o.reward_label;
      v_hist := v_hist || ('Reward removed: ' || coalesce(o.reward_label, '') || ' (the order no longer meets its rules)');
    end if;
    perform private.reward_delivery_back(o.id);
  end if;

  -- TVA per line again (after the discount) + the total.
  perform private.order_tva_recalc(o.id);
  select * into n from public.orders where id = o.id;
  if n.total <> o.total then
    v_hist := v_hist || ('Total $' || to_char(o.total, 'FM999990.00') || ' → $' || to_char(n.total, 'FM999990.00'));
  end if;

  -- ---- 8. Money already received: "Customer owes $X" (back to pending) / "Refund owed $X" -----------------
  v_dep := case when o.deposit_status = 'paid' then coalesce(o.deposit_amount, 0) else 0 end;
  v_recv := case when o.status = 'paid' then o.total + coalesce(o.refund_owed, 0)
                 when o.paid_amount is not null then o.paid_amount + v_dep end;
  if v_recv is not null then
    if n.total > v_recv then
      v_owes := n.total - v_recv;
      if o.status = 'paid' then
        perform set_config('app.reopen_paid_order', 'on', true);
        update public.orders set status = 'pending', paid_amount = v_recv - v_dep, refund_owed = null where id = o.id;
        perform set_config('app.reopen_paid_order', '', true);
        -- Paid on Whish: the rest is asked on Whish again (Whish received / Customer pays cash instead).
        if o.payment_method = 'whish' then
          update public.orders
             set whish_status = 'waiting', whish_proof_path = null, whish_proofs = '{}',
                 whish_due_at = now() + make_interval(mins => coalesce((select s.whish_minutes from public.shops s where s.id = o.shop_id), 60))
           where id = o.id;
        end if;
      else
        update public.orders set paid_amount = v_recv - v_dep, refund_owed = null where id = o.id;
      end if;
      v_hist := v_hist || ('Customer owes $' || to_char(v_owes, 'FM999990.00'));
    else
      v_refund := v_recv - n.total;
      if o.status <> 'paid' then
        perform set_config('app.keep_stage', 'on', true);
        update public.orders set status = 'paid', paid_amount = null, refund_owed = nullif(v_refund, 0),
               whish_status = case when payment_method = 'whish' then 'received' else whish_status end
         where id = o.id;
        perform set_config('app.keep_stage', '', true);
      else
        update public.orders set refund_owed = nullif(v_refund, 0) where id = o.id;
      end if;
      if v_refund > 0 then v_hist := v_hist || ('Refund owed $' || to_char(v_refund, 'FM999990.00')); end if;
    end if;
  end if;

  -- ---- 9. Kitchen + history ---------------------------------------------------------------------------
  v_txt := array_to_string(v_hist, '; ');
  if v_txt = '' and v_note is null then
    return jsonb_build_object('ok', true, 'order_id', o.id, 'changed', false, 'total', n.total);
  end if;
  if o.kitchen_state in ('new', 'preparing', 'ready') and v_txt <> '' then
    perform private.kitchen_changed(o.id, 'Changed: ' || v_txt);
  end if;
  select * into n from public.orders where id = o.id;
  perform private.money_history(n, left('Order edited: ' || coalesce(nullif(v_txt, ''), 'no change') || coalesce(' — Note: ' || v_note, ''), 1000));

  return jsonb_build_object('ok', true, 'order_id', o.id, 'changed', true, 'total', n.total, 'status', n.status,
                            'owes', v_owes, 'refund', nullif(v_refund, 0), 'reward_removed', v_gone);
end;
$$;

