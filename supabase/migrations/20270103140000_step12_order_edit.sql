-- Step 12 Part 5 = edit an open order (Live → order → "Edit order").
-- order_edit(order, data) (members, right edit_order; give_discount / change_delivery_fee when those change):
--   * only BEFORE the hand-over: status unconfirmed / pending / paid, stage new / confirmed / preparing / ready,
--     no hand-over, no open company balance, never a table round (table bills keep their own editing);
--   * stock corrected FIRST: removed lines and lowered quantities give their stock back, then raised quantities
--     and new lines take it (new lines = private.price_lines, the same rules as every order);
--   * lines that stay keep the price the customer saw; new lines take today's price;
--   * delivery orders: the address can change; another area / governorate = the fee from the ACTIVE list
--     (private.delivery_quote, coverage checked), unless an owner typed the fee;
--   * a held loyalty reward stays only if the order still meets its rules (minimum, free item still there),
--     otherwise it is released (back to the customer's wallet / points refunded);
--   * money: a PAID order whose total goes up goes back to pending, orders.paid_amount = what was already paid
--     ("Customer owes $X"); a total that goes down stays / becomes paid with refund_owed ("Refund owed $X");
--   * one history line (who, what changed, optional note); restaurant orders in the kitchen get "Changed".
-- orders.paid_amount also counts in cash to collect (private.cash_part) and the tracking page's "to pay".
-- Every DELETE / UPDATE has a WHERE.

alter table public.orders
  add column paid_amount numeric(12,2) check (paid_amount is null or paid_amount >= 0);

-- Cash still to collect: nothing once paid; a deposit or money paid before an edit is not collected again.
create or replace function private.cash_part(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when o.status = 'paid' then 0
              when o.paid_amount is not null
                then greatest(0, o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end - o.paid_amount)
              when o.payment_method = 'whish' and o.whish_items_only then 0
              else greatest(0, o.total - case when o.deposit_status = 'paid' then o.deposit_amount else 0 end) end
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
    'to_pay', case when o.status = 'paid' then 0 else greatest(0, o.total - v_dep - coalesce(o.paid_amount, 0)) end,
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


-- The delivery fee for a place from the ACTIVE price list (what customers pay today):
-- {covered, fee, free}. Areas: one of the list's shown areas; per governorate: a fee there; fixed: everywhere.
-- Free delivery: the area's "free over", else the list's free-delivery amount.
create function private.delivery_quote(p_shop uuid, p_area uuid, p_governorate text, p_subtotal numeric)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s        public.shops%rowtype;
  pl       public.delivery_price_lists%rowtype;
  v_mode   text;
  v_fon    boolean;
  v_fabove numeric(10,2);
  v_fee    numeric(10,2);
  v_free   numeric(10,2);
  v_ok     boolean := true;
begin
  select * into s from public.shops where id = p_shop;
  select * into pl from public.delivery_price_lists where id = private.active_list(p_shop);
  if found then
    v_mode := pl.mode; v_fon := pl.free_on; v_fabove := pl.free_above;
  else
    v_mode := s.delivery_mode; v_fon := s.free_delivery_on; v_fabove := s.free_delivery_above;
  end if;
  if v_mode = 'areas' then
    select a.fee, coalesce(a.free_over, case when v_fon then v_fabove end) into v_fee, v_free
      from public.shop_delivery_areas a
     where a.id = p_area and a.shop_id = p_shop and a.list_id = pl.id and a.visible;
    v_ok := found;
  elsif v_mode = 'governorate' then
    select f.fee into v_fee from public.delivery_price_fees f where f.list_id = pl.id and f.governorate = p_governorate;
    v_ok := v_fee is not null;
    v_free := case when v_fon then v_fabove end;
  else
    v_fee := coalesce(pl.fixed_fee, s.delivery_fixed);
    v_free := case when v_fon then v_fabove end;
  end if;
  if not v_ok or v_fee is null then
    return jsonb_build_object('covered', false, 'fee', null, 'free', false);
  end if;
  if v_free is not null and p_subtotal >= v_free then
    return jsonb_build_object('covered', true, 'fee', 0, 'free', true);
  end if;
  return jsonb_build_object('covered', true, 'fee', v_fee, 'free', false);
end;
$$;
revoke all on function private.delivery_quote(uuid, uuid, text, numeric) from public, anon, authenticated;

create function public.order_edit(p_order uuid, p_data jsonb)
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
  if o.table_bill_id is not null or o.status not in ('unconfirmed', 'pending', 'paid')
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
      else
        update public.orders set paid_amount = v_recv - v_dep, refund_owed = null where id = o.id;
      end if;
      v_hist := v_hist || ('Customer owes $' || to_char(v_owes, 'FM999990.00'));
    else
      v_refund := v_recv - n.total;
      if o.status <> 'paid' then
        perform set_config('app.keep_stage', 'on', true);
        update public.orders set status = 'paid', paid_amount = null, refund_owed = nullif(v_refund, 0) where id = o.id;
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
revoke all on function public.order_edit(uuid, jsonb) from public, anon;
grant execute on function public.order_edit(uuid, jsonb) to authenticated, service_role;
